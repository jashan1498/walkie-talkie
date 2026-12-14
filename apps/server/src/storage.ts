import fs from 'node:fs/promises';
import path from 'node:path';

/** Where saved messages are kept: WAV files under DATA_DIR/audio. Tests keep them in memory. */
export interface Storage {
  put(key: string, body: Buffer): Promise<void>;
  get(key: string): Promise<Buffer | null>;
}

export function createStorage(dataDir: string): Storage {
  if (dataDir === ':memory:') {
    const files = new Map<string, Buffer>();
    return {
      put: async (key, body) => void files.set(key, body),
      get: async (key) => files.get(key) ?? null,
    };
  }

  const root = path.resolve(dataDir, 'audio');
  const fileFor = (key: string) => {
    const file = path.resolve(root, key);
    if (!file.startsWith(root + path.sep)) throw new Error('Invalid storage key');
    return file;
  };
  return {
    async put(key, body) {
      const file = fileFor(key);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, body);
    },
    async get(key) {
      try {
        return await fs.readFile(fileFor(key));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      }
    },
  };
}
