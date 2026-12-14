import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { BurstEndReason, BurstItem, Floor, ServerMessage, User } from '@walkie/protocol';
import { api } from '@/lib/api';
import { ensureMicPermission, Microphone } from '@/lib/audio/microphone';
import { isDigitalSilence } from '@/lib/audio/pcm';
import { Player } from '@/lib/audio/player';
import { haptics } from '@/lib/haptics';
import type { ConnectionStatus } from '@/lib/realtime';
import { useRealtime } from '@/lib/realtime-context';
import { useSession } from '@/lib/session';

export type TalkState = 'idle' | 'requesting' | 'talking';

/** One second of 40 ms frames. */
const SILENT_FRAMES_BEFORE_WARNING = 25;

const END_REASON_TEXT: Partial<Record<BurstEndReason, string>> = {
  silence: 'Your message was cut off: no audio reached the server.',
  max_length: 'Messages are limited to 60 seconds.',
  disconnected: 'Connection lost. Your message was cut off.',
};

/** Merges messages into the cached timeline: one copy per id, in seq order. */
const byId = (items: BurstItem[] | undefined, incoming: BurstItem[]) => {
  const map = new Map((items ?? []).map((item) => [item.id, item]));
  for (const item of incoming) map.set(item.id, item);
  return [...map.values()].sort((a, b) => a.seq - b.seq);
};
const maxSeq = (items: BurstItem[] | undefined) => (items ?? []).reduce((max, i) => Math.max(max, i.seq), 0);

const audioCache = new Map<string, Int16Array>();
async function loadAudio(burstId: string): Promise<Int16Array> {
  const cached = audioCache.get(burstId);
  if (cached) return cached;
  const pcm = await api.burstAudio(burstId);
  audioCache.set(burstId, pcm);
  if (audioCache.size > 30) audioCache.delete(audioCache.keys().next().value!);
  return pcm;
}

/**
 * Everything the channel screen needs: the live connection, push-to-talk,
 * live and replayed audio, and a timeline that survives reconnects.
 *
 * Saved messages live in the TanStack Query cache. REST fills it; WebSocket
 * events are merged into it. After a reconnect, everything newer than the
 * highest seq we hold is fetched, so nothing said in a dead spot is lost.
 */
