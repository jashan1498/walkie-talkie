import { parseServerMessage, type ClientMessage, type ServerMessage } from '@walkie/protocol';
import { WS_URL } from './config';

export type ConnectionStatus = 'connecting' | 'online' | 'offline';

export interface RealtimeListener {
  onMessage?(message: ServerMessage): void;
  onAudio?(frame: ArrayBuffer): void;
  onStatus?(status: ConnectionStatus): void;
}

const PING_EVERY_MS = 5_000;
/** No pong for this long means the connection is dead even if TCP hasn't noticed. */
const DEAD_AFTER_MS = 12_000;
const MAX_BACKOFF_MS = 10_000;

/**
 * One WebSocket per signed-in user, shared by every screen.
 *
 * Care-home Wi-Fi drops often, so this reconnects on its own with
 * exponential backoff and jitter, re-joins the channel it was in, and uses
 * app-level pings to spot dead connections fast (TCP can take minutes).
 */
export class RealtimeClient {
  status: ConnectionStatus = 'connecting';
  rttMs: number | null = null;

  private ws: WebSocket | null = null;
  private channelId: string | null = null;
  private attempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private lastPongAt = 0;
  private stopped = false;
  private readonly listeners = new Set<RealtimeListener>();

  constructor(private readonly token: string) {}

  start(): void {
    this.stopped = false;
    this.open();
  }

  stop(): void {
    this.stopped = true;
    this.clearTimers();
    this.ws?.close();
    this.ws = null;
  }

  subscribe(listener: RealtimeListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  join(channelId: string): void {
    this.channelId = channelId;
    this.send({ t: 'join', channelId });
  }

  leave(channelId: string): void {
    if (this.channelId !== channelId) return;
    this.channelId = null;
    this.send({ t: 'leave' });
  }

  send(message: ClientMessage): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(message));
    return true;
  }

  sendAudio(frame: ArrayBuffer): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(frame);
    return true;
  }

  /** Call when the app comes back to the foreground: don't wait for the backoff timer. */
  reconnectNow(): void {
    if (this.stopped) return;
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.send({ t: 'ping', ts: Date.now() });
      return;
    }
    this.attempt = 0;
    this.clearTimers();
    this.open();
  }

  private open(): void {
    this.ws?.close();
    this.setStatus('connecting');
    const ws = new WebSocket(`${WS_URL}/ws?token=${encodeURIComponent(this.token)}`);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;

    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.attempt = 0;
      this.lastPongAt = Date.now();
      this.setStatus('online');
      if (this.channelId) this.send({ t: 'join', channelId: this.channelId });
      this.startPing();
    };

    ws.onmessage = (event: MessageEvent) => {
      if (this.ws !== ws) return;
      if (typeof event.data !== 'string') {
        const frame = event.data as ArrayBuffer;
        this.listeners.forEach((l) => l.onAudio?.(frame));
        return;
      }
      const message = parseServerMessage(event.data);
      if (!message) return;
      if (message.t === 'pong') {
        this.lastPongAt = Date.now();
        this.rttMs = Date.now() - message.ts;
      }
      this.listeners.forEach((l) => l.onMessage?.(message));
    };

    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.clearTimers();
      if (this.stopped) return;
      this.setStatus('offline');
      this.scheduleReconnect();
    };

    // onclose always follows onerror.
    ws.onerror = () => undefined;
  }

  private scheduleReconnect(): void {
    const base = Math.min(MAX_BACKOFF_MS, 500 * 2 ** this.attempt);
    const delay = base / 2 + Math.random() * (base / 2);
    this.attempt++;
    this.reconnectTimer = setTimeout(() => this.open(), delay);
  }

  private startPing(): void {
    this.pingTimer = setInterval(() => {
      if (Date.now() - this.lastPongAt > DEAD_AFTER_MS) {
        // Half-open connection: force a reconnect.
        const dead = this.ws;
        this.ws = null;
        dead?.close();
        this.clearTimers();
        this.setStatus('offline');
        this.scheduleReconnect();
        return;
      }
      this.send({ t: 'ping', ts: Date.now() });
    }, PING_EVERY_MS);
    this.send({ t: 'ping', ts: Date.now() });
  }

  private clearTimers(): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.reconnectTimer = null;
    this.pingTimer = null;
  }

  private setStatus(status: ConnectionStatus): void {
    if (this.status === status) return;
    this.status = status;
    this.listeners.forEach((l) => l.onStatus?.(status));
  }
}
