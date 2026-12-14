import { useMutation, useQuery } from '@tanstack/react-query';
import { useLocalSearchParams } from 'expo-router';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import type { HandoverSummary } from '@walkie/protocol';
import { Button } from '@/components/button';
import { api } from '@/lib/api';
import { colors, radius, space } from '@/lib/theme';

const STATUS: Record<HandoverSummary['rooms'][number]['status'], { label: string; color: string }> = {
  needs_follow_up: { label: 'Follow up', color: colors.waiting },
  resolved: { label: 'Resolved', color: colors.talk },
  info: { label: 'Info', color: colors.listen },
};

/** End-of-shift handover written by Claude from the channel's radio log. */
export default function Handover() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const channels = useQuery({ queryKey: ['channels'], queryFn: api.channels });
  const channel = channels.data?.find((c) => c.id === id);
  const handover = useMutation({ mutationFn: () => api.handover(id, 12) });
  const data = handover.data;

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <Text style={styles.channel}>{channel?.name ?? 'Channel'}</Text>
      <Text style={styles.intro}>
        Claude reads the transcribed messages from the last 12 hours of this channel and writes the handover for the
        next shift.
      </Text>

      <Button
        title={data ? 'Write it again' : 'Write handover'}
        onPress={() => handover.mutate()}
        loading={handover.isPending}
        testID="write-handover"
      />
      {handover.isPending ? <Text style={styles.muted}>Reading the radio log…</Text> : null}
      {handover.error ? <Text style={styles.error}>{(handover.error as Error).message}</Text> : null}

      {data ? (
        <View style={styles.result}>
          <Text style={styles.headline}>{data.summary.headline}</Text>

          {data.summary.rooms.length > 0 ? <Text style={styles.section}>Rooms</Text> : null}
          {data.summary.rooms.map((room) => (
            <View key={room.room} style={styles.room}>
              <View style={styles.roomHeader}>
                <Text style={styles.roomName}>Room {room.room.replace(/^room\s*/i, '')}</Text>
                <View style={[styles.chip, { borderColor: STATUS[room.status].color }]}>
                  <Text style={[styles.chipText, { color: STATUS[room.status].color }]}>{STATUS[room.status].label}</Text>
                </View>
              </View>
              <Text style={styles.body}>{room.summary}</Text>
            </View>
          ))}

          <List title="Open items" items={data.summary.openItems} />
          <List title="Staff notes" items={data.summary.staffNotes} />

          <Text style={styles.footer}>
            Based on {data.itemCount} messages · written {new Date(data.generatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.
            Check anything important against the log.
          </Text>
        </View>
      ) : null}
    </ScrollView>
  );
}

function List({ title, items }: { title: string; items: string[] }) {
  if (items.length === 0) return null;
  return (
    <View>
      <Text style={styles.section}>{title}</Text>
      {items.map((item, i) => (
        <Text key={i} style={styles.bullet}>
          • {item}
        </Text>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  content: { padding: space.lg, gap: space.md, maxWidth: 720, width: '100%', alignSelf: 'center' },
  channel: { color: colors.text, fontSize: 22, fontWeight: '800' },
  intro: { color: colors.muted, fontSize: 14, lineHeight: 20 },
  muted: { color: colors.muted, textAlign: 'center' },
  error: { color: colors.danger },
  result: { gap: space.md, marginTop: space.sm },
  headline: { color: colors.text, fontSize: 18, fontWeight: '700', lineHeight: 24 },
  section: { color: colors.muted, fontSize: 12, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 1, marginTop: space.sm, marginBottom: space.xs },
  room: { backgroundColor: colors.surface, borderRadius: radius.md, padding: space.md, gap: space.xs },
  roomHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  roomName: { color: colors.text, fontWeight: '700', fontSize: 15 },
  chip: { borderWidth: 1, borderRadius: radius.pill, paddingHorizontal: 8, paddingVertical: 2 },
  chipText: { fontSize: 12, fontWeight: '700' },
  body: { color: colors.text, fontSize: 15, lineHeight: 21 },
  bullet: { color: colors.text, fontSize: 15, lineHeight: 22 },
  footer: { color: colors.faint, fontSize: 12, marginTop: space.md },
});
