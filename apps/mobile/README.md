# Walkie app

The Expo app for iOS and Android. See the [root README](../../README.md) for what it does and how to run it.

```
src/app/                 Screens (expo-router): sign-in, channels, channel, handover
src/hooks/use-channel.ts Everything a channel screen needs: timeline, floor, talking, catch-up
src/lib/realtime.ts      WebSocket client with heartbeats and reconnect
src/lib/audio/           Microphone with automatic gain, jitter-buffered player, PCM helpers
src/components/          Talk button, timeline rows, connection pill
```

Useful commands:

```bash
npx expo start
npx expo run:ios
npx tsc --noEmit
```
