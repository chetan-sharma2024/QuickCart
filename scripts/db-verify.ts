import fs from 'node:fs';
import path from 'node:path';
import { Types } from 'mongoose';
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
} from '@quickcart/persistence';

function loadEnvFileInto(filePath: string, target: Record<string, string | undefined>): void {
  if (!fs.existsSync(filePath)) {
    return;
  }
  const content = fs.readFileSync(filePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    if (!key || target[key] !== undefined) continue;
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

function verifyStaticModelsAndManifests(rootDir: string): {
  collectionCount: number;
  manifestIndexCount: number;
  modelsChecked: number;
} {
  const errors: string[] = [];
  const modelsDir = path.join(rootDir, 'packages', 'persistence', 'src', 'models');
  const modelFiles = fs
    .readdirSync(modelsDir)
    .filter((f) => f.endsWith('Model.ts'))
    .sort();

  if (modelFiles.length !== 23) {
    errors.push(`Expected 23 Mongoose model files, found ${modelFiles.length}`);
  }
  const collectionCount: number = IMPLEMENTED_COLLECTION_NAMES.length;
  if (collectionCount !== 23) {
    errors.push(`Expected 23 DSS collections, found ${collectionCount}`);
  }

  const forbiddenAutoIndexPattern = new RegExp(`autoIndex\\s*:\\s*${'true'}`, 'i');
  for (const file of modelFiles) {
    const text = fs.readFileSync(path.join(modelsDir, file), 'utf8');
    if (!text.includes('ROOT_SCHEMA_OPTIONS')) {
      errors.push(`${file} does not spread ROOT_SCHEMA_OPTIONS (autoIndex: false, strict: throw)`);
    }
    if (forbiddenAutoIndexPattern.test(text)) {
      errors.push(`${file} sets autoIndex enabled (forbidden by DSS §03)`);
    }
  }

  const opts = { enableApprovedRetentionTtl: false };
  const manifests = [
    ...getStage02IndexManifest(opts),
    ...getStage03IndexManifest(opts),
    ...getStage05IndexManifest(opts),
    ...getStage07IndexManifest(opts),
    ...getStage08IndexManifest(opts),
    ...getStage09IndexManifest(opts),
    ...getStage11IndexManifest(opts),
    ...getStage12IndexManifest(opts),
    ...getStage13IndexManifest(opts),
    ...getStage15IndexManifest(opts),
    ...getStage16IndexManifest(opts),
  ];

  const seenNamesByCollection = new Map<string, Set<string>>();
  for (const idx of manifests) {
    const colSet = seenNamesByCollection.get(idx.collection) ?? new Set<string>();
    if (colSet.has(idx.name)) {
      errors.push(`Duplicate index definition "${idx.name}" on collection "${idx.collection}"`);
    }
    colSet.add(idx.name);
    seenNamesByCollection.set(idx.collection, colSet);
  }

  if (errors.length > 0) {
    throw new Error(`Static DB schema verification failed:\n- ${errors.join('\n- ')}`);
  }

  return {
    collectionCount: IMPLEMENTED_COLLECTION_NAMES.length,
    manifestIndexCount: manifests.length,
    modelsChecked: modelFiles.length,
  };
}

function hasExplainIndexScan(explainResult: Record<string, unknown>): boolean {
  const text = JSON.stringify(explainResult);
  return (
    (text.includes('"IXSCAN"') || text.includes('"TEXT"') || text.includes('"COUNT_SCAN"')) &&
    !text.includes('"stage":"COLLSCAN"')
  );
}

async function main(): Promise<void> {
  const rootDir = path.resolve(import.meta.dirname, '..');
  const mergedEnv: Record<string, string | undefined> = { ...process.env };
  loadEnvFileInto(path.join(rootDir, '.env.local'), mergedEnv);
  loadEnvFileInto(path.join(rootDir, '.env'), mergedEnv);

  const requireLive = process.argv.includes('--live');
  const staticSummary = verifyStaticModelsAndManifests(rootDir);

  const rawUri = mergedEnv['MONGODB_URI']?.trim();
  if (!rawUri) {
    if (requireLive) {
      throw new Error('MONGODB_URI is required when --live is passed to db:verify.');
    }
    process.stdout.write(
      `${JSON.stringify({
        ok: true,
        staticSummary,
        liveVerification: 'blocked_no_mongodb_uri',
      })}\n`,
    );
    return;
  }

  const env = parseWebEnv(mergedEnv, { requireDatabaseUri: true });
  const mongodbUri = env.MONGODB_URI!;
  const enableApprovedRetentionTtl =
    mergedEnv['QUICKCART_ENABLE_APPROVED_RETENTION_TTL'] === 'true';

  try {
    const mongooseInstance = await connectToDatabase(mongodbUri, 5000);
    const topology = await assertReplicaSetTopology(mongooseInstance.connection);
    const db = mongooseInstance.connection.db!;
    const existingCols = new Set(
      (await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name),
    );

    const missingCollections = IMPLEMENTED_COLLECTION_NAMES.filter((c) => !existingCols.has(c));
    if (missingCollections.length > 0) {
      throw new Error(`Missing collections in live MongoDB: ${missingCollections.join(', ')}`);
    }

    const opts = { enableApprovedRetentionTtl };
    const manifests = [
      ...getStage02IndexManifest(opts),
      ...getStage03IndexManifest(opts),
      ...getStage05IndexManifest(opts),
      ...getStage07IndexManifest(opts),
      ...getStage08IndexManifest(opts),
      ...getStage09IndexManifest(opts),
      ...getStage11IndexManifest(opts),
      ...getStage12IndexManifest(opts),
      ...getStage13IndexManifest(opts),
      ...getStage15IndexManifest(opts),
      ...getStage16IndexManifest(opts),
    ];

    const missingOrMismatchedIndexes: string[] = [];
    for (const spec of manifests) {
      const liveIndexes = await db.collection(spec.collection).indexes();
      const matched = liveIndexes.some((idx) => isMatchingIndexDefinition(idx, spec));
      if (!matched) {
        missingOrMismatchedIndexes.push(`${spec.collection}.${spec.name}`);
      }
    }

    if (missingOrMismatchedIndexes.length > 0) {
      throw new Error(
        `Missing or mismatched live indexes: ${missingOrMismatchedIndexes.join(', ')}`,
      );
    }

    const probeObjectId = new Types.ObjectId('000000000000000000000001');

    // Representative query explain("executionStats") checks on hot query paths
    const explainChecks = [
      {
        name: 'users_by_normalizedEmail',
        run: () =>
          db
            .collection('users')
            .find({ normalizedEmail: 'customer1@example.com' })
            .explain('executionStats'),
      },
      {
        name: 'groceryitems_by_category_active',
        run: () =>
          db
            .collection('groceryitems')
            .find({ categoryId: probeObjectId, isActive: true })
            .explain('executionStats'),
      },
      {
        name: 'orders_by_customer_createdAt',
        run: () =>
          db
            .collection('orders')
            .find({ customerId: probeObjectId })
            .sort({ createdAt: -1 })
            .explain('executionStats'),
      },
      {
        name: 'chatmessages_by_assignment',
        run: () =>
          db
            .collection('chatmessages')
            .find({ assignmentId: probeObjectId })
            .sort({ createdAt: 1, _id: 1 })
            .explain('executionStats'),
      },
      {
        name: 'auditlogs_by_entityType_occurredAt',
        run: () =>
          db
            .collection('auditlogs')
            .find({ entityType: 'Order' })
            .sort({ occurredAt: -1 })
            .explain('executionStats'),
      },
    ];

    const explainResults: Array<{ name: string; indexBacked: boolean }> = [];
    for (const check of explainChecks) {
      const stats = (await check.run()) as unknown as Record<string, unknown>;
      const indexBacked = hasExplainIndexScan(stats);
      explainResults.push({ name: check.name, indexBacked });
      if (!indexBacked) {
        throw new Error(`Query explain check "${check.name}" fell back to COLLSCAN`);
      }
    }

    process.stdout.write(
      `${JSON.stringify({
        ok: true,
        staticSummary,
        liveVerification: 'passed',
        topology,
        verifiedCollections: IMPLEMENTED_COLLECTION_NAMES.length,
        verifiedIndexes: manifests.length,
        explainChecks: explainResults,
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
      : 'Database verification failed.';
  process.stderr.write(`${message}\n`);
  process.exit(1);
});
