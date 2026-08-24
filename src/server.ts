import "dotenv/config";
import http from "node:http";
import path from "node:path";
import fs from "node:fs/promises";
import express from "express";
import { WebSocketServer, WebSocket } from "ws";
import twilio from "twilio";
import { createRealtimeSocket, greetingEvents, realtimeSessionUpdate } from "./openai.js";
import { deleteContact, findContact, listCalls, listContacts, normalizePhone, patchCall, saveContact, upsertCall } from "./store.js";
import { processCompletedRecording } from "./postCall.js";

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });
const port = Number(process.env.PORT || 3000);
const publicBaseUrl = (process.env.PUBLIC_BASE_URL || (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : "")).replace(/\/$/, "");
const defaultGreetingDelay = Number(process.env.DEFAULT_GREETING_DELAY_SECONDS || 7);

app.use(express.urlencoded({ extended: false }));
app.use(express.json());

function basicAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
  const expectedUser = process.env.ADMIN_USER || "admin";
  const expectedPass = process.env.ADMIN_PASSWORD || "change-me-now";
  const header = req.headers.authorization || "";
  if (header.startsWith("Basic ")) {
    const [user, pass] = Buffer.from(header.slice(6), "base64").toString().split(":");
    if (user === expectedUser && pass === expectedPass) return next();
  }
  res.setHeader("WWW-Authenticate", 'Basic realm="AI Phone"');
  res.status(401).send("Authentication required");
}

app.get("/health", (_req, res) => res.json({ ok: true }));

// Twilio sends an inbound voice webhook here.
app.post("/twilio/voice", async (req, res) => {
  const from = normalizePhone(req.body.From || "");
  const to = normalizePhone(req.body.To || "");
  const callSid = String(req.body.CallSid || "");
  const contact = await findContact(from);

  await upsertCall({
    id: callSid,
    callSid,
    from,
    to,
    callerName: contact?.name,
    startedAt: new Date().toISOString(),
    status: "starting",
  });

  const response = new twilio.twiml.VoiceResponse();
  const connect = response.connect();
  const wsBase = publicBaseUrl.replace(/^http/i, "ws");
  const stream = connect.stream({
    url: `${wsBase}/media`,
    statusCallback: `${publicBaseUrl}/twilio/stream-status`,
    statusCallbackMethod: "POST",
  });
  stream.parameter({ name: "callSid", value: callSid });
  stream.parameter({ name: "from", value: from });
  stream.parameter({ name: "callerName", value: contact?.name || "" });
  stream.parameter({ name: "greetingDelaySeconds", value: String(contact?.greetingDelaySeconds ?? defaultGreetingDelay) });
  stream.parameter({ name: "customGreeting", value: contact?.customGreeting || "" });

  res.type("text/xml").send(response.toString());

  if ((process.env.ENABLE_RECORDING || "true") === "true") {
    setTimeout(() => startRecording(callSid).catch(err => console.error("Recording start failed", err)), 1500);
  }
});

app.post("/twilio/stream-status", async (req, res) => {
  const callSid = String(req.body.CallSid || "");
  const event = String(req.body.StreamEvent || "");
  if (callSid) {
    if (event === "stream-started") await patchCall(callSid, { status: "active", streamSid: req.body.StreamSid });
    if (event === "stream-stopped") await completeCall(callSid);
    if (event === "stream-error") await patchCall(callSid, { status: "failed", error: req.body.StreamError || "Twilio stream error" });
  }
  res.sendStatus(204);
});

app.post("/twilio/recording-status", async (req, res) => {
  const callSid = String(req.body.CallSid || "");
  const status = String(req.body.RecordingStatus || "");
  const recordingUrl = String(req.body.RecordingUrl || "");
  await patchCall(callSid, {
    recordingSid: req.body.RecordingSid,
    recordingUrl: recordingUrl || undefined,
  });
  res.sendStatus(204);

  if (status === "completed" && recordingUrl) {
    void processCompletedRecording(callSid, recordingUrl);
  }
});

// Admin site and JSON API.
app.use("/admin", basicAuth, express.static(path.resolve("public")));
app.get("/api/contacts", basicAuth, async (_req, res) => res.json(await listContacts()));
app.post("/api/contacts", basicAuth, async (req, res) => {
  if (!req.body.phone || !req.body.name) return res.status(400).json({ error: "phone and name are required" });
  const contact = await saveContact({
    phone: req.body.phone,
    name: req.body.name,
    greetingDelaySeconds: req.body.greetingDelaySeconds === "" || req.body.greetingDelaySeconds == null ? undefined : Number(req.body.greetingDelaySeconds),
    customGreeting: req.body.customGreeting || undefined,
    enabled: req.body.enabled !== false,
  });
  res.json(contact);
});
app.delete("/api/contacts/:phone", basicAuth, async (req, res) => {
  const phoneParam = Array.isArray(req.params.phone) ? req.params.phone[0] : req.params.phone;
  await deleteContact(decodeURIComponent(phoneParam));
  res.sendStatus(204);
});
app.get("/api/calls", basicAuth, async (_req, res) => res.json(await listCalls()));
app.get("/api/calls/:callSid/audio", basicAuth, async (req, res) => {
  const calls = await listCalls();
  const callSidParam = Array.isArray(req.params.callSid) ? req.params.callSid[0] : req.params.callSid;
  const call = calls.find(c => c.callSid === callSidParam);
  if (!call?.recordingPath) return res.status(404).send("Recording is not available locally yet");
  try {
    await fs.access(call.recordingPath);
    res.type("audio/mpeg");
    return res.sendFile(call.recordingPath);
  } catch {
    return res.status(404).send("Recording file not found");
  }
});

