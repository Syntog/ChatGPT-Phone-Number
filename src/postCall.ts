import fs from "node:fs/promises";
import path from "node:path";
import { patchCall } from "./store.js";
import type { TranscriptSegment } from "./types.js";

function authHeader() {
  const sid = process.env.TWILIO_ACCOUNT_SID || "";
  const token = process.env.TWILIO_AUTH_TOKEN || "";
  return `Basic ${Buffer.from(`${sid}:${token}`).toString("base64")}`;
}

export async function processCompletedRecording(callSid: string, recordingUrl: string) {
  if (!process.env.OPENAI_API_KEY) return;
  if ((process.env.ENABLE_POSTCALL_DIARIZATION || "true") !== "true") return;

  try {
    const recordingsDir = path.resolve(process.env.RECORDINGS_DIR || "recordings");
    await fs.mkdir(recordingsDir, { recursive: true });
    const audioUrl = `${recordingUrl}.mp3`;
    const audioResponse = await fetch(audioUrl, {
      headers: { Authorization: authHeader() },
    });
    if (!audioResponse.ok) throw new Error(`Recording download failed: ${audioResponse.status}`);

    const bytes = Buffer.from(await audioResponse.arrayBuffer());
    const recordingPath = path.join(recordingsDir, `${callSid}.mp3`);
    await fs.writeFile(recordingPath, bytes);

    const form = new FormData();
    form.append("model", "gpt-4o-transcribe-diarize");
    form.append("response_format", "diarized_json");
    form.append("chunking_strategy", "auto");
    form.append("file", new Blob([bytes], { type: "audio/mpeg" }), `${callSid}.mp3`);

    const transcriptResponse = await fetch("https://api.openai.com/v1/audio/transcriptions", {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
      body: form,
    });
    if (!transcriptResponse.ok) {
      throw new Error(`Diarization failed: ${transcriptResponse.status} ${await transcriptResponse.text()}`);
    }

    const diarized = await transcriptResponse.json() as any;
    const segments: TranscriptSegment[] = (diarized.segments || diarized.words || []).map((s: any) => ({
      speaker: s.speaker,
      start: s.start,
      end: s.end,
      text: s.text || s.word || "",
    })).filter((s: TranscriptSegment) => s.text.trim());

    const transcriptText = segments.length
      ? segments.map(s => `${s.speaker || "Speaker"}: ${s.text}`).join("\n")
      : (diarized.text || "");

    const summary = transcriptText ? await summarize(transcriptText) : undefined;
    await patchCall(callSid, {
      recordingPath: (process.env.KEEP_LOCAL_RECORDING || "true") === "true" ? recordingPath : undefined,
      transcript: segments,
      transcriptText,
      summary,
    });

    if ((process.env.KEEP_LOCAL_RECORDING || "true") !== "true") {
      await fs.unlink(recordingPath).catch(() => {});
    }
  } catch (error) {
    console.error("Post-call processing failed", error);
    await patchCall(callSid, { error: String(error) });
  }
}

async function summarize(transcript: string) {
  const model = process.env.SUMMARY_MODEL || "gpt-5-mini";
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      input: [
        {
          role: "system",
          content: [{ type: "input_text", text: "Summarize this phone call concisely. Include topics discussed, decisions, and follow-up items. Do not invent participant names." }],
        },
        {
          role: "user",
          content: [{ type: "input_text", text: transcript.slice(0, 100000) }],
        },
      ],
    }),
  });
  if (!response.ok) return undefined;
  const json = await response.json() as any;
  if (json.output_text) return json.output_text;
  const texts: string[] = [];
  for (const item of json.output || []) {
    for (const content of item.content || []) {
      if (content.type === "output_text" && content.text) texts.push(content.text);
    }
  }
  return texts.join("\n") || undefined;
}
