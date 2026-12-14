import { randomUUID } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import WebSocket from 'ws';
import { z } from 'zod';
import {
  LIMITS,
  type BurstEndReason,
  type ClientMessage,
  type Floor,
  type ServerMessage,
  type User,
} from '@walkie/protocol';
import type { Repo } from './repo';
import { pcmDurationMs } from './wav';

const clientMessage = z.discriminatedUnion('t', [
  z.object({ t: z.literal('join'), channelId: z.string() }),
  z.object({ t: z.literal('leave') }),
  z.object({ t: z.literal('talk_start') }),
  z.object({ t: z.literal('talk_end') }),
  z.object({ t: z.literal('ping'), ts: z.number() }),
]);

/** A listener whose socket has this much unsent data is skipped for live audio. */
const SLOW_CLIENT_BYTES = 256 * 1024;
const HEARTBEAT_MS = 15_000;

interface Client {
  id: string;
  ws: WebSocket;
  user: User;
  room: Room | null;
  alive: boolean;
  /** Text messages are handled one at a time so a slow `join` can't be overtaken. */
  queue: Promise<void>;
}

interface ActiveBurst {
  id: string;
  talker: Client;
  startedAt: Date;
  chunks: Buffer[];
  bytes: number;
  lastAudioAt: number;
}

interface Room {
  channelId: string;
  clients: Set<Client>;
  burst: ActiveBurst | null;
}

export interface FinishedBurst {
  channelId: string;
  burstId: string;
  user: User;
  startedAt: Date;
  pcm: Buffer;
  endReason: BurstEndReason;
}

export interface HubOptions {
  repo: Repo;
  log: FastifyBaseLogger;
  /** Persists a finished transmission. Called after the floor is already free. */
  onBurstFinished(burst: FinishedBurst): Promise<void>;
  talkerSilenceMs?: number;
}

/**
 * Live state for every channel on this server: who is connected, who holds
 * the floor, and the audio being relayed.
 *
 * Push-to-talk is half-duplex, so each channel has at most one talker. The
 * hub grants the floor, forwards the talker's frames to everyone else in the
 * channel as they arrive, and keeps a copy so the whole transmission can be
 * saved and replayed by people who were offline.
 *
 * Everything here is in memory on one process. docs/ARCHITECTURE.md describes
 * moving rooms and the floor lock to Redis to run several instances.
 */
export class Hub {
  private readonly rooms = new Map<string, Room>();
  private readonly clients = new Set<Client>();
  private readonly sweeper: NodeJS.Timeout;
  private readonly heartbeat: NodeJS.Timeout;
  private readonly talkerSilenceMs: number;
  private droppedFrames = 0;

  constructor(private readonly options: HubOptions) {
    this.talkerSilenceMs = options.talkerSilenceMs ?? LIMITS.talkerSilenceMs;
    this.sweeper = setInterval(() => this.sweep(), 250);
    this.heartbeat = setInterval(() => this.checkHeartbeats(), HEARTBEAT_MS);
  }

