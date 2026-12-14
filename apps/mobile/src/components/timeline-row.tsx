import { memo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { ROLE_LABELS, type BurstItem } from '@walkie/protocol';
import { colors, radius, space } from '@/lib/theme';

const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const seconds = (ms: number) => `${Math.max(1, Math.round(ms / 1000))}s`;

interface Props {
  item: BurstItem;
  meId: string;
  playing: boolean;
  onPlay(item: BurstItem): void;
  onStop(): void;
}

/** One saved message: who, when, the transcript, and a play button. */
export const TimelineRow = memo(function TimelineRow({ item, meId, playing, onPlay, onStop }: Props) {
  const mine = item.user.id === meId;
  const transcript =
    item.transcriptStatus === 'done'
      ? item.transcript || '(nothing said)'
      : item.transcriptStatus === 'pending'
        ? 'Transcribing…'
        : item.transcriptStatus === 'failed'
          ? 'Transcript unavailable'
          : null;

  return (
    <View style={[styles.row, mine && styles.mine]}>
      <View style={[styles.avatar, { backgroundColor: mine ? '#14532D' : '#1E3A8A' }]}>
        <Text style={styles.avatarText}>{item.user.name.slice(0, 1).toUpperCase()}</Text>
      </View>
      <View style={styles.body}>
        <Text style={styles.meta}>
          <Text style={styles.name}>{mine ? 'You' : item.user.name}</Text>
          {`  ${ROLE_LABELS[item.user.role]} · ${time(item.createdAt)} · ${seconds(item.durationMs)}`}
        </Text>
        {transcript ? (
          <Text style={[styles.transcript, item.transcriptStatus !== 'done' && styles.dim]}>{transcript}</Text>
        ) : null}
        {item.endReason !== 'released' ? <Text style={styles.cut}>Cut off ({item.endReason.replace('_', ' ')})</Text> : null}
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={playing ? 'Stop' : 'Play message'}
        onPress={() => (playing ? onStop() : onPlay(item))}
        style={[styles.play, playing && styles.playing]}
        hitSlop={8}
      >
        <Text style={styles.playText}>{playing ? '■' : '▶'}</Text>
      </Pressable>
    </View>
  );
});

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    padding: space.md,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    marginHorizontal: space.lg,
    marginVertical: space.xs,
  },
  mine: { backgroundColor: '#0F1C17' },
  avatar: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  avatarText: { color: colors.text, fontWeight: '700' },
  body: { flex: 1, gap: 2 },
  meta: { color: colors.muted, fontSize: 12 },
  name: { color: colors.text, fontWeight: '600', fontSize: 14 },
  transcript: { color: colors.text, fontSize: 15, lineHeight: 20 },
  dim: { color: colors.faint, fontStyle: 'italic' },
  cut: { color: colors.waiting, fontSize: 12 },
  play: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: colors.surfaceRaised,
    alignItems: 'center',
    justifyContent: 'center',
  },
  playing: { backgroundColor: colors.listen },
  playText: { color: colors.text, fontSize: 13 },
});
