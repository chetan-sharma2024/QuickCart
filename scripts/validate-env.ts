import fs from 'node:fs';
import path from 'node:path';
import {
  parseRealtimeEnv,
  parseWebEnv,
  type ValidatedRealtimeEnv,
  type ValidatedWebEnv,
} from '@quickcart/contracts';

function readEnvFileInto(filePath: string, target: Record<string, string | undefined>): void {
  if (!fs.existsSync(filePath)) {
    return;
  }

  const content = fs.readFileSync(filePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) {
      continue;
    }

    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }

    const key = line.slice(0, eqIndex).trim();
    if (!key || target[key] !== undefined) {
      continue;
    }

    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    target[key] = value;
  }
}

type ValidationTarget = 'all' | 'web' | 'realtime';

function resolveTarget(argv: string[]): ValidationTarget {
  const targetArg = argv.find((arg) => arg.startsWith('--target='));
  if (!targetArg) {
    return 'all';
  }
  const value = targetArg.slice('--target='.length).trim();
  if (value === 'web' || value === 'realtime' || value === 'all') {
    return value;
  }
  throw new Error(`Invalid --target value "${value}". Expected web, realtime, or all.`);
}

function main(): void {
  const rootDir = path.resolve(import.meta.dirname, '..');
  const mergedEnv: Record<string, string | undefined> = { ...process.env };

  const customEnvArg = process.argv.find((arg) => arg.startsWith('--env-file='));
  if (customEnvArg) {
    const rawPath = customEnvArg.slice('--env-file='.length).trim();
    const resolvedEnvPath = path.isAbsolute(rawPath) ? rawPath : path.resolve(rootDir, rawPath);
    if (!fs.existsSync(resolvedEnvPath)) {
      throw new Error(`Specified --env-file does not exist: ${rawPath}`);
    }
    readEnvFileInto(resolvedEnvPath, mergedEnv);
  } else {
    readEnvFileInto(path.join(rootDir, '.env.local'), mergedEnv);
    readEnvFileInto(path.join(rootDir, '.env'), mergedEnv);
  }

  const strictDb = process.argv.includes('--strict-db');
  const target = resolveTarget(process.argv);

  let webEnv: ValidatedWebEnv | undefined;
  let realtimeEnv: ValidatedRealtimeEnv | undefined;

  if (target === 'web' || target === 'all') {
    webEnv = parseWebEnv(mergedEnv, strictDb ? { requireDatabaseUri: true } : {});
  }
  if (target === 'realtime' || target === 'all') {
    realtimeEnv = parseRealtimeEnv(mergedEnv, strictDb ? { requireDatabaseUri: true } : {});
  }

  const activeEnv = webEnv ?? realtimeEnv!;

  process.stdout.write(
    `${JSON.stringify({
      ok: true,
      target,
      environment: activeEnv.ENVIRONMENT,
      nodeEnv: activeEnv.NODE_ENV,
      databaseConfigured: Boolean(activeEnv.MONGODB_URI),
      stripeLiveModeApproved: activeEnv.STRIPE_LIVE_MODE_APPROVED,
      ...(realtimeEnv
        ? {
            realtimePort: realtimeEnv.PORT,
            allowedOriginsCount: realtimeEnv.SOCKET_ALLOWED_ORIGINS.length,
          }
        : {}),
    })}\n`,
  );
}

try {
  main();
} catch (error: unknown) {
  const message = error instanceof Error ? error.message : 'Environment validation failed.';
  process.stderr.write(`${message}\n`);
  process.exit(1);
}
