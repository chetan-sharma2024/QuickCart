import fs from 'node:fs';
import path from 'node:path';
import { IMPLEMENTED_COLLECTION_NAMES, parseWebEnv } from '@quickcart/contracts';
import {
  assertReplicaSetTopology,
  connectToDatabase,
  disconnectFromDatabase,
  getStage02IndexManifest,
  getStage03IndexManifest,
  getStage05IndexManifest,
  getStage07IndexManifest,
  getStage08IndexManifest,
  getStage09IndexManifest,
  getStage11IndexManifest,
  getStage12IndexManifest,
  getStage13IndexManifest,
  getStage15IndexManifest,
  getStage16IndexManifest,
  isMatchingIndexDefinition,
  runAllMigrations,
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

function collectFullMigrationPlan(enableApprovedRetentionTtl: boolean) {
  const options = { enableApprovedRetentionTtl };
  const manifests = [
    ...getStage02IndexManifest(options),
    ...getStage03IndexManifest(options),
    ...getStage05IndexManifest(options),
    ...getStage07IndexManifest(options),
    ...getStage08IndexManifest(options),
    ...getStage09IndexManifest(options),
    ...getStage11IndexManifest(options),
    ...getStage12IndexManifest(options),
    ...getStage13IndexManifest(options),
    ...getStage15IndexManifest(options),
    ...getStage16IndexManifest(options),
  ];
  return {
    collections: [...IMPLEMENTED_COLLECTION_NAMES],
    manifests,
  };
}

function parseMode(argv: string[]): { mode: 'plan' | 'apply'; liveDiff: boolean } {
  let mode: 'plan' | 'apply' = 'apply';
  let liveDiff = false;
  for (const arg of argv) {
    if (arg === '--plan') {
      mode = 'plan';
    } else if (arg === '--apply') {
      mode = 'apply';
    } else if (arg === '--live') {
      liveDiff = true;
    }
  }
  return { mode, liveDiff };
}

async function main(): Promise<void> {
  const rootDir = path.resolve(import.meta.dirname, '..');
  const mergedEnv: Record<string, string | undefined> = { ...process.env };
  loadEnvFileInto(path.join(rootDir, '.env.local'), mergedEnv);
  loadEnvFileInto(path.join(rootDir, '.env'), mergedEnv);

  const { mode, liveDiff } = parseMode(process.argv.slice(2));
  const enableApprovedRetentionTtl =
    mergedEnv['QUICKCART_ENABLE_APPROVED_RETENTION_TTL'] === 'true';

  if (mode === 'plan') {
    const plan = collectFullMigrationPlan(enableApprovedRetentionTtl);
    const hasUri = Boolean(mergedEnv['MONGODB_URI'] && mergedEnv['MONGODB_URI'].trim().length > 0);
    if (!hasUri || !liveDiff) {
      process.stdout.write(
        `${JSON.stringify({
          ok: true,
          mode: 'plan',
          destructiveOperations: 0,
          enableApprovedRetentionTtl,
          collectionCount: plan.collections.length,
          collections: plan.collections,
          plannedIndexCount: plan.manifests.length,
          plannedIndexes: plan.manifests.map((idx) => ({
            collection: idx.collection,
            name: idx.name,
            unique: Boolean(idx.unique),
            partial: Boolean(idx.partialFilterExpression),
            ttlSeconds: 'expireAfterSeconds' in idx ? (idx.expireAfterSeconds ?? null) : null,
          })),
          liveDiffStatus: hasUri ? 'skipped_use_--live_to_inspect' : 'blocked_no_mongodb_uri',
        })}\n`,
      );
      return;
    }

    const env = parseWebEnv(mergedEnv, { requireDatabaseUri: true });
    const mongodbUri = env.MONGODB_URI!;
    try {
      const mongooseInstance = await connectToDatabase(mongodbUri, 5000);
      const topology = await assertReplicaSetTopology(mongooseInstance.connection);
      const db = mongooseInstance.connection.db!;
      const existingCols = new Set(
        (await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name),
      );
      const indexPlan = [];
      for (const spec of plan.manifests) {
        if (!existingCols.has(spec.collection)) {
          indexPlan.push({
            collection: spec.collection,
            name: spec.name,
            action: 'would_create_collection_and_index',
          });
          continue;
        }
        const existingIndexes = await db.collection(spec.collection).indexes();
        const matched = existingIndexes.some((idx) => isMatchingIndexDefinition(idx, spec));
        indexPlan.push({
          collection: spec.collection,
          name: spec.name,
          action: matched ? 'already_applied' : 'would_create',
        });
      }
      process.stdout.write(
        `${JSON.stringify({
          ok: true,
          mode: 'plan',
          topology,
          destructiveOperations: 0,
          enableApprovedRetentionTtl,
          collectionCount: plan.collections.length,
          plannedIndexCount: plan.manifests.length,
          liveDiffStatus: 'inspected',
          actions: indexPlan,
        })}\n`,
      );
      return;
    } finally {
      await disconnectFromDatabase().catch(() => undefined);
    }
  }

  const env = parseWebEnv(mergedEnv, { requireDatabaseUri: true });
  const mongodbUri = env.MONGODB_URI;
  if (!mongodbUri) {
    throw new Error('MONGODB_URI is required to run database migrations.');
  }

  try {
    const mongooseInstance = await connectToDatabase(mongodbUri, 5000);
    const topology = await assertReplicaSetTopology(mongooseInstance.connection);
    const report = await runAllMigrations({
      connection: mongooseInstance.connection,
      enableApprovedRetentionTtl,
    });

    process.stdout.write(
      `${JSON.stringify({
        ok: true,
        mode: 'apply',
        topology,
        enableApprovedRetentionTtl,
        collectionsEnsured: report.collectionsEnsured,
        createdCollections: report.createdCollections,
        indexes: report.indexes,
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
      : 'Database migration failed.';
  process.stderr.write(`${message}\n`);
  process.exit(1);
});
