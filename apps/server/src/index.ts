import fs from 'node:fs';
import { buildApp } from './app';
import { loadConfig } from './config';

// Local development keeps keys in apps/server/.env; production passes real env vars.
if (fs.existsSync('.env')) process.loadEnvFile('.env');

const config = loadConfig();
const { app } = await buildApp(config);

await app.listen({ port: config.PORT, host: config.HOST });

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    app.log.info({ signal }, 'shutting down');
    app.close().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  });
}
