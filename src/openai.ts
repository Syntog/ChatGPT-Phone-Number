import WebSocket from "ws";

export function createRealtimeSocket() {
  const apiKey = process.env.OPENAI_API_KEY;
  const model = process.env.OPENAI_REALTIME_MODEL || "gpt-realtime-2.1-mini";
  if (!apiKey) throw new Error("OPENAI_API_KEY is missing");

  return new WebSocket(`wss://api.openai.com/v1/realtime?model=${encodeURIComponent(model)}`, {
    headers: {
      Authorization: `Bearer ${apiKey}`,
    },
  });
}

export function realtimeSessionUpdate(callerName?: string) {
  const voice = process.env.OPENAI_VOICE || "marin";
  const model = process.env.OPENAI_REALTIME_MODEL || "gpt-realtime-2.1-mini";

  const callerContext = callerName
    ? `The phone number that dialed this call is saved as ${callerName}. Use that name naturally when appropriate, but do not assume every voice in a merged conference is ${callerName}.`
    : "The caller's phone number is not saved under a known name.";

  return {
    type: "session.update",
    session: {
      type: "realtime",
      model,
      output_modalities: ["audio"],
      instructions: [
        "You are ChatGPT participating in a telephone call.",
        "Speak naturally and conversationally, with concise answers unless more detail is requested.",
        "The call may be a merged conference containing several human voices. Do not assume every utterance comes from the same person.",
        "If people identify themselves by name during this call, keep track of those names for this call only.",
        "Do not claim you can reliably identify a person's real-world identity purely from their voice.",
        callerContext,
      ].join(" "),
      audio: {
        input: {
          format: { type: "audio/pcmu" },
          turn_detection: {
            type: "semantic_vad",
            create_response: true,
            interrupt_response: true,
          },
        },
        output: {
          format: { type: "audio/pcmu" },
          voice,
        },
      },
    },
  };
}

export function greetingEvents(name?: string, customGreeting?: string) {
  const greeting = customGreeting || (name
    ? `Hello, I'm ChatGPT. What can I do for you, ${name}?`
    : "Hello, I'm ChatGPT. What can I do for you?");

  return [
    {
      type: "conversation.item.create",
      item: {
        type: "message",
        role: "user",
        content: [{
          type: "input_text",
          text: `Start the call now. Say exactly this greeting, with natural speech and no additional words: ${JSON.stringify(greeting)}`,
        }],
      },
    },
    { type: "response.create" },
  ];
}
