import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const rootDir = path.resolve(import.meta.dirname, '..');
const tscBin = path.join(rootDir, 'node_modules/typescript/bin/tsc');

const PACKAGES = [
  { name: 'contracts', dir: 'packages/contracts', deps: [] },
  { name: 'persistence', dir: 'packages/persistence', deps: ['contracts'] },
  { name: 'integrations', dir: 'packages/integrations', deps: ['contracts'] },
  {
    name: 'domain',
    dir: 'packages/domain',
    deps: ['contracts', 'persistence', 'integrations'],
  },
];

function getMaxMtimeMs(targetPath) {
  if (!fs.existsSync(targetPath)) {
    return 0;
  }
  const stat = fs.statSync(targetPath);
  if (stat.isFile()) {
    return stat.mtimeMs;
  }
  if (!stat.isDirectory()) {
    return 0;
  }
  let maxMs = stat.mtimeMs;
  for (const entry of fs.readdirSync(targetPath, { withFileTypes: true })) {
    const childMs = getMaxMtimeMs(path.join(targetPath, entry.name));
    if (childMs > maxMs) {
      maxMs = childMs;
    }
  }
  return maxMs;
}

const rebuilt = new Set();

for (const pkg of PACKAGES) {
  const pkgRoot = path.join(rootDir, pkg.dir);
  const distEntry = path.join(pkgRoot, 'dist/index.js');
  const distMtime = fs.existsSync(distEntry) ? fs.statSync(distEntry).mtimeMs : 0;

  let needsBuild = distMtime === 0 || pkg.deps.some((dep) => rebuilt.has(dep));

  if (!needsBuild) {
    const newestInput = Math.max(
      getMaxMtimeMs(path.join(pkgRoot, 'src')),
      getMaxMtimeMs(path.join(pkgRoot, 'tsconfig.json')),
      getMaxMtimeMs(path.join(pkgRoot, 'package.json')),
      ...pkg.deps.map((dep) => getMaxMtimeMs(path.join(rootDir, `packages/${dep}/dist/index.js`))),
    );
    if (newestInput > distMtime) {
      needsBuild = true;
    }
  }

  if (needsBuild) {
    process.stdout.write(`Building @quickcart/${pkg.name}...\n`);
    const result = spawnSync(process.execPath, [tscBin, '-p', 'tsconfig.json'], {
      cwd: pkgRoot,
      env: process.env,
      stdio: 'inherit',
    });
    if ((result.status ?? 1) !== 0) {
      process.exit(result.status ?? 1);
    }
    rebuilt.add(pkg.name);
  }
}
