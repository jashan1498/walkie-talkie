import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Redirect, Stack, router } from 'expo-router';
import { useHeaderHeight } from 'expo-router/react-navigation';
import { useRef, useState } from 'react';
import { FlatList, KeyboardAvoidingView, Platform, Pressable, RefreshControl, StyleSheet, Text, TextInput, View, type TextInputInstance } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ROLE_LABELS } from '@walkie/protocol';
import { Button } from '@/components/button';
import { useSlow } from '@/hooks/use-slow';
import { WAKING_HINT, api } from '@/lib/api';
import { useSession } from '@/lib/session';
import { colors, radius, space } from '@/lib/theme';

export default function Channels() {
  const user = useSession((s) => s.user);
  const signOut = useSession((s) => s.signOut);
  const queryClient = useQueryClient();
  const channels = useQuery({ queryKey: ['channels'], queryFn: api.channels, enabled: !!user });
  const slow = useSlow(channels.isLoading);
  const headerHeight = useHeaderHeight();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const descriptionInput = useRef<TextInputInstance>(null);
  const create = useMutation({
    mutationFn: (input: { name: string; description: string }) => api.createChannel(input.name, input.description),
    onSuccess: () => {
      setName('');
      setDescription('');
      void queryClient.invalidateQueries({ queryKey: ['channels'] });
    },
  });
  const submit = () => {
    if (name.trim()) create.mutate({ name: name.trim(), description: description.trim() });
  };

  if (!user) return <Redirect href="/sign-in" />;

  return (
    <SafeAreaView style={styles.safe} edges={['bottom']}>
      <Stack.Screen
        options={{
          headerRight: () => (
            <Pressable onPress={() => void signOut()} hitSlop={10}>
              <Text style={styles.signOut}>End shift</Text>
            </Pressable>
          ),
        }}
      />
      {/* iOS: lift the two fields above the keyboard. Android resizes the window itself (adjustResize). */}
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={headerHeight} style={styles.safe}>
        <Text style={styles.whoami}>
          On shift as <Text style={styles.strong}>{user.name}</Text> · {ROLE_LABELS[user.role]}
        </Text>
        <FlatList
          data={channels.data ?? []}
          keyExtractor={(c) => c.id}
          refreshControl={
            <RefreshControl refreshing={channels.isRefetching} onRefresh={() => void channels.refetch()} tintColor={colors.muted} />
          }
          contentContainerStyle={styles.list}
          ListEmptyComponent={
            <Text style={styles.empty}>
              {channels.isLoading ? (slow ? WAKING_HINT : 'Loading channels…') : (channels.error as Error | null)?.message ?? 'No channels yet.'}
            </Text>
          }
          renderItem={({ item }) => (
            <Pressable
              onPress={() => router.push(`/channels/${item.id}`)}
              style={({ pressed }) => [styles.card, pressed && styles.cardPressed]}
              testID={`channel-${item.name}`}
            >
              <View style={styles.cardIcon}>
                <Text style={styles.cardIconText}>◉</Text>
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.cardTitle}>{item.name}</Text>
                {item.description ? <Text style={styles.cardSub}>{item.description}</Text> : null}
              </View>
              <Text style={styles.chevron}>›</Text>
            </Pressable>
          )}
        />
        <View style={styles.create}>
          <View style={styles.fields}>
            <TextInput
              value={name}
              onChangeText={setName}
              placeholder="New channel name"
              placeholderTextColor={colors.faint}
              style={styles.input}
              maxLength={40}
              returnKeyType="next"
              submitBehavior="submit"
              onSubmitEditing={() => descriptionInput.current?.focus()}
            />
            <TextInput
              ref={descriptionInput}
              value={description}
              onChangeText={setDescription}
              placeholder="Description (optional)"
              placeholderTextColor={colors.faint}
              style={styles.input}
              maxLength={120}
              returnKeyType="done"
              onSubmitEditing={submit}
            />
          </View>
          <Button title="Add" variant="secondary" onPress={submit} disabled={!name.trim()} loading={create.isPending} />
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  whoami: { color: colors.muted, paddingHorizontal: space.lg, paddingVertical: space.sm },
  strong: { color: colors.text, fontWeight: '600' },
  list: { padding: space.lg, gap: space.sm },
  empty: { color: colors.muted, textAlign: 'center', marginTop: 40 },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    padding: space.lg,
  },
  cardPressed: { backgroundColor: colors.surfaceRaised },
  cardIcon: { width: 40, height: 40, borderRadius: 20, backgroundColor: '#0F2547', alignItems: 'center', justifyContent: 'center' },
  cardIconText: { color: colors.listen, fontSize: 18 },
  cardTitle: { color: colors.text, fontSize: 17, fontWeight: '700' },
  cardSub: { color: colors.muted, fontSize: 13, marginTop: 2 },
  chevron: { color: colors.faint, fontSize: 28 },
  create: { flexDirection: 'row', alignItems: 'center', gap: space.sm, padding: space.lg, borderTopWidth: 1, borderTopColor: colors.border },
  fields: { flex: 1, gap: space.sm },
  input: {
    minHeight: 48,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    color: colors.text,
    paddingHorizontal: space.md,
    fontSize: 16,
  },
  signOut: { color: colors.muted, fontWeight: '600' },
});
