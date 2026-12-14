import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DarkTheme, Stack, ThemeProvider } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { wakeServer } from '@/lib/api';
import { RealtimeProvider } from '@/lib/realtime-context';
import { useSession } from '@/lib/session';
import { colors } from '@/lib/theme';

void SplashScreen.preventAutoHideAsync();

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 2, refetchOnWindowFocus: false } },
});

const theme = {
  ...DarkTheme,
  colors: { ...DarkTheme.colors, background: colors.bg, card: colors.bg, border: colors.border, primary: colors.accent, text: colors.text },
};

export default function RootLayout() {
  const ready = useSession((s) => s.ready);
  const load = useSession((s) => s.load);
  const signedIn = useSession((s) => !!s.user);

  useEffect(() => {
    wakeServer();
    void load();
  }, [load]);

  useEffect(() => {
    if (ready) void SplashScreen.hideAsync();
  }, [ready]);

  if (!ready) return null;

  return (
    <QueryClientProvider client={queryClient}>
      <RealtimeProvider>
        <ThemeProvider value={theme}>
          <StatusBar style="light" />
          <Stack screenOptions={{ headerStyle: { backgroundColor: colors.bg }, headerTintColor: colors.text }}>
            <Stack.Screen name="index" options={{ headerShown: false }} />
            <Stack.Screen name="sign-in" options={{ headerShown: false }} />
            {/* A link to a channel while signed out (or after a 401) lands on sign-in instead. */}
            <Stack.Protected guard={signedIn}>
              <Stack.Screen name="channels/index" options={{ title: 'Channels' }} />
              <Stack.Screen name="channels/[id]" options={{ title: '' }} />
              <Stack.Screen name="handover/[id]" options={{ title: 'Shift handover', presentation: 'modal' }} />
            </Stack.Protected>
          </Stack>
        </ThemeProvider>
      </RealtimeProvider>
    </QueryClientProvider>
  );
}
