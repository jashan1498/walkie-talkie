import { WAV_HEADER_BYTES, type BurstItem, type Channel, type CreateChannelRequest, type HandoverResponse } from '@walkie/protocol';
import { API_URL } from './config';
import { useSession } from './session';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function request(path: string, init: RequestInit = {}): Promise<Response> {
  const token = useSession.getState().token;
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      ...init,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...init.headers,
      },
    });
  } catch {
    throw new ApiError(0, 'No connection to the server');
  }
  if (res.status === 401) {
    void useSession.getState().signOut();
    throw new ApiError(401, 'Your session expired. Sign in again.');
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new ApiError(res.status, body?.error ?? `Request failed (${res.status})`);
  }
  return res;
}

async function json<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await request(path, init);
  return (res.status === 204 ? undefined : await res.json()) as T;
}

export const api = {
  channels: () => json<Channel[]>('/api/channels'),

  createChannel: (name: string, description?: string) =>
    json<Channel>('/api/channels', {
      method: 'POST',
      body: JSON.stringify({ name, description: description || undefined } satisfies CreateChannelRequest),
    }),

  timeline: (channelId: string, after?: number) =>
    json<BurstItem[]>(`/api/channels/${channelId}/timeline${after === undefined ? '' : `?after=${after}`}`),

  handover: (channelId: string, hours = 12) =>
    json<HandoverResponse>(`/api/channels/${channelId}/handover`, {
      method: 'POST',
      body: JSON.stringify({ hours }),
    }),

  /** A saved transmission as 16 kHz PCM16 samples. */
  async burstAudio(burstId: string): Promise<Int16Array> {
    const res = await request(`/api/bursts/${burstId}/audio`);
    const wav = await res.arrayBuffer();
    return new Int16Array(wav, WAV_HEADER_BYTES, (wav.byteLength - WAV_HEADER_BYTES) >> 1);
  },
};
