import { useQuery } from '@tanstack/react-query';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { BurstItem } from '@walkie/protocol';
import { ConnectionPill } from '@/components/connection-pill';
import { PttButton, type PttVisualState } from '@/components/ptt-button';
import { TimelineRow } from '@/components/timeline-row';
import { useChannel } from '@/hooks/use-channel';
import { api } from '@/lib/api';
import { colors, radius, space } from '@/lib/theme';

export default function ChannelScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const channel = useChannel(id);
  const channels = useQuery({ queryKey: ['channels'], queryFn: api.channels });
  const info = channels.data?.find((c) => c.id === id);

  // The "0:07" counter while talking.
  const [elapsed, setElapsed] = useState(0);
  const { talkStartedAt } = channel;
  useEffect(() => {
    if (!talkStartedAt) return;
    const timer = setInterval(() => setElapsed(Math.floor((Date.now() - talkStartedAt) / 1000)), 250);
    return () => {
      clearInterval(timer);
      setElapsed(0);
    };
  }, [talkStartedAt]);

  const listeningTo = channel.floor && channel.floor.user.id !== channel.me.id ? channel.floor.user : null;
  const online = channel.status === 'online' && channel.joined;
  const pttState: PttVisualState = !online
    ? 'offline'
    : channel.talk === 'requesting'
      ? 'requesting'
      : channel.talk === 'talking'
        ? 'talking'
        : listeningTo
          ? 'listening'
          : 'idle';
  const sublabel =
    pttState === 'talking'
      ? `0:${String(elapsed).padStart(2, '0')} · release to send`
      : pttState === 'listening'
        ? listeningTo!.name
        : pttState === 'offline'
          ? 'Reconnecting…'
          : undefined;

  const others = channel.members.filter((m) => m.id !== channel.me.id);
  const newestFirst = useMemo(() => [...channel.items].reverse(), [channel.items]);

  const renderItem = useCallback(
    ({ item }: { item: BurstItem }) => (
      <TimelineRow
        item={item}
        meId={channel.me.id}
        playing={channel.playingId === item.id}
        onPlay={channel.playItem}
        onStop={channel.stopPlayback}
      />
    ),
    [channel.me.id, channel.playingId, channel.playItem, channel.stopPlayback],
  );

  return (
    <SafeAreaView style={styles.safe} edges={['bottom']}>
      <Stack.Screen
        options={{
          title: info?.name ?? 'Channel',
          headerRight: () => (
            <Pressable hitSlop={10} testID="open-handover" onPress={() => router.push(`/handover/${id}`)}>
              <Text style={styles.headerAction}>Handover</Text>
            </Pressable>
          ),
        }}
      />

      <View style={styles.statusRow}>
        <ConnectionPill status={channel.status} joined={channel.joined} rttMs={channel.rttMs} />
        <Text style={styles.members} numberOfLines={1}>
          {others.length === 0 ? 'Nobody else here' : `With ${others.map((m) => m.name).join(', ')}`}
        </Text>
      </View>

      {channel.notice ? (
        <View style={[styles.banner, styles.bannerWarn]} testID="notice">
          <Text style={styles.bannerText}>{channel.notice}</Text>
        </View>
      ) : null}

      <FlatList
        data={newestFirst}
        inverted
        keyExtractor={(item) => item.id}
        renderItem={renderItem}
        style={styles.timeline}
        contentContainerStyle={styles.timelineContent}
        ListEmptyComponent={
          <Text style={styles.empty}>
            {channel.loading
              ? 'Loading…'
              : channel.loadError
                ? channel.loadError.message
                : 'No messages yet. Hold the button and say something.'}
          </Text>
        }
      />

      <View style={styles.controls}>
        <PttButton state={pttState} sublabel={sublabel} onPressIn={channel.pressIn} onPressOut={channel.pressOut} />
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  headerAction: { color: colors.accent, fontWeight: '700', fontSize: 16 },
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.lg, paddingBottom: space.sm },
  members: { color: colors.muted, fontSize: 13, flex: 1 },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginHorizontal: space.lg,
    marginBottom: space.sm,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderRadius: radius.md,
  },
  bannerWarn: { backgroundColor: '#3A2C0B' },
  bannerText: { color: colors.text, fontSize: 14, flexShrink: 1 },
  timeline: { flex: 1 },
  timelineContent: { paddingVertical: space.sm },
  // No transform here: FlatList already flips ListEmptyComponent back for `inverted`
  // (scale -1 on Android, scaleY -1 on iOS), and a transform of ours would replace that.
  empty: { color: colors.muted, textAlign: 'center', padding: space.xl },
  controls: { alignItems: 'center', paddingVertical: space.md, borderTopWidth: 1, borderTopColor: colors.border },
});
