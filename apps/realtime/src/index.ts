import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { createRealtimeServer } from './server.js';

function loadLocalEnvFiles(): void {
  const candidates = [
    path.resolve(process.cwd(), '.env.local'),
    path.resolve(process.cwd(), '.env'),
    path.resolve(process.cwd(), '../../.env.local'),
    path.resolve(process.cwd(), '../../.env'),
  ];

  for (const filePath of candidates) {
    if (fs.existsSync(filePath)) {
      dotenv.config({ path: filePath, override: false, quiet: true });
    }
  }
}

async function main(): Promise<void> {
  loadLocalEnvFiles();

  const server = createRealtimeServer();
  await server.start();

  const handleSignal = (signal: NodeJS.Signals): void => {
    void server
      .shutdown(signal)
      .then(() => {
        process.exit(0);
      })
      .catch(() => {
        process.exit(1);
      });
  };

  process.once('SIGINT', handleSignal);
  process.once('SIGTERM', handleSignal);
}

main().catch((error: unknown) => {
  const message =
    error instanceof Error
      ? error.message
      : 'Realtime service failed to start due to invalid configuration.';
  process.stderr.write(`${message}\n`);
  process.exit(1);
});
