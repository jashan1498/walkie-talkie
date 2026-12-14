import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';

/**
 * The database is PGlite: real Postgres compiled to WebAssembly, running
 * inside the Node process. Same SQL as Postgres, nothing to install, and its
 * files live in DATA_DIR. Moving to a managed Postgres (RDS) only means
 * swapping this file for a `pg` pool.
 */
export interface Db {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  close(): Promise<void>;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id          uuid PRIMARY KEY,
  name        text NOT NULL,
  role        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS channels (
  id           uuid PRIMARY KEY,
  name         text NOT NULL,
  description  text,
  last_seq     integer NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS bursts (
  id                 uuid PRIMARY KEY,
  channel_id         uuid NOT NULL REFERENCES channels(id),
  seq                integer NOT NULL,
  user_id            uuid NOT NULL REFERENCES users(id),
  started_at         timestamptz NOT NULL,
  duration_ms        integer NOT NULL,
  audio_key          text NOT NULL,
  end_reason         text NOT NULL,
  transcript         text,
  transcript_status  text NOT NULL,
  UNIQUE (channel_id, seq)
);

CREATE INDEX IF NOT EXISTS bursts_channel_started_idx ON bursts (channel_id, started_at);
`;

export async function openDb(dataDir: string): Promise<Db> {
  let lite: PGlite;
  if (dataDir === ':memory:') {
    lite = new PGlite();
  } else {
    const dir = path.resolve(dataDir, 'pglite');
    fs.mkdirSync(dir, { recursive: true });
    lite = new PGlite(dir);
  }
  await lite.waitReady;
  await lite.exec(SCHEMA);
  return {
    async query<T>(sql: string, params: unknown[] = []) {
      const result = await lite.query<T>(sql, params);
      return result.rows;
    },
    close: () => lite.close(),
  };
}
