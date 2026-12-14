import { create } from 'zustand';
import type { Role, SessionResponse, User } from '@walkie/protocol';
import { API_URL } from './config';
import { kv } from './kv';

const STORAGE_KEY = 'walkie.session';

interface SessionState {
  ready: boolean;
  token: string | null;
  user: User | null;
  load(): Promise<void>;
  signIn(name: string, role: Role): Promise<void>;
  signOut(): Promise<void>;
}

export const useSession = create<SessionState>((set) => ({
  ready: false,
  token: null,
  user: null,

  async load() {
    try {
      const raw = await kv.get(STORAGE_KEY);
      const saved = raw ? (JSON.parse(raw) as SessionResponse) : null;
      set({ ready: true, token: saved?.token ?? null, user: saved?.user ?? null });
    } catch {
      set({ ready: true });
    }
  },

  async signIn(name, role) {
    const res = await fetch(`${API_URL}/api/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, role }),
    });
    if (!res.ok) throw new Error(`Could not start a session (${res.status})`);
    const session = (await res.json()) as SessionResponse;
    await kv.set(STORAGE_KEY, JSON.stringify(session));
    set({ token: session.token, user: session.user });
  },

  async signOut() {
    await kv.remove(STORAGE_KEY);
    set({ token: null, user: null });
  },
}));
