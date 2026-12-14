import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm'],
  platform: 'node',
  target: 'node22',
  // The shared protocol package ships as TypeScript source, so bundle it in.
  noExternal: ['@walkie/protocol'],
  clean: true,
  sourcemap: true,
});
