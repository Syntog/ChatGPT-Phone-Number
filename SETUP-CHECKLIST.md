# Setup checklist

- [ ] Create an OpenAI API key with Realtime access.
- [ ] Create an upgraded Twilio account.
- [ ] Buy a Twilio phone number with Voice capability.
- [ ] Install Node.js 20 or newer on the machine/server.
- [ ] Copy `.env.example` to `.env`.
- [ ] Add the OpenAI API key to `.env`.
- [ ] Add the Twilio Account SID and Auth Token to `.env`.
- [ ] Change the admin username and password.
- [ ] Set `PUBLIC_BASE_URL` to the public HTTPS origin.
- [ ] Run `npm install`.
- [ ] Run `npm run dev` for testing or `npm run build && npm start` for production.
- [ ] Confirm `https://YOUR_DOMAIN/health` returns `{\"ok\":true}`.
- [ ] In Twilio, set **A call comes in** to `POST https://YOUR_DOMAIN/twilio/voice`.
- [ ] Call the number and confirm the delayed ChatGPT greeting.
- [ ] Open `/admin/` and add your real phone number/name.
- [ ] Make a test call and confirm a recording/transcript appears after processing.
- [ ] Test the real use case: start a normal call, tap Add Call, call the AI number, then Merge Calls.
