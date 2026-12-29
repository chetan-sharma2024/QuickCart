import fs from 'node:fs';
import path from 'node:path';

const TARGETS = [
  'coverage',
  'packages/contracts/dist',
  'packages/persistence/dist',
  'packages/integrations/dist',
  'packages/domain/dist',
  'apps/realtime/dist',
  'apps/web/.next',
  'apps/web/out',
];

const rootDir = path.resolve(import.meta.dirname, '..');

for (const relativeTarget of TARGETS) {
  const fullPath = path.join(rootDir, relativeTarget);
  if (fs.existsSync(fullPath)) {
    fs.rmSync(fullPath, { recursive: true, force: true });
    process.stdout.write(`Removed ${relativeTarget}\n`);
  }
}

process.stdout.write('Clean complete.\n');
