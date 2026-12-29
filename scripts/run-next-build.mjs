import { spawnSync } from 'node:child_process';
import path from 'node:path';

const env = {
  ...process.env,
  NODE_ENV: 'production',
};

const nextBin = path.resolve(import.meta.dirname, '../node_modules/next/dist/bin/next');

const result = spawnSync(process.execPath, [nextBin, 'build'], {
  cwd: process.cwd(),
  env,
  stdio: 'inherit',
});

process.exit(result.status ?? 1);
