export type Contact = {
  phone: string;
  name: string;
  greetingDelaySeconds?: number;
  enabled?: boolean;
  customGreeting?: string;
};

export type TranscriptSegment = {
  speaker?: string;
  start?: number;
  end?: number;
  text: string;
};

export type CallRecord = {
  id: string;
  callSid: string;
  streamSid?: string;
  from: string;
  to?: string;
  callerName?: string;
  startedAt: string;
  endedAt?: string;
  durationSeconds?: number;
  status: "starting" | "active" | "completed" | "failed";
  recordingSid?: string;
  recordingUrl?: string;
  recordingPath?: string;
  transcript?: TranscriptSegment[];
  transcriptText?: string;
  summary?: string;
  error?: string;
};
