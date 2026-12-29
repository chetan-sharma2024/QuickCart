import { spawnSync } from 'node:child_process';
import path from 'node:path';

const rootDir = path.resolve(import.meta.dirname, '..');
const vitestEntrypoint = path.join(rootDir, 'node_modules/vitest/vitest.mjs');

const result = spawnSync(process.execPath, [vitestEntrypoint, 'run', 'tests/integration'], {
  cwd: rootDir,
  env: process.env,
  stdio: 'inherit',
});

process.exit(result.status ?? 1);
