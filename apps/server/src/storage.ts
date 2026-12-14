import type { Db } from './db';

/**
 * Where saved messages are kept: WAV bytes in the database's `audio` table, so
 * one backup covers everything and the server's own disk can be thrown away.
 * At scale this interface is what moves to S3.
 */
export interface Storage {
  put(key: string, body: Buffer): Promise<void>;
  get(key: string): Promise<Buffer | null>;
}

export function createStorage(db: Db): Storage {
  return {
    async put(key, body) {
      await db.query('INSERT INTO audio (key, body) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET body = $2', [key, body]);
    },
    async get(key) {
      const rows = await db.query<{ body: Uint8Array }>('SELECT body FROM audio WHERE key = $1', [key]);
      return rows[0] ? Buffer.from(rows[0].body) : null;
    },
  };
}
