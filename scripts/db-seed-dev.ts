import fs from 'node:fs';
import path from 'node:path';
import { parseWebEnv } from '@quickcart/contracts';
import {
  assertReplicaSetTopology,
  assertSafeDevelopmentSeedEnvironment,
  connectToDatabase,
  disconnectFromDatabase,
  seedDevelopmentStoreSettings,
} from '@quickcart/persistence';

function loadEnvFileInto(filePath: string, target: Record<string, string | undefined>): void {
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

async function main(): Promise<void> {
  const rootDir = path.resolve(import.meta.dirname, '..');
  const mergedEnv: Record<string, string | undefined> = { ...process.env };
  loadEnvFileInto(path.join(rootDir, '.env.local'), mergedEnv);
  loadEnvFileInto(path.join(rootDir, '.env'), mergedEnv);

  // Reject production environments before connecting to MongoDB.
  assertSafeDevelopmentSeedEnvironment(mergedEnv);

  const env = parseWebEnv(mergedEnv, { requireDatabaseUri: true });
  const mongodbUri = env.MONGODB_URI;
  if (!mongodbUri) {
    throw new Error('MONGODB_URI is required to run development seeding.');
  }

  try {
    const mongooseInstance = await connectToDatabase(mongodbUri, 5000);
    await assertReplicaSetTopology(mongooseInstance.connection);

    const result = await seedDevelopmentStoreSettings(mergedEnv, {
      connection: mongooseInstance.connection,
    });

    process.stdout.write(
      `${JSON.stringify({
        ok: true,
        inserted: result.inserted,
        preservedExisting: result.preservedExisting,
        storeKey: result.storeKey,
        isOrderingEnabled: result.settings.isOrderingEnabled,
        enabledPaymentMethods: result.settings.enabledPaymentMethods,
        version: result.settings.version,
        adminGuardVersion: result.settings.adminGuardVersion,
        unapprovedDefaultsNotice: result.unapprovedDefaultsNotice,
      })}\n`,
    );
  } finally {
    await disconnectFromDatabase().catch(() => undefined);
  }
}

main().catch((error: unknown) => {
  const message =
    error instanceof Error
      ? error.message.replace(/mongodb(?:\+srv)?:\/\/\S+/gi, '[REDACTED_URI]')
      : 'Development database seed failed.';
  process.stderr.write(`${message}\n`);
  process.exit(1);
});
