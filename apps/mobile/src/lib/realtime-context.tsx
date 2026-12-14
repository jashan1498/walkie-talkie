import { createContext, useContext, useEffect, useMemo, type ReactNode } from 'react';
import { AppState } from 'react-native';
import { RealtimeClient } from './realtime';
import { useSession } from './session';

const RealtimeContext = createContext<RealtimeClient | null>(null);

/** Owns the app's single WebSocket for as long as someone is signed in. */
export function RealtimeProvider({ children }: { children: ReactNode }) {
  const token = useSession((s) => s.token);
  const client = useMemo(() => (token ? new RealtimeClient(token) : null), [token]);

  useEffect(() => {
    if (!client) return;
    const realtime = client;
    realtime.start();

    // Coming back to the app is the moment to reconnect, not after the next backoff step.
    const appState = AppState.addEventListener('change', (state) => {
      if (state === 'active') realtime.reconnectNow();
    });

    return () => {
      appState.remove();
      realtime.stop();
    };
  }, [client]);

  return <RealtimeContext.Provider value={client}>{children}</RealtimeContext.Provider>;
}

export function useRealtime(): RealtimeClient | null {
  return useContext(RealtimeContext);
}
