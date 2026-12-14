import { randomUUID } from 'node:crypto';
import type { BurstEndReason, BurstItem, Channel, Role, TranscriptStatus, User } from '@walkie/protocol';
import type { Db } from './db';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (value: string) => UUID.test(value);

const iso = (value: Date | string) => new Date(value).toISOString();

interface ChannelRow {
  id: string;
  name: string;
  description: string | null;
  last_seq: number;
  created_at: Date;
}

interface BurstRow {
  id: string;
  channel_id: string;
  seq: number;
  started_at: Date;
  duration_ms: number;
  end_reason: BurstEndReason;
  transcript: string | null;
  transcript_status: TranscriptStatus;
  audio_key: string;
  user_id: string;
  user_name: string;
  user_role: Role;
}

const toChannel = (r: ChannelRow): Channel => ({
  id: r.id,
  name: r.name,
  description: r.description,
  createdAt: iso(r.created_at),
  lastSeq: r.last_seq,
});

const toBurst = (r: BurstRow): BurstItem => ({
  id: r.id,
  channelId: r.channel_id,
  seq: r.seq,
  createdAt: iso(r.started_at),
  user: { id: r.user_id, name: r.user_name, role: r.user_role },
  durationMs: r.duration_ms,
  endReason: r.end_reason,
  transcript: r.transcript,
  transcriptStatus: r.transcript_status,
});

const BURST_SELECT = `
  SELECT b.id, b.channel_id, b.seq, b.started_at, b.duration_ms, b.end_reason,
         b.transcript, b.transcript_status, b.audio_key,
         u.id AS user_id, u.name AS user_name, u.role AS user_role
  FROM bursts b JOIN users u ON u.id = b.user_id`;

export interface TimelineQuery {
  /** Only messages with seq greater than this (catch-up after a reconnect). */
  after?: number;
  /** Only messages sent at or after this time (handover window). */
  since?: Date;
  limit: number;
}

/** All SQL lives here, mapped to the protocol types. */
export class Repo {
  constructor(private readonly db: Db) {}

  // -- users -----------------------------------------------------------------

  async createUser(name: string, role: Role): Promise<User> {
    const id = randomUUID();
    await this.db.query('INSERT INTO users (id, name, role) VALUES ($1, $2, $3)', [id, name, role]);
    return { id, name, role };
  }

  async getUser(id: string): Promise<User | null> {
    if (!isUuid(id)) return null;
    const rows = await this.db.query<User>('SELECT id, name, role FROM users WHERE id = $1', [id]);
    return rows[0] ?? null;
  }

  // -- channels --------------------------------------------------------------

  async listChannels(): Promise<Channel[]> {
    const rows = await this.db.query<ChannelRow>('SELECT * FROM channels ORDER BY created_at, name');
    return rows.map(toChannel);
  }

  async getChannel(id: string): Promise<Channel | null> {
    if (!isUuid(id)) return null;
    const rows = await this.db.query<ChannelRow>('SELECT * FROM channels WHERE id = $1', [id]);
    return rows[0] ? toChannel(rows[0]) : null;
  }

  async createChannel(name: string, description: string | null): Promise<Channel> {
    const rows = await this.db.query<ChannelRow>(
      'INSERT INTO channels (id, name, description) VALUES ($1, $2, $3) RETURNING *',
      [randomUUID(), name, description],
    );
    return toChannel(rows[0]!);
  }

  /** Creates the demo channels of a care home's night shift on first start. */
  async seedChannels(): Promise<void> {
    const [{ count }] = await this.db.query<{ count: number }>('SELECT count(*)::int AS count FROM channels');
    if (count > 0) return;
    await this.createChannel('Ward A · Night', 'Rooms 1–14, ground floor');
    await this.createChannel('Ward B · Night', 'Rooms 15–28, first floor');
    await this.createChannel('All staff', 'Whole building');
  }

  /** Reserves the next timeline position in a channel. Atomic in Postgres. */
  async nextSeq(channelId: string): Promise<number> {
    const rows = await this.db.query<{ last_seq: number }>(
      'UPDATE channels SET last_seq = last_seq + 1 WHERE id = $1 RETURNING last_seq',
      [channelId],
    );
    if (!rows[0]) throw new Error(`Channel ${channelId} not found`);
    return rows[0].last_seq;
  }

  // -- messages --------------------------------------------------------------

  async insertBurst(input: {
    id: string;
    channelId: string;
    seq: number;
    userId: string;
    startedAt: Date;
    durationMs: number;
    audioKey: string;
    endReason: BurstEndReason;
    transcriptStatus: TranscriptStatus;
  }): Promise<BurstItem> {
    await this.db.query(
      `INSERT INTO bursts (id, channel_id, seq, user_id, started_at, duration_ms, audio_key, end_reason, transcript_status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        input.id,
        input.channelId,
        input.seq,
        input.userId,
        input.startedAt.toISOString(),
        input.durationMs,
        input.audioKey,
        input.endReason,
        input.transcriptStatus,
      ],
    );
    return (await this.getBurst(input.id))!;
  }

  async getBurst(id: string): Promise<BurstItem | null> {
    const row = await this.getBurstRow(id);
    return row ? toBurst(row) : null;
  }

  async getAudioKey(id: string): Promise<string | null> {
    return (await this.getBurstRow(id))?.audio_key ?? null;
  }

  private async getBurstRow(id: string): Promise<BurstRow | null> {
    if (!isUuid(id)) return null;
    const rows = await this.db.query<BurstRow>(`${BURST_SELECT} WHERE b.id = $1`, [id]);
    return rows[0] ?? null;
  }

  async setTranscript(id: string, transcript: string | null, status: TranscriptStatus): Promise<BurstItem | null> {
    await this.db.query('UPDATE bursts SET transcript = $2, transcript_status = $3 WHERE id = $1', [
      id,
      transcript,
      status,
    ]);
    return this.getBurst(id);
  }

  /** A channel's messages in seq order. Without `after`, the latest `limit` messages. */
  async timeline(channelId: string, q: TimelineQuery): Promise<BurstItem[]> {
    const where = ['b.channel_id = $1'];
    const params: unknown[] = [channelId];
    if (q.after !== undefined) {
      params.push(q.after);
      where.push(`b.seq > $${params.length}`);
    }
    if (q.since) {
      params.push(q.since.toISOString());
      where.push(`b.started_at >= $${params.length}`);
    }
    params.push(q.limit);
    // Catch-up wants the oldest missed first; the default view wants the newest page.
    const order = q.after !== undefined ? 'ASC' : 'DESC';
    const rows = await this.db.query<BurstRow>(
      `${BURST_SELECT} WHERE ${where.join(' AND ')} ORDER BY b.seq ${order} LIMIT $${params.length}`,
      params,
    );
    const items = rows.map(toBurst);
    return order === 'ASC' ? items : items.reverse();
  }
}
