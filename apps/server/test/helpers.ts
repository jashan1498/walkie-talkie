import WebSocket from 'ws';
import { FRAME_BYTES, type BurstItem, type Channel, type ServerMessage, type SessionResponse } from '@walkie/protocol';
import { buildApp } from '../src/app';
import { testConfig, type Config } from '../src/config';

export async function startServer(overrides: Partial<Config> = {}) {
  const { app } = await buildApp(testConfig({ talkerSilenceMs: 400, ...overrides }));
  const address = await app.listen({ port: 0, host: '127.0.0.1' });
  return { app, http: address, ws: address.replace('http', 'ws') };
}

export type Server = Awaited<ReturnType<typeof startServer>>;

/** A scripted app user: REST calls plus a WebSocket that records everything it receives. */
export class TestClient {
  readonly messages: ServerMessage[] = [];
  readonly audio: Buffer[] = [];
  ws!: WebSocket;
  private waiters: (() => void)[] = [];

  private constructor(
    private readonly server: Server,
    readonly session: SessionResponse,
  ) {}

  static async create(server: Server, name: string): Promise<TestClient> {
    const res = await fetch(`${server.http}/api/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, role: 'nurse' }),
    });
    const client = new TestClient(server, (await res.json()) as SessionResponse);
    await client.connect();
    return client;
  }

  async connect(): Promise<void> {
    this.ws = new WebSocket(`${this.server.ws}/ws?token=${this.session.token}`);
    this.ws.on('message', (data, isBinary) => {
      if (isBinary) this.audio.push(data as Buffer);
      else this.messages.push(JSON.parse(data.toString()) as ServerMessage);
      this.waiters.splice(0).forEach((wake) => wake());
    });
    await this.waitFor((m) => m.t === 'hello');
  }

  send(message: object) {
    this.ws.send(JSON.stringify(message));
  }

  sendFrames(count: number, fill = 1) {
    for (let i = 0; i < count; i++) this.ws.send(Buffer.alloc(FRAME_BYTES, fill + i));
  }

  async api<T>(path: string, init: RequestInit = {}): Promise<{ status: number; body: T }> {
    const res = await fetch(`${this.server.http}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${this.session.token}`,
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...init.headers,
      },
    });
    const text = await res.text();
    return { status: res.status, body: (text ? safeJson(text) : null) as T };
  }

  async channels(): Promise<Channel[]> {
    return (await this.api<Channel[]>('/api/channels')).body;
  }

  async timeline(channelId: string, after?: number): Promise<BurstItem[]> {
    const query = after === undefined ? '' : `?after=${after}`;
    return (await this.api<BurstItem[]>(`/api/channels/${channelId}/timeline${query}`)).body;
  }

  async join(channelId: string) {
    this.send({ t: 'join', channelId });
    return this.waitFor((m) => m.t === 'joined' && m.channelId === channelId);
  }

  /** Resolves with the first received message (past or future) that matches. */
  async waitFor<T extends ServerMessage>(match: (m: ServerMessage) => boolean, timeoutMs = 3000): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const found = this.messages.find(match);
      if (found) return found as T;
      if (Date.now() > deadline) {
        throw new Error(`Timed out. Received: ${this.messages.map((m) => m.t).join(', ')}`);
      }
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve);
        setTimeout(resolve, 50);
      });
    }
  }

  async waitForAudio(count: number, timeoutMs = 3000) {
    const deadline = Date.now() + timeoutMs;
    while (this.audio.length < count) {
      if (Date.now() > deadline) throw new Error(`Got ${this.audio.length}/${count} audio frames`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  close() {
    this.ws.close();
  }
}

function safeJson(text: string) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
