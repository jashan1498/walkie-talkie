import { z } from 'zod';

const DEV_JWT_SECRET = 'dev-only-secret-change-me-in-production';

const schema = z.object({
  NODE_ENV: z.string().default('development'),
  PORT: z.coerce.number().int().default(4000),
  HOST: z.string().default('0.0.0.0'),
  LOG_LEVEL: z.string().default('info'),
  JWT_SECRET: z.string().min(16).default(DEV_JWT_SECRET),

  /** Postgres connection string. Unset: the embedded PGlite in DATA_DIR. */
  DATABASE_URL: z.string().optional(),
  /** Folder for the embedded database (PGlite). `:memory:` keeps everything in RAM (tests). */
  DATA_DIR: z.string().default('./data'),

  /** Transcripts with OpenAI Whisper. Unset: messages are saved without text. */
  OPENAI_API_KEY: z.string().optional(),

  /** Claude model for the shift handover. Credentials come from ANTHROPIC_API_KEY. */
  HANDOVER_MODEL: z.string().default('claude-opus-5-5'),
  /** Time zone used when writing times into the handover log. */
  FACILITY_TZ: z.string().default('Europe/Copenhagen'),
});

export type Config = z.infer<typeof schema> & {
  /** Overrides used by tests. */
  talkerSilenceMs?: number;
  logger?: boolean;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // `KEY=` in an env file means "not set", not "set to an empty string".
  const config = schema.parse(Object.fromEntries(Object.entries(env).filter(([, value]) => value !== '')));
  if (config.NODE_ENV === 'production' && config.JWT_SECRET === DEV_JWT_SECRET) {
    throw new Error('Set JWT_SECRET in production.');
  }
  return config;
}

export function testConfig(overrides: Partial<Config> = {}): Config {
  return { ...schema.parse({ DATA_DIR: ':memory:' }), logger: false, ...overrides };
}
