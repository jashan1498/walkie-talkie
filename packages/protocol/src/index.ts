/**
 * Wire protocol shared by the app and the server.
 *
 * Two channels, on purpose:
 * - WebSocket (`/ws`) carries live state: presence, who holds the floor, and
 *   the audio itself as binary frames.
 * - REST (`/api`) carries durable state: the channel timeline, saved audio
 *   and the handover summary.
 *
 * Every saved message gets a per-channel sequence number (`seq`). A client
 * remembers the highest seq it has seen; after a reconnect it asks REST for
 * everything after that, so a dropped connection never loses a message.
 */

/** Audio format for live frames and saved recordings: 16 kHz mono PCM16 LE. */
export const AUDIO = {
  sampleRate: 16_000,
  channels: 1,
  bytesPerSample: 2,
  /** Duration of one live frame sent over the socket. */
  frameMs: 40,
} as const;

/** Samples in one live frame (640). */
export const FRAME_SAMPLES = (AUDIO.sampleRate * AUDIO.frameMs) / 1000;
/** Bytes in one live frame (1280). */
export const FRAME_BYTES = FRAME_SAMPLES * AUDIO.bytesPerSample;
/** Size of the WAV header the server writes in front of saved audio. */
export const WAV_HEADER_BYTES = 44;

export const LIMITS = {
  /** A message is cut after this long, like a real radio. */
  maxBurstMs: 60_000,
  /** The floor is released if the talker stops sending audio for this long. */
  talkerSilenceMs: 3_000,
  /** Messages shorter than this are treated as accidental taps. */
  minBurstMs: 300,
  /** Largest binary frame the server accepts. */
  maxFrameBytes: 16_000,
} as const;

// ---------------------------------------------------------------------------
// Domain types
// ---------------------------------------------------------------------------

export type Role = 'nurse' | 'carer' | 'night_lead';

export const ROLE_LABELS: Record<Role, string> = {
  nurse: 'Nurse',
  carer: 'Care assistant',
  night_lead: 'Night lead',
};

export interface User {
  id: string;
  name: string;
  role: Role;
}

export interface Channel {
  id: string;
  name: string;
  description: string | null;
  createdAt: string;
  /** Highest seq in this channel's timeline. */
  lastSeq: number;
}

export type TranscriptStatus = 'pending' | 'done' | 'failed' | 'disabled';
export type BurstEndReason = 'released' | 'silence' | 'disconnected' | 'max_length';

/** One saved voice message (a "burst" in radio terms) in a channel's timeline. */
export interface BurstItem {
  id: string;
  channelId: string;
  seq: number;
  createdAt: string;
  user: User;
  durationMs: number;
  endReason: BurstEndReason;
  transcript: string | null;
  transcriptStatus: TranscriptStatus;
}

/** Who is talking right now in a channel. */
export interface Floor {
  burstId: string;
  user: User;
  startedAt: string;
}

// ---------------------------------------------------------------------------
// WebSocket messages (JSON text frames). Audio travels as binary frames.
// ---------------------------------------------------------------------------

export type ClientMessage =
  | { t: 'join'; channelId: string }
  | { t: 'leave' }
  /** Ask for the floor. Audio frames sent before the grant are dropped. */
  | { t: 'talk_start' }
  | { t: 'talk_end' }
  | { t: 'ping'; ts: number };

export type ServerMessage =
  | { t: 'hello'; user: User }
  | { t: 'joined'; channelId: string; lastSeq: number; members: User[]; floor: Floor | null }
  | { t: 'presence'; channelId: string; members: User[] }
  | { t: 'talk_granted'; burstId: string }
  | { t: 'talk_denied'; reason: 'busy' | 'not_joined'; floor: Floor | null }
  /** Floor changed: someone started talking (`floor` set) or stopped (`null`). */
  | { t: 'floor'; channelId: string; floor: Floor | null; endReason?: BurstEndReason }
  /** A message was saved. */
  | { t: 'item'; item: BurstItem }
  /** A saved message changed (its transcript is ready). */
  | { t: 'item_updated'; item: BurstItem }
  | { t: 'pong'; ts: number }
  | { t: 'error'; message: string };

// ---------------------------------------------------------------------------
// REST payloads
// ---------------------------------------------------------------------------

export interface SessionRequest {
  name: string;
  role: Role;
}

export interface SessionResponse {
  token: string;
  user: User;
}

export interface CreateChannelRequest {
  name: string;
  description?: string;
}

export interface HandoverSummary {
  headline: string;
  rooms: {
    room: string;
    summary: string;
    status: 'resolved' | 'needs_follow_up' | 'info';
  }[];
  openItems: string[];
  staffNotes: string[];
}

export interface HandoverResponse {
  channelId: string;
  generatedAt: string;
  /** Number of messages the summary is based on. */
  itemCount: number;
  summary: HandoverSummary;
}

export function parseServerMessage(raw: string): ServerMessage | null {
  try {
    const msg = JSON.parse(raw) as ServerMessage;
    return typeof msg === 'object' && msg !== null && typeof msg.t === 'string' ? msg : null;
  } catch {
    return null;
  }
}
