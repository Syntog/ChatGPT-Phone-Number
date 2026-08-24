# AI Phone

A normal Twilio phone number that connects callers to OpenAI Realtime. It supports:

- normal inbound PSTN calls
- being added/merged into an existing cellular conference call
- known-caller name lookup by caller ID
- configurable delayed greeting (default 7 seconds)
- realtime speech-to-speech via OpenAI Realtime
- interruption/barge-in support
- Twilio call recording
- post-call speaker-diarized transcription
- AI call summaries
- a password-protected admin page for contacts and call history

## Important behavior

Caller ID is used only as a convenient contact lookup. It is not strong authentication and can be spoofed.

On a carrier-merged conference call, Twilio receives one mixed inbound audio stream. The live model can hear the conversation, but exact realtime speaker identity is not guaranteed. After the call, the saved recording is sent to `gpt-4o-transcribe-diarize` to produce speaker-separated transcript segments.

Call recording laws vary by jurisdiction. Configure and use recording only where you have the required consent/authorization.

## 1. Requirements

- Node.js 20+
- OpenAI API key with Realtime API access
- paid/upgraded Twilio account (Twilio's incoming-call recording controls are not available on free trial projects)
- Twilio voice-capable phone number
- a public HTTPS/WSS URL

## 2. Install

```bash
npm install
cp .env.example .env
```

Edit `.env` and fill in:

- `OPENAI_API_KEY`
- `TWILIO_ACCOUNT_SID`
- `TWILIO_AUTH_TOKEN`
- `PUBLIC_BASE_URL`
- change `ADMIN_USER` and `ADMIN_PASSWORD`

## 3. Run locally

```bash
npm run dev
```

For local testing, expose port 3000 using a secure tunnel such as ngrok or Cloudflare Tunnel. Put the resulting HTTPS origin into `PUBLIC_BASE_URL`, restart the server, and use that same public origin in Twilio.

Example:

```env
PUBLIC_BASE_URL=https://example-tunnel.ngrok.app
```

## 4. Configure your Twilio phone number

Twilio Console → Phone Numbers → your number → Voice configuration.

Set **A call comes in** to:

```text
POST https://YOUR_DOMAIN/twilio/voice
```

Save.

That is the only Twilio number webhook you need to enter manually. The application places the Media Stream and recording callback URLs into its TwiML/API requests automatically.

## 5. Test

Call the Twilio number.

Expected flow:

1. Twilio answers and starts a bidirectional Media Stream.
2. The app looks up the caller ID in `data/contacts.json`.
3. The line stays quiet for the configured delay.
4. Known caller: `Hello, I'm ChatGPT. What can I do for you, Matt?`
5. Unknown caller: `Hello, I'm ChatGPT. What can I do for you?`
6. Conversation continues through OpenAI Realtime.
7. When complete, Twilio posts the recording callback.
8. The app downloads the recording, diarizes/transcribes it, and produces a summary.

Open the admin page at:

```text
https://YOUR_DOMAIN/admin/
```

Your browser will ask for the `ADMIN_USER` / `ADMIN_PASSWORD` from `.env`.

## 6. Add it to an existing phone call

While talking to another person on your normal cellphone:

1. Tap **Add Call**.
2. Call your AI Twilio number.
3. Tap **Merge Calls**.
4. The AI becomes another participant.

The other participants do not need an app or Twilio account.

## 7. Production deployment

Use a host that supports long-lived WebSockets and persistent storage. Set all `.env` values as secret environment variables, expose port `3000` (or the host's assigned `PORT`), and make sure the public URL is HTTPS; Twilio Media Streams use secure `wss://` connections.

For production, replace the JSON files under `data/` with Postgres/S3 or another durable database/object store. The included JSON store is intentionally simple for the first working version.

## Current limitations / next upgrade

- Realtime multi-speaker diarization is not guaranteed because a carrier conference arrives as a mixed audio stream.
- Post-call speaker separation is implemented with `gpt-4o-transcribe-diarize`.
- The admin page says a recording exists but does not proxy/play the Twilio recording yet. A secure playback endpoint is a sensible next addition.
- This starter does not implement web search/tools during the live call yet. The Realtime model supports function tools, so those can be added after the phone/audio path is stable.


## Railway / no-local-port deployment

If you cannot run a local server or open ports, use `RAILWAY-SETUP.md`. This build can derive its public base URL from Railway automatically and can store data/recordings on a Railway volume mounted at `/app/persist`.
