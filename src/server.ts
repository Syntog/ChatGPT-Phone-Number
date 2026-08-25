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


type CallerNameLookup = {
  name?: string;
  callerType?: string;
};

function cleanCallerName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const name = value.replace(/\s+/g, " ").trim();
  if (!name) return undefined;

  // CNAM databases sometimes return generic labels instead of a real name.
  const genericNames = new Set([
    "UNKNOWN",
    "UNKNOWN CALLER",
    "UNAVAILABLE",
    "PRIVATE",
    "PRIVATE CALLER",
    "WIRELESS CALLER",
    "CELL PHONE",
    "MOBILE CALLER",
    "OUT OF AREA",
  ]);
  if (genericNames.has(name.toUpperCase())) return undefined;

  // Many CNAM records are ALL CAPS. Make those sound/read more naturally.
  if (name === name.toUpperCase() && /[A-Z]/.test(name)) {
    return name
      .toLowerCase()
      .replace(/\b([a-z])/g, char => char.toUpperCase());
  }
  return name;
}

async function lookupCallerName(phone: string): Promise<CallerNameLookup> {
  const accountSid = process.env.TWILIO_ACCOUNT_SID;
  const authToken = process.env.TWILIO_AUTH_TOKEN;

  // Twilio Caller Name/CNAM coverage is US-only. Avoid a paid lookup for
  // numbers that clearly are not North American +1 numbers.
  if (!accountSid || !authToken || !phone.startsWith("+1")) return {};

  try {
    const lookupUrl =
      `https://lookups.twilio.com/v2/PhoneNumbers/${encodeURIComponent(phone)}?Fields=caller_name`;
    const authorization = Buffer.from(`${accountSid}:${authToken}`).toString("base64");
    const response = await fetch(lookupUrl, {
      method: "GET",
      headers: { Authorization: `Basic ${authorization}` },
    });

    if (!response.ok) {
      const body = await response.text().catch(() => "");
      console.warn(`Caller Name lookup failed for ${phone}: ${response.status} ${body.slice(0, 300)}`);
      return {};
    }

    const data = (await response.json()) as {
      caller_name?: {
        caller_name?: string | null;
        caller_type?: string | null;
        error_code?: number | null;
      } | null;
    };

    const name = cleanCallerName(data.caller_name?.caller_name);
    const callerType = data.caller_name?.caller_type || undefined;

    if (name) {
      console.log(`Caller Name lookup: ${phone} -> ${name}${callerType ? ` (${callerType})` : ""}`);
    } else {
      console.log(`Caller Name lookup: no name available for ${phone}`);
    }

    return { name, callerType };
  } catch (error) {
    console.error(`Caller Name lookup error for ${phone}`, error);
    return {};
  }
}

app.get("/health", (_req, res) => res.json({ ok: true }));

// Twilio sends an inbound voice webhook here.
app.post("/twilio/voice", async (req, res) => {
  const from = normalizePhone(req.body.From || "");
  const to = normalizePhone(req.body.To || "");
  const callSid = String(req.body.CallSid || "");

  // A manually saved contact always wins. If this number is not already in
  // our contacts, ask Twilio Lookup for its CNAM/Caller Name automatically.
  let contact = await findContact(from);
  let callerName = contact?.name;

  if (!callerName && from) {
    const lookup = await lookupCallerName(from);
    callerName = lookup.name;

    // Cache successful CNAM results as normal contacts. This avoids paying for
    // the same lookup on every future call, and lets the admin page override
    // the name later (for example, changing "Matthew Borkus" to "Matt").
    if (callerName) {
      try {
        contact = await saveContact({
          phone: from,
          name: callerName,
          greetingDelaySeconds: defaultGreetingDelay,
          enabled: true,
        });
      } catch (error) {
        console.error(`Could not cache Caller Name for ${from}`, error);
      }
    }
  }

  await upsertCall({
    id: callSid,
    callSid,
    from,
    to,
    callerName,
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
  stream.parameter({ name: "callerName", value: callerName || "" });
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
  let greetingInProgress = false;
  let waitingForGreetingPlayback = false;
  let greetingTimer: NodeJS.Timeout | null = null;
  const greetingCompleteMark = "intro-complete";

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

      greetingTimer = setTimeout(() => {
        greetingInProgress = true;
        for (const event of greetingEvents(callerName || undefined, customGreeting || undefined)) sendOpenAI(event);
      }, Math.max(0, greetingDelaySeconds) * 1000);
    });

    openaiWs.on("message", raw => {
      let event: any;
      try { event = JSON.parse(raw.toString()); } catch { return; }

      if (event.type === "response.output_audio.delta" && event.delta && streamSid) {
        sendTwilio({ event: "media", streamSid, media: { payload: event.delta } });
      }

      // Do not enable the caller's microphone merely when the model finishes
      // generating the greeting. Twilio may still have greeting audio queued for
      // playback. A Twilio mark lets us wait until the final greeting audio has
      // actually been played to the phone call.
      if (event.type === "response.done" && greetingInProgress && streamSid) {
        greetingInProgress = false;
        waitingForGreetingPlayback = true;
        sendTwilio({
          event: "mark",
          streamSid,
          mark: { name: greetingCompleteMark },
        });
      }

      // Once normal conversation has begun, let a human interrupt AI speech.
      // During the introduction no incoming audio is sent to OpenAI at all.
      if (event.type === "input_audio_buffer.speech_started" && streamSid && forwardIncomingAudio) {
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
      }
      // Before the introduction finishes, intentionally discard all caller
      // audio. This includes the initial delay and the spoken greeting itself.
      return;
    }

    if (msg.event === "mark" && msg.mark?.name === greetingCompleteMark && waitingForGreetingPlayback) {
      waitingForGreetingPlayback = false;
      forwardIncomingAudio = true;
      console.log(`Greeting finished for ${callSid || "call"}; caller audio is now enabled.`);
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
