# Architecture, concept and scaling plan

How the built system works, the parts I designed but did not build, and how it would grow from one care home to many.

## The setting

Push-to-talk for a care home's night shift. A handful of staff cover several wards, their hands are often busy, and the Wi-Fi is uneven: a room at the end of a corridor may have one bar. That gives three requirements:

1. Talking is one press, and the first word is not lost.
2. A message never silently disappears. If you were in a dead spot, it is waiting when you come back.
3. Someone has to write the handover at the end of the shift. That is where an LLM saves real time.

## System overview

```mermaid
flowchart LR
  subgraph Phones["Expo app (iOS, Android)"]
    Mic[Mic, 16 kHz PCM] --> WS
    Player[Jitter buffer + Web Audio]
    Cache[Timeline cache]
  end

  subgraph Server["Node server (Fastify)"]
    WS[WebSocket hub: floor, presence, relay]
    API[REST: session, channels, timeline, audio, handover]
    WS -- finished message --> Save[Save WAV, assign seq]
  end

  WS -- live frames --> Player
  Cache <-- REST --> API
  Save --> DB[(Postgres: users, channels, messages, audio)]
  Save --> STT[OpenAI Whisper]
  API --> Claude[Claude: handover]
```

Two channels on purpose. The WebSocket carries what only matters now: who is here, who is talking, and the audio frames. REST carries what has to survive: the timeline, the saved audio and the handover. If the socket drops, nothing durable is lost, because the durable copy never depended on it.

Every saved message gets a per-channel sequence number from `UPDATE channels SET last_seq = last_seq + 1 ... RETURNING last_seq`. On every join the server sends the channel's latest seq, and the app asks REST for anything after the last one it has. That is the whole catch-up mechanism.

## Talking: floor control

The channel is half-duplex, like a real radio.

1. On press, the app starts the microphone at once and sends `talk_start`. Frames captured before the answer go into a pre-roll buffer, so "Room twelve…" keeps its first syllable.
2. The server grants the floor if it is free, or answers `talk_denied` with who has it.
3. While granted, frames go live to listeners and are kept in memory for the saved copy.
4. The floor ends on release, after 3 s without audio (a frozen phone), on disconnect, or at 60 s. The reason travels with the `floor` message. Taps under 300 ms are dropped.

The floor is freed before the WAV is written, so the next person can talk at once while the save, the numbering and the transcript happen in the background.

## Listening and connection health

Live frames are scheduled on a Web Audio `AudioContext`, which react-native-audio-api implements natively on iOS and Android, 150 ms behind the first frame to absorb jitter. On the talker's side, an automatic gain brings speech to about -20 dBFS, because quiet microphones made messages sound silent in testing.

The app pings every 5 s, treats 12 s without a pong as a dead connection, and reconnects with backoff (0.5 s doubling to 10 s, with jitter) or at once when the app returns to the foreground. The server pings every 15 s to drop dead sockets, and skips live frames for a listener with 256 KB backed up, so one bad link cannot slow the rest.

## Where the LLM fits

Transcription (OpenAI Whisper) runs after each message is saved, so a message you could not listen to can still be read, and it gives the handover its raw material.

The handover is one Claude call (`claude-opus-5-5`, low effort). The server formats the last 12 hours as a timestamped radio log and asks for a structured result checked against a zod schema: a headline, one entry per room marked resolved, needs follow-up or info, open items and staff notes. The prompt keeps it to facts in the log and has it answer in the staff's language.

## Concepts not built

**Sensor alerts in the timeline.** Fall, bed-exit and call-button alerts arrive from the sensor platform through a webhook and sit in the same seq-numbered timeline. One person claims each with "I'm on it", using a conditional update (`WHERE claimed_by IS NULL`) so two presses get one winner. Unclaimed alerts escalate to the night lead after 60 s.

**Push notifications.** Staff who are not in the app get a push for each message and a high-priority one for alerts. Pushes pass through Apple and Google, so they carry the sender and room, never the transcript.

**Background and lock-screen talk.** iOS has a PushToTalk framework (`PTChannelManager`) that gives a system talk button on the lock screen and wakes the app for incoming audio. On Android, a foreground service with the microphone and media playback types keeps the socket alive. Both need small native modules with config plugins; the rest of the stack stays as it is.

**Identity and tenancy.** Sign-in here is a name and a role, which is right for a demo and wrong for health data. In production each care home is a tenant, devices are enrolled by the home, staff use SSO or a PIN, tokens are short-lived, and the WebSocket gets a single-use ticket instead of a token in the query string.

## Scaling plan

Today one Node process holds the sockets, the floor and presence in memory, and Postgres holds everything durable, the audio included, so the server's own disk can be thrown away. The process can restart at any time; phones reconnect and catch up.

1. **Many homes, a few instances.** Channels never span care homes, so a load balancer routes each home's phones to one instance. The floor stays a plain in-memory map, and a dead instance's phones reconnect elsewhere. At 1,000 homes with 30 phones each that is 30,000 sockets; at 5% airtime and 32 KB/s per listener, about 50 MB/s at peak across the fleet.
2. **Managed storage.** Postgres moves to RDS with backups, and audio moves out of it to S3, served through CloudFront. Transcription moves to a queue (SQS) with workers and retries.
3. **Opus.** Opus at 16 to 24 kbps instead of raw PCM cuts bandwidth by about 10 times and copes better with bad Wi-Fi. The server only relays frames, so it does not change.
4. **Channels across instances.** For a care group's shared channel, the floor lock moves to Redis (`SET floor:{channel} {burstId} NX PX 5000`) and frames fan out over Redis pub/sub. Sequence numbers already come from Postgres, so ordering does not change.

**Why not WebRTC.** For half-duplex push-to-talk with recorded, transcribed messages, a WebSocket relay is simpler to run, passes every firewall that allows HTTPS, and keeps a server copy of every message for free. WebRTC through an SFU would win for full-duplex calls or video.

## Privacy

Voice and transcripts from a care home are health data under GDPR. Everything stays in an EU region, providers are used under data processing agreements with no training on the data, storage is encrypted at rest and transport uses TLS, and retention is set per home.
