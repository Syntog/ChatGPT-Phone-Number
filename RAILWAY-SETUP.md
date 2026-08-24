# Railway setup — no local ports required

This deployment path runs AI Phone entirely in the cloud. Your computer does not need to host the service and you do not need to open or forward any ports.

## 1. Put this project in a private GitHub repository

1. Create a GitHub account if needed.
2. Create a new **private** repository, for example `ai-phone`.
3. Unzip this project.
4. Upload the project files/folders to the repository root.
5. Do **not** upload a `.env` file. This project only includes `.env.example`; secrets will be entered directly in Railway.

The repository root should contain `package.json`, `Dockerfile`, `railway.toml`, `src/`, `public/`, and `data/`.

## 2. Deploy from GitHub to Railway

1. Create/sign in to Railway.
2. Choose **New Project** → **Deploy from GitHub repo**.
3. Connect GitHub if prompted and select the private `ai-phone` repository.
4. Railway should detect the included Dockerfile and build it.

## 3. Add Railway variables

Open your Railway service → **Variables**. Add:

```text
OPENAI_API_KEY=your OpenAI API key
TWILIO_ACCOUNT_SID=your Twilio Account SID
TWILIO_AUTH_TOKEN=your Twilio Auth Token
OPENAI_REALTIME_MODEL=gpt-realtime-2.1-mini
OPENAI_VOICE=marin
SUMMARY_MODEL=gpt-5-mini
DEFAULT_GREETING_DELAY_SECONDS=7
ENABLE_RECORDING=true
ENABLE_POSTCALL_DIARIZATION=true
KEEP_LOCAL_RECORDING=true
ADMIN_USER=choose-a-username
ADMIN_PASSWORD=choose-a-strong-password
DATA_DIR=/app/persist/data
RECORDINGS_DIR=/app/persist/recordings
```

Do not set `PORT`; Railway supplies it. `PUBLIC_BASE_URL` can also be omitted because this build automatically uses Railway's `RAILWAY_PUBLIC_DOMAIN`.

## 4. Generate the public Railway domain

Open the service → **Settings** → **Networking / Public Networking** → **Generate Domain**.

Railway will give you a URL similar to:

```text
https://ai-phone-production-xxxx.up.railway.app
```

After generating the domain, redeploy if Railway does not automatically restart the service.

Test:

```text
https://YOUR-RAILWAY-DOMAIN/health
```

Expected result:

```json
{"ok":true}
```

## 5. Add persistent storage

Open the AI Phone service in Railway and add a **Volume**. Mount it at:

```text
/app/persist
```

This preserves the JSON contact/call database and locally downloaded recordings across redeploys/restarts.

## 6. Configure the Twilio number

In Twilio Console, open your voice-capable phone number. Set **A call comes in** to a Webhook using **HTTP POST**:

```text
https://YOUR-RAILWAY-DOMAIN/twilio/voice
```

Save the number configuration.

## 7. Open the admin page

Visit:

```text
https://YOUR-RAILWAY-DOMAIN/admin/
```

Sign in using `ADMIN_USER` and `ADMIN_PASSWORD`. Add a known caller with phone number, name, and greeting delay.

Use E.164 phone format where possible, e.g. `+14795551234`.

## 8. First direct-call test

Call the Twilio number. For a known caller, the expected flow is:

1. Twilio answers.
2. AI stays quiet for the configured delay (default 7 seconds).
3. AI says a personalized greeting.
4. You have a realtime conversation.
5. After hang-up, the recording callback triggers transcription/diarization and a summary.

## 9. Conference-call test

1. Start/answer a normal call with another person.
2. Tap **Add Call**.
3. Dial the AI Twilio number.
4. Tap **Merge Calls**.
5. The AI participates as another caller.

No participant other than the person adding the AI needs an account or special app.