server.on("upgrade", (request, socket, head) => {
  const url = new URL(request.url || "/", `http://${request.headers.host}`);
  if (url.pathname !== "/media") {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(request, socket, head, ws => wss.emit("connection", ws, request));
});

wss.on("connection", (twilioWs) => {
  let openaiWs: WebSocket | null = null;
  let streamSid = "";
  let callSid = "";
  let callerName = "";
  let customGreeting = "";
  let greetingDelaySeconds = defaultGreetingDelay;
  let forwardIncomingAudio = false;
  let greetingTimer: NodeJS.Timeout | null = null;
  const pendingAudio: string[] = [];

  const sendOpenAI = (event: unknown) => {
    if (openaiWs?.readyState === WebSocket.OPEN) openaiWs.send(JSON.stringify(event));
  };

  const sendTwilio = (event: unknown) => {
    if (twilioWs.readyState === WebSocket.OPEN) twilioWs.send(JSON.stringify(event));
  };

  const startOpenAI = () => {
    openaiWs = createRealtimeSocket();

    openaiWs.on("open", () => {
      sendOpenAI(realtimeSessionUpdate(callerName || undefined));
      for (const audio of pendingAudio.splice(0)) {
        if (forwardIncomingAudio) sendOpenAI({ type: "input_audio_buffer.append", audio });
      }

      greetingTimer = setTimeout(() => {
        for (const event of greetingEvents(callerName || undefined, customGreeting || undefined)) sendOpenAI(event);
        // Start listening after the greeting is initiated so chatter while the call is being merged
        // does not cause the model to answer before its introduction.
        forwardIncomingAudio = true;
      }, Math.max(0, greetingDelaySeconds) * 1000);
    });

    openaiWs.on("message", raw => {
      let event: any;
      try { event = JSON.parse(raw.toString()); } catch { return; }

      if (event.type === "response.output_audio.delta" && event.delta && streamSid) {
        sendTwilio({ event: "media", streamSid, media: { payload: event.delta } });
      }

      // Clear Twilio's queued AI speech when a human starts talking.
      if (event.type === "input_audio_buffer.speech_started" && streamSid) {
        sendTwilio({ event: "clear", streamSid });
      }

      if (event.type === "error") {
        console.error("OpenAI realtime error", JSON.stringify(event));
      }
    });

    openaiWs.on("error", err => console.error("OpenAI WebSocket error", err));
    openaiWs.on("close", () => {
      if (twilioWs.readyState === WebSocket.OPEN) twilioWs.close();
    });
  };

  twilioWs.on("message", raw => {
    let msg: any;
    try { msg = JSON.parse(raw.toString()); } catch { return; }

    if (msg.event === "start") {
      streamSid = msg.streamSid;
      callSid = msg.start?.callSid || msg.start?.customParameters?.callSid || "";
      callerName = msg.start?.customParameters?.callerName || "";
      customGreeting = msg.start?.customParameters?.customGreeting || "";
      greetingDelaySeconds = Number(msg.start?.customParameters?.greetingDelaySeconds || defaultGreetingDelay);
      void patchCall(callSid, { streamSid, status: "active" });
      startOpenAI();
      return;
    }

    if (msg.event === "media" && msg.media?.payload) {
      if (forwardIncomingAudio && openaiWs?.readyState === WebSocket.OPEN) {
        sendOpenAI({ type: "input_audio_buffer.append", audio: msg.media.payload });
      } else if (pendingAudio.length < 50) {
        // Keep at most ~1 second during socket setup; audio before the greeting is otherwise ignored.
        pendingAudio.push(msg.media.payload);
      }
      return;
    }

    if (msg.event === "stop") {
      if (greetingTimer) clearTimeout(greetingTimer);
      if (openaiWs?.readyState === WebSocket.OPEN) openaiWs.close();
      if (callSid) void completeCall(callSid);
    }
  });

  twilioWs.on("close", () => {
    if (greetingTimer) clearTimeout(greetingTimer);
    if (openaiWs?.readyState === WebSocket.OPEN) openaiWs.close();
    if (callSid) void completeCall(callSid);
  });
});

async function startRecording(callSid: string) {
  const accountSid = process.env.TWILIO_ACCOUNT_SID;
  const authToken = process.env.TWILIO_AUTH_TOKEN;
  if (!accountSid || !authToken || !publicBaseUrl) return;
  const client = twilio(accountSid, authToken);
  const recording = await client.calls(callSid).recordings.create({
    recordingStatusCallback: `${publicBaseUrl}/twilio/recording-status`,
    recordingStatusCallbackEvent: ["in-progress", "completed", "absent"],
    recordingChannels: "dual",
    recordingTrack: "both",
  });
  await patchCall(callSid, { recordingSid: recording.sid });
}

async function completeCall(callSid: string) {
  const calls = await listCalls();
  const existing = calls.find(c => c.callSid === callSid);
  if (!existing || existing.status === "completed") return;
  const ended = new Date();
  const started = new Date(existing.startedAt);
  await patchCall(callSid, {
    status: "completed",
    endedAt: ended.toISOString(),
    durationSeconds: Math.max(0, Math.round((ended.getTime() - started.getTime()) / 1000)),
  });
}

server.listen(port, "0.0.0.0", () => {
  console.log(`AI Phone listening on port ${port}`);
  console.log(`Admin: ${publicBaseUrl || `http://localhost:${port}`}/admin/`);
});
