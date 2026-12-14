import { Redirect } from 'expo-router';
import { useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ROLE_LABELS, type Role } from '@walkie/protocol';
import { Button } from '@/components/button';
import { useSlow } from '@/hooks/use-slow';
import { WAKING_HINT } from '@/lib/api';
import { useSession } from '@/lib/session';
import { colors, radius, space } from '@/lib/theme';

const ROLES = Object.keys(ROLE_LABELS) as Role[];

export default function SignIn() {
  const token = useSession((s) => s.token);
  const signIn = useSession((s) => s.signIn);
  const [name, setName] = useState('');
  const [role, setRole] = useState<Role>('nurse');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const slow = useSlow(busy);

  if (token) return <Redirect href="/channels" />;

  const submit = async () => {
    if (!name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await signIn(name.trim(), role);
    } catch (e) {
      setError((e as Error).message === 'Network request failed' ? 'Cannot reach the server.' : (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <SafeAreaView style={styles.safe}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.container}>
        <View style={styles.hero}>
          <Text style={styles.logo}>◉</Text>
          <Text style={styles.title}>Walkie</Text>
          <Text style={styles.subtitle}>Push-to-talk for the night shift</Text>
        </View>

        <View style={styles.form}>
          <Text style={styles.label}>Your name</Text>
          <TextInput
            testID="name-input"
            value={name}
            onChangeText={setName}
            placeholder="e.g. Anna"
            placeholderTextColor={colors.faint}
            style={styles.input}
            autoCapitalize="words"
            autoCorrect={false}
            maxLength={40}
            returnKeyType="go"
            onSubmitEditing={submit}
          />

          <Text style={styles.label}>Role</Text>
          <View style={styles.roles}>
            {ROLES.map((r) => (
              <Pressable
                key={r}
                accessibilityRole="radio"
                accessibilityState={{ selected: role === r }}
                onPress={() => setRole(r)}
                style={[styles.role, role === r && styles.roleSelected]}
              >
                <Text style={[styles.roleText, role === r && styles.roleTextSelected]}>{ROLE_LABELS[r]}</Text>
              </Pressable>
            ))}
          </View>

          {error ? <Text style={styles.error}>{error}</Text> : null}
          {slow ? <Text style={styles.hint}>{WAKING_HINT}</Text> : null}
          <Button title="Start shift" onPress={submit} loading={busy} disabled={!name.trim()} testID="start-shift" />
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  container: { flex: 1, justifyContent: 'center', padding: space.xl, gap: 40, maxWidth: 480, width: '100%', alignSelf: 'center' },
  hero: { alignItems: 'center', gap: space.xs },
  logo: { fontSize: 48, color: colors.talk },
  title: { fontSize: 34, fontWeight: '800', color: colors.text },
  subtitle: { fontSize: 15, color: colors.muted },
  form: { gap: space.sm },
  label: { color: colors.muted, fontSize: 13, fontWeight: '600', marginTop: space.sm },
  input: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radius.md,
    color: colors.text,
    fontSize: 17,
    paddingHorizontal: space.md,
    paddingVertical: space.md,
  },
  roles: { flexDirection: 'row', gap: space.sm, flexWrap: 'wrap', marginBottom: space.lg },
  role: {
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
  },
  roleSelected: { backgroundColor: colors.accent, borderColor: colors.accent },
  roleText: { color: colors.muted, fontWeight: '600' },
  roleTextSelected: { color: '#fff' },
  error: { color: colors.danger, marginBottom: space.sm },
  hint: { color: colors.muted, marginBottom: space.sm },
});