export function useChannel(channelId: string) {
  const realtime = useRealtime();
  const me = useSession((s) => s.user) as User;
  const queryClient = useQueryClient();
  const queryKey = ['timeline', channelId];

  const timeline = useQuery({
    queryKey,
    queryFn: () => api.timeline(channelId),
    staleTime: Infinity,
  });

  const [player] = useState(() => new Player());
  const [mic] = useState(() => new Microphone());

  // Opening a channel is the natural moment to ask for the microphone, rather
  // than in the middle of someone's first press.
  useEffect(() => {
    void ensureMicPermission();
  }, []);
  const [statusUpdate, setStatus] = useState<ConnectionStatus | null>(null);
  const status = statusUpdate ?? realtime?.status ?? 'connecting';
  const [rttMs, setRttMs] = useState<number | null>(null);
  const [joined, setJoined] = useState(false);
  const [members, setMembers] = useState<User[]>([]);
  const [floor, setFloorState] = useState<Floor | null>(null);
  const [talk, setTalkState] = useState<TalkState>('idle');
  const [talkStartedAt, setTalkStartedAt] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [playingId, setPlayingId] = useState<string | null>(null);

  // Mutable state read by event handlers; React state above mirrors it for rendering.
  const s = useRef({
    floor: null as Floor | null,
    talk: 'idle' as TalkState,
    pressed: false,
    granted: false,
    preroll: [] as ArrayBuffer[],
    silentFrames: 0,
  }).current;

  const setFloor = useCallback(
    (next: Floor | null) => {
      s.floor = next;
      setFloorState(next);
    },
    [s],
  );
  const setTalk = useCallback(
    (next: TalkState) => {
      s.talk = next;
      setTalkState(next);
      setTalkStartedAt(next === 'talking' ? Date.now() : null);
    },
    [s],
  );

  const someoneElseTalking = useCallback(() => !!s.floor && s.floor.user.id !== me.id, [s, me.id]);
  const busy = useCallback(() => someoneElseTalking() || s.talk !== 'idle', [s, someoneElseTalking]);

  // -- playback -------------------------------------------------------------------

  const playBurst = useCallback(
    async (item: BurstItem) => {
      setPlayingId(item.id);
      try {
        const pcm = await loadAudio(item.id);
        if (!busy()) await player.playClip(pcm);
      } catch {
        setNotice("Couldn't load that message.");
      } finally {
        setPlayingId((current) => (current === item.id ? null : current));
      }
    },
    [busy, player],
  );

  const playItem = useCallback(
    (item: BurstItem) => {
      if (busy()) return;
      player.stop();
      void player.unlock();
      void playBurst(item);
    },
    [busy, player, playBurst],
  );

  const stopPlayback = useCallback(() => player.stop(), [player]);

  // -- talking --------------------------------------------------------------------

  const stopTalking = useCallback(async () => {
    await mic.stop(); // flushes the last partial frame while we still hold the floor
    s.granted = false;
    s.preroll = [];
    if (s.talk !== 'idle') realtime?.send({ t: 'talk_end' });
    setTalk('idle');
  }, [mic, s, realtime, setTalk]);

  const pressIn = useCallback(async () => {
    if (s.pressed || !realtime) return;
    s.pressed = true;
    if (someoneElseTalking()) {
      haptics.denied();
      setNotice(`${s.floor!.user.name} is talking`);
      return;
    }
    if (!joined) {
      haptics.denied();
      setNotice('Not connected yet');
      return;
    }
    if (!(await ensureMicPermission())) {
      haptics.denied();
      setNotice('Allow microphone access in Settings to talk');
      return;
    }
    if (!s.pressed) return; // let go while the permission dialog was up

    haptics.press();
    player.stop(); // talking stops any replay
    void player.unlock();
    s.granted = false;
    s.preroll = [];
    s.silentFrames = 0;
    setTalk('requesting');
    realtime.send({ t: 'talk_start' });

    try {
      // Start the mic right away and hold frames until the floor is granted,
      // so the first syllable isn't lost waiting for the round trip.
      await mic.start((frame) => {
        // Android hands an app exact zeros while another app holds the microphone.
        // Say so, rather than let someone talk into a message nobody can hear.
        if (!isDigitalSilence(frame)) s.silentFrames = 0;
        else if (++s.silentFrames === SILENT_FRAMES_BEFORE_WARNING) {
          setNotice('Your microphone is sending only silence. Another app may be using it.');
        }
        if (s.granted) realtime.sendAudio(frame);
        else if (s.talk === 'requesting') s.preroll.push(frame);
      });
      if (!s.pressed) await stopTalking();
    } catch (error) {
      setNotice(`Microphone unavailable: ${(error as Error).message}`);
      await stopTalking();
    }
  }, [s, realtime, someoneElseTalking, joined, player, setTalk, mic, stopTalking]);

  const pressOut = useCallback(async () => {
    if (!s.pressed) return;
    s.pressed = false;
    if (s.talk !== 'idle') await stopTalking();
  }, [s, stopTalking]);

  // -- live events ------------------------------------------------------------------

  useEffect(() => {
    if (!realtime) return;

    const fetchAfter = async (seq: number) => {
      const items = await api.timeline(channelId, seq);
      queryClient.setQueryData<BurstItem[]>(queryKey, (old) => byId(old, items));
    };

    const onMessage = (m: ServerMessage) => {
      switch (m.t) {
        case 'joined': {
          if (m.channelId !== channelId) return;
          setJoined(true);
          setMembers(m.members);
          setFloor(m.floor);
          if (m.floor && m.floor.user.id !== me.id) {
            player.beginStream();
          }
          // Catch-up: the server says how far the channel has got; fetch anything we don't have.
          const cached = queryClient.getQueryData<BurstItem[]>(queryKey);
          if (cached && m.lastSeq > maxSeq(cached)) {
            fetchAfter(maxSeq(cached)).catch(() => setNotice("Couldn't load missed messages."));
          }
          return;
        }
        case 'presence':
          if (m.channelId === channelId) setMembers(m.members);
          return;
        case 'floor': {
          if (m.channelId !== channelId) return;
          setFloor(m.floor);
          if (m.floor && m.floor.user.id !== me.id) {
            player.beginStream(); // also interrupts any replay
            haptics.incoming();
          } else if (!m.floor) {
            if (s.talk !== 'idle' && m.endReason && m.endReason !== 'released') {
              haptics.denied();
              setNotice(END_REASON_TEXT[m.endReason] ?? 'Your message ended.');
              s.pressed = false;
              void stopTalking();
            }
          }
          return;
        }
        case 'talk_granted':
          if (!s.pressed) {
            realtime.send({ t: 'talk_end' });
            return;
          }
          s.granted = true;
          for (const frame of s.preroll.splice(0)) realtime.sendAudio(frame);
          setTalk('talking');
          haptics.granted();
          return;
        case 'talk_denied':
          s.granted = false;
          s.preroll = [];
          void mic.stop();
          setTalk('idle');
          haptics.denied();
          setNotice(m.floor ? `${m.floor.user.name} is talking` : 'Not connected to this channel');
          return;
        case 'item': {
          if (m.item.channelId !== channelId) return;
          const cached = queryClient.getQueryData<BurstItem[]>(queryKey);
          const before = maxSeq(cached);
          queryClient.setQueryData<BurstItem[]>(queryKey, (old) => byId(old, [m.item]));
          // A gap in the numbers means an event was lost on the way: fetch it.
          if (cached && m.item.seq > before + 1) void fetchAfter(before).catch(() => undefined);
          return;
        }
        case 'item_updated':
          if (m.item.channelId === channelId) {
            queryClient.setQueryData<BurstItem[]>(queryKey, (old) => byId(old, [m.item]));
          }
          return;
        case 'pong':
          setRttMs(realtime.rttMs);
          return;
        case 'error':
          setNotice(m.message);
          return;
      }
    };

    const unsubscribe = realtime.subscribe({
      onMessage,
      onAudio: (frame) => {
        if (someoneElseTalking()) player.enqueue(frame);
      },
      onStatus: (next) => {
        setStatus(next);
        if (next !== 'online') {
          setJoined(false);
          setFloor(null);
          if (s.talk !== 'idle') {
            s.pressed = false;
            setNotice(END_REASON_TEXT.disconnected!);
            void stopTalking();
          }
        }
      },
    });

    realtime.join(channelId);

    return () => {
      unsubscribe();
      realtime.leave(channelId);
      s.pressed = false;
      void mic.stop();
      player.stop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [realtime, channelId]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 3500);
    return () => clearTimeout(timer);
  }, [notice]);

  return {
    me,
    status,
    rttMs,
    joined,
    members,
    floor,
    talk,
    talkStartedAt,
    notice,
    items: timeline.data ?? [],
    loading: timeline.isLoading,
    loadError: timeline.error as Error | null,
    playingId,
    pressIn,
    pressOut,
    playItem,
    stopPlayback,
  };
}
