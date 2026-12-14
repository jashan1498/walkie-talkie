import { StyleSheet, Text, View } from 'react-native';
import type { ConnectionStatus } from '@/lib/realtime';
import { colors, radius } from '@/lib/theme';

export function ConnectionPill({ status, joined, rttMs }: { status: ConnectionStatus; joined: boolean; rttMs: number | null }) {
  const online = status === 'online' && joined;
  const color = online ? colors.online : status === 'offline' ? colors.offline : colors.waiting;
  const label = online
    ? `Live${rttMs !== null ? ` · ${rttMs} ms` : ''}`
    : status === 'offline'
      ? 'Offline · reconnecting'
      : 'Connecting…';
  return (
    <View style={styles.pill} accessibilityLabel={`Connection: ${label}`} testID="connection-pill">
      <View style={[styles.dot, { backgroundColor: color }]} />
      <Text style={styles.text}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
  },
  dot: { width: 8, height: 8, borderRadius: 4 },
  text: { color: colors.muted, fontSize: 12, fontWeight: '600' },
});
