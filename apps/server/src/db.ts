import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';

/**
 * The database is Postgres. With DATABASE_URL set it is a real server (the
 * free Render Postgres in production). Without it, it is PGlite: Postgres
 * compiled to WebAssembly, running inside the Node process with its files in
 * DATA_DIR, so local development needs nothing installed. Same SQL either way.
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

-- Saved messages as WAV, at most 60 s (about 2 MB) each.
CREATE TABLE IF NOT EXISTS audio (
  key   text PRIMARY KEY,
  body  bytea NOT NULL
);
`;

export async function openDb(options: { databaseUrl?: string; dataDir: string }): Promise<Db> {
  if (options.databaseUrl) return openPostgres(options.databaseUrl);

  let lite: PGlite;
  if (options.dataDir === ':memory:') {
    lite = new PGlite();
  } else {
    const dir = path.resolve(options.dataDir, 'pglite');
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

async function openPostgres(connectionString: string): Promise<Db> {
  const pool = new pg.Pool({ connectionString, max: 5 });
  // A dropped idle connection is replaced on the next query; it must not crash the process.
  pool.on('error', (error) => console.error('postgres: idle connection lost', error.message));
  await pool.query(SCHEMA);
  return {
    async query<T>(sql: string, params: unknown[] = []) {
      const result = await pool.query(sql, params);
      return result.rows as T[];
    },
    close: () => pool.end(),
  };
}
