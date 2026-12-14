# Walkie

Push-to-talk for a care home's night shift. Staff hold one big button to talk to their ward and hear each other live. Every message is saved and transcribed, a phone that drops off Wi-Fi catches up on what it missed, and at the end of the shift Claude writes the handover.

One TypeScript codebase: an Expo app for iOS and Android, a Node server, and a shared protocol package.

Server: [https://walkie-vnna.onrender.com](https://walkie-vnna.onrender.com/api/health), on Render's free plan with its free Postgres. A scheduled GitHub Action keeps it awake from 06:00 to 23:00 Copenhagen time. Outside those hours the free plan puts it to sleep after 15 idle minutes, and the first request takes about a minute to wake it.

## Try it

- **Android:** install [walkie-android.apk](https://github.com/jashan1498/walkie-talkie/releases/latest/download/walkie-android.apk) on a phone. It may ask you to allow installs from your browser.
- **iOS Simulator** (there is no TestFlight build): download [walkie-ios-simulator.tar.gz](https://github.com/jashan1498/walkie-talkie/releases/latest/download/walkie-ios-simulator.tar.gz), then with a simulator open:

  ```bash
  tar xzf walkie-ios-simulator.tar.gz
  xcrun simctl install booted Walkie.app
  xcrun simctl launch booted com.jashandeep.walkie
  ```

Both talk to the production server. Sign in with any name, open a channel and hold the button; two devices in the same channel hear each other. If the server was asleep, the app says it is waking up.

## What it does

- One person talks at a time, like a real radio, and everyone sees who. Audio streams live with a 150 ms jitter buffer.
- The mic starts on press, before the server grants the floor, so the first word is not clipped.
- Every message gets a sequence number per channel. After a reconnect the app fetches everything it missed.
- A transmission ends on release, after 3 s without audio, on disconnect or at 60 s, and the app says why. Taps under 300 ms are ignored.
- Messages are transcribed with OpenAI Whisper and shown in the timeline.
- Shift handover: Claude reads the last 12 hours of transcripts and returns a structured handover grouped by room, with open items flagged.

## Layout

```
apps/mobile         Expo app: expo-router, TanStack Query, zustand, react-native-audio-api
apps/server         Fastify + WebSocket server, Postgres (PGlite locally), transcription, Claude
packages/protocol   Wire protocol types shared by both
docs/               Architecture, concept and scaling plan; deployment
render.yaml         Production on Render (free plan)
deploy/             Docker Compose and Caddy, for a server of your own
```

## Running it locally

Needs Node 24.

```bash
npm install
npm run dev:server
```

The server listens on port 4000 with an embedded Postgres (PGlite) in `apps/server/data`, so there is nothing else to install. Set `DATABASE_URL` to use a Postgres server instead. In another terminal:

```bash
npm run dev:mobile
```

The app uses react-native-audio-api, a native library, so it needs a development build rather than Expo Go:

```bash
cd apps/mobile && npx expo run:ios
```

```bash
cd apps/mobile && npx expo run:android
```

A phone or simulator finds the server through the Metro host automatically. To point it somewhere else, set `EXPO_PUBLIC_API_URL` (see `apps/mobile/.env.example`).

Optional keys for the server (in the shell or `apps/server/.env`): `OPENAI_API_KEY` for transcripts and `ANTHROPIC_API_KEY` for the handover. Without them the app works and shows that those features are off.

## Tests

```bash
npm test
```

Eight integration tests start a real server and real WebSocket clients: live relay and the saved WAV, one talker at a time, a talker who disconnects mid-sentence, the silence timeout, accidental taps, catch-up by sequence number, auth on REST and WebSocket, and the empty-shift handover.

## Scope

The brief is five hours, so I picked one setting, the night shift, and kept to what it needs first, in priority order:

1. Talking: hold to talk, one talker at a time, live audio between phones.
2. Not losing messages: every message is saved with a sequence number, and a phone catches up after a dropped connection.
3. The LLM part: transcripts, then the Claude handover, which turns the night's radio traffic into something the next shift reads.
4. Running in production on one small server.

Left out on purpose, and designed in the architecture doc instead: sensor alerts, push notifications, talking from the lock screen and real sign-in per care home. Also left out: a web version and load testing.

## Decisions and trade-offs

- All Expo, no custom native code. One codebase covers iOS and Android. The cost is that the app talks only while open; lock-screen talk is described in the architecture doc.
- Raw 16 kHz PCM over WebSocket. Simple to debug, passes any firewall that allows HTTPS, and exactly what speech-to-text wants. About 32 KB/s per listener while someone talks; Opus would cut that by roughly 10 times.
- Live state over WebSocket, durable state over REST. The socket can drop at any time without losing anything.
- Sign-in is a name and a role. Right for a demo, wrong for health data.

What I would build next and how it scales: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Production setup: [docs/DEPLOY.md](docs/DEPLOY.md).