  attach(ws: WebSocket, user: User): void {
    const client: Client = { id: randomUUID(), ws, user, room: null, alive: true, queue: Promise.resolve() };
    this.clients.add(client);
    ws.binaryType = 'nodebuffer';

    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        this.onAudio(client, data as Buffer);
      } else {
        const raw = data.toString();
        client.queue = client.queue
          .then(() => this.onText(client, raw))
          .catch((error) => this.options.log.error({ err: error }, 'ws message failed'));
      }
    });
    ws.on('pong', () => {
      client.alive = true;
    });
    ws.on('close', () => this.detach(client));
    ws.on('error', (error) => this.options.log.warn({ err: error }, 'ws error'));

    this.send(client, { t: 'hello', user });
  }

  /** Sends a message to everyone currently connected to a channel. */
  broadcast(channelId: string, message: ServerMessage): void {
    const room = this.rooms.get(channelId);
    if (room) this.sendToRoom(room, message);
  }

  stats() {
    return {
      connections: this.clients.size,
      activeChannels: this.rooms.size,
      activeTransmissions: [...this.rooms.values()].filter((r) => r.burst).length,
      droppedFramesToSlowClients: this.droppedFrames,
    };
  }

  close(): void {
    clearInterval(this.sweeper);
    clearInterval(this.heartbeat);
    for (const client of this.clients) client.ws.terminate();
  }

  // -- incoming --------------------------------------------------------------

  private async onText(client: Client, raw: string): Promise<void> {
    let message: ClientMessage;
    try {
      message = clientMessage.parse(JSON.parse(raw));
    } catch {
      this.send(client, { t: 'error', message: 'Invalid message' });
      return;
    }

    switch (message.t) {
      case 'join':
        return this.join(client, message.channelId);
      case 'leave':
        return this.leave(client);
      case 'talk_start':
        return this.talkStart(client);
      case 'talk_end':
        if (client.room?.burst?.talker === client) this.endBurst(client.room, 'released');
        return;
      case 'ping':
        this.send(client, { t: 'pong', ts: message.ts });
        return;
    }
  }

  private onAudio(client: Client, frame: Buffer): void {
    const room = client.room;
    const burst = room?.burst;
    // Frames that arrive after the floor was released or lost are dropped.
    if (!room || !burst || burst.talker !== client) return;
    if (frame.length === 0 || frame.length > LIMITS.maxFrameBytes || frame.length % 2 !== 0) return;

    burst.chunks.push(frame);
    burst.bytes += frame.length;
    burst.lastAudioAt = Date.now();

    for (const listener of room.clients) {
      if (listener === client || listener.ws.readyState !== WebSocket.OPEN) continue;
      // Never let one listener on bad Wi-Fi slow down the rest: skip it for live
      // audio. It still gets the saved transmission once the burst ends.
      if (listener.ws.bufferedAmount > SLOW_CLIENT_BYTES) {
        this.droppedFrames++;
        continue;
      }
      listener.ws.send(frame, { binary: true });
    }

    if (pcmDurationMs(burst.bytes) >= LIMITS.maxBurstMs) this.endBurst(room, 'max_length');
  }

  // -- channels --------------------------------------------------------------

  private async join(client: Client, channelId: string): Promise<void> {
    const channel = await this.options.repo.getChannel(channelId);
    if (!channel) {
      this.send(client, { t: 'error', message: 'Channel not found' });
      return;
    }
    if (client.room?.channelId !== channelId) {
      this.leave(client);
      const room = this.rooms.get(channelId) ?? { channelId, clients: new Set(), burst: null };
      this.rooms.set(channelId, room);
      room.clients.add(client);
      client.room = room;
    }

    const room = client.room!;
    this.send(client, {
      t: 'joined',
      channelId,
      lastSeq: channel.lastSeq,
      members: this.members(room),
      floor: this.floorOf(room),
    });
    this.sendToRoom(room, { t: 'presence', channelId, members: this.members(room) }, client);
  }

  private leave(client: Client): void {
    const room = client.room;
    if (!room) return;
    if (room.burst?.talker === client) this.endBurst(room, 'disconnected');
    room.clients.delete(client);
    client.room = null;
    if (room.clients.size === 0 && !room.burst) {
      this.rooms.delete(room.channelId);
    } else {
      this.sendToRoom(room, { t: 'presence', channelId: room.channelId, members: this.members(room) });
    }
  }

  private detach(client: Client): void {
    this.leave(client);
    this.clients.delete(client);
  }

  // -- floor -----------------------------------------------------------------

  private talkStart(client: Client): void {
    const room = client.room;
    if (!room) {
      this.send(client, { t: 'talk_denied', reason: 'not_joined', floor: null });
      return;
    }
    if (room.burst) {
      if (room.burst.talker === client) {
        this.send(client, { t: 'talk_granted', burstId: room.burst.id });
      } else {
        this.send(client, { t: 'talk_denied', reason: 'busy', floor: this.floorOf(room) });
      }
      return;
    }

    const burst: ActiveBurst = {
      id: randomUUID(),
      talker: client,
      startedAt: new Date(),
      chunks: [],
      bytes: 0,
      lastAudioAt: Date.now(),
    };
    room.burst = burst;
    this.send(client, { t: 'talk_granted', burstId: burst.id });
    this.sendToRoom(room, { t: 'floor', channelId: room.channelId, floor: this.floorOf(room) });
  }

  private endBurst(room: Room, reason: BurstEndReason): void {
    const burst = room.burst;
    if (!burst) return;

    // Free the floor first so the next person can talk while this one saves.
    room.burst = null;
    this.sendToRoom(room, { t: 'floor', channelId: room.channelId, floor: null, endReason: reason });
    if (room.clients.size === 0) this.rooms.delete(room.channelId);

    if (pcmDurationMs(burst.bytes) < LIMITS.minBurstMs) return; // accidental tap

    this.options
      .onBurstFinished({
        channelId: room.channelId,
        burstId: burst.id,
        user: burst.talker.user,
        startedAt: burst.startedAt,
        pcm: Buffer.concat(burst.chunks, burst.bytes),
        endReason: reason,
      })
      .catch((error) => this.options.log.error({ err: error, burstId: burst.id }, 'saving transmission failed'));
  }

  /** Releases floors whose talker went quiet (app killed, network dropped) or ran too long. */
  private sweep(): void {
    const now = Date.now();
    for (const room of this.rooms.values()) {
      const burst = room.burst;
      if (!burst) continue;
      if (now - burst.lastAudioAt > this.talkerSilenceMs) this.endBurst(room, 'silence');
      else if (now - burst.startedAt.getTime() > LIMITS.maxBurstMs + 2_000) this.endBurst(room, 'max_length');
    }
  }

  /** Drops half-open connections that stopped answering pings. */
  private checkHeartbeats(): void {
    for (const client of this.clients) {
      if (!client.alive) {
        client.ws.terminate();
        continue;
      }
      client.alive = false;
      client.ws.ping();
    }
  }

  // -- helpers ---------------------------------------------------------------

  private floorOf(room: Room): Floor | null {
    const burst = room.burst;
    return burst ? { burstId: burst.id, user: burst.talker.user, startedAt: burst.startedAt.toISOString() } : null;
  }

  private members(room: Room): User[] {
    const byId = new Map<string, User>();
    for (const client of room.clients) byId.set(client.user.id, client.user);
    return [...byId.values()];
  }

  private send(client: Client, message: ServerMessage): void {
    if (client.ws.readyState === WebSocket.OPEN) client.ws.send(JSON.stringify(message));
  }

  private sendToRoom(room: Room, message: ServerMessage, except?: Client): void {
    const raw = JSON.stringify(message);
    for (const client of room.clients) {
      if (client !== except && client.ws.readyState === WebSocket.OPEN) client.ws.send(raw);
    }
  }
}
