import type { Connection, mongo } from 'mongoose';
import {
  STAGE_02_COLLECTION_NAMES,
  STAGE_03_COLLECTION_NAMES,
  STAGE_05_COLLECTION_NAMES,
  STAGE_07_COLLECTION_NAMES,
  STAGE_08_COLLECTION_NAMES,
  STAGE_11_COLLECTION_NAMES,
  STAGE_13_COLLECTION_NAMES,
  canonicalJsonStringify,
  type ImplementedCollectionName,
  type Stage02CollectionName,
  type Stage03CollectionName,
  type Stage05CollectionName,
  type Stage07CollectionName,
  type Stage08CollectionName,
  type Stage11CollectionName,
  type Stage12CollectionName,
  type Stage13CollectionName,
} from '@quickcart/contracts';
import { getConnectedMongooseConnection } from '../connection.js';
import {
  getStage02IndexManifest,
  type MigrationManifestOptions,
  type Stage02IndexDefinition,
} from './manifest.js';
import { getStage03IndexManifest, type Stage03IndexDefinition } from './stage03-manifest.js';
import { getStage05IndexManifest, type Stage05IndexDefinition } from './stage05-manifest.js';
import { getStage07IndexManifest, type Stage07IndexDefinition } from './stage07-manifest.js';
import {
  getStage08IndexManifest,
  type Stage08IndexDefinition,
  type Stage08ManagedCollectionName,
} from './stage08-manifest.js';
import {
  getStage09IndexManifest,
  type Stage09IndexDefinition,
  type Stage09ManagedCollectionName,
} from './stage09-manifest.js';
import { getStage11IndexManifest, type Stage11IndexDefinition } from './stage11-manifest.js';
import {
  getStage12IndexManifest,
  type Stage12IndexDefinition,
  type Stage12ManagedCollectionName,
} from './stage12-manifest.js';
import { getStage13IndexManifest, type Stage13IndexDefinition } from './stage13-manifest.js';
import {
  getStage15IndexManifest,
  type Stage15IndexDefinition,
  type Stage15ManagedCollectionName,
} from './stage15-manifest.js';
import {
  getStage16IndexManifest,
  type Stage16IndexDefinition,
  type Stage16ManagedCollectionName,
} from './stage16-manifest.js';

export type MigrationConflictReason = 'INDEX_CONFLICT' | 'DUPLICATE_KEY_DATA';

export class MigrationConflictError extends Error {
  public readonly code: MigrationConflictReason;
  public readonly collection: string;
  public readonly indexName: string;

  public constructor(
    code: MigrationConflictReason,
    collection: string,
    indexName: string,
    message: string,
  ) {
    super(message);
    this.name = 'MigrationConflictError';
    this.code = code;
    this.collection = collection;
    this.indexName = indexName;
  }
}

export type IndexMigrationAction = 'created' | 'already_applied';

export interface IndexMigrationRecord<TCollection extends string = Stage02CollectionName> {
  collection: TCollection;
  name: string;
  action: IndexMigrationAction;
}

export interface MigrationRunReport<TCollection extends string = Stage02CollectionName> {
  collectionsEnsured: TCollection[];
  createdCollections: TCollection[];
  indexes: Array<IndexMigrationRecord<TCollection>>;
}

interface GenericIndexDefinition<TCollection extends string> {
  collection: TCollection;
  name: string;
  key: Record<string, mongo.IndexDirection>;
  unique?: boolean;
  partialFilterExpression?: Record<string, unknown>;
  expireAfterSeconds?: number;
  optionalRetentionTtl?: boolean;
}

interface MongoIndexDescriptionLike {
  name?: string;
  key: Record<string, mongo.IndexDirection>;
  weights?: Record<string, number>;
  unique?: boolean;
  partialFilterExpression?: Record<string, unknown>;
  expireAfterSeconds?: number;
}

function serializeOrderedKey(key: Record<string, mongo.IndexDirection>): string {
  return JSON.stringify(Object.entries(key));
}

function isMatchingTextIndex(
  existing: MongoIndexDescriptionLike,
  expectedKey: Record<string, mongo.IndexDirection>,
): boolean {
  const expectedTextFields = Object.entries(expectedKey)
    .filter(([, dir]) => dir === 'text')
    .map(([field]) => field)
    .sort();
  if (expectedTextFields.length === 0) {
    return false;
  }
  if (existing.key._fts !== 'text') {
    return false;
  }
  const existingWeightFields = Object.keys(existing.weights ?? {}).sort();
  return (
    expectedTextFields.length === existingWeightFields.length &&
    expectedTextFields.every((field, index) => existingWeightFields[index] === field)
  );
}

export function isMatchingIndexDefinition(
  existing: MongoIndexDescriptionLike,
  expected:
    | Stage02IndexDefinition
    | Stage03IndexDefinition
    | Stage05IndexDefinition
    | Stage07IndexDefinition
    | Stage08IndexDefinition
    | Stage09IndexDefinition
    | Stage11IndexDefinition
    | Stage12IndexDefinition
    | Stage13IndexDefinition
    | Stage15IndexDefinition
    | Stage16IndexDefinition,
): boolean {
  const hasTextField = Object.values(expected.key).includes('text');
  if (hasTextField) {
    if (!isMatchingTextIndex(existing, expected.key)) {
      return false;
    }
  } else if (serializeOrderedKey(existing.key) !== serializeOrderedKey(expected.key)) {
    return false;
  }
  if (Boolean(existing.unique) !== Boolean(expected.unique)) {
    return false;
  }
  const existingPartial = existing.partialFilterExpression
    ? canonicalJsonStringify(existing.partialFilterExpression)
    : null;
  const expectedPartial = expected.partialFilterExpression
    ? canonicalJsonStringify(expected.partialFilterExpression)
    : null;
  if (existingPartial !== expectedPartial) {
    return false;
  }
  if (
    (existing.expireAfterSeconds ?? null) !==
    (('expireAfterSeconds' in expected ? expected.expireAfterSeconds : undefined) ?? null)
  ) {
    return false;
  }
  return true;
}

async function ensureCollectionExists(db: mongo.Db, collectionName: string): Promise<boolean> {
  const existing = await db.listCollections({ name: collectionName }, { nameOnly: true }).toArray();
  if (existing.length > 0) {
    return false;
  }
  await db.createCollection(collectionName);
  return true;
}

async function assertNoDuplicateKeysBeforeUniqueIndex<TCollection extends string>(
  collection: mongo.Collection,
  spec: GenericIndexDefinition<TCollection>,
): Promise<void> {
  const groupKey: Record<string, string> = {};
  for (const field of Object.keys(spec.key)) {
    groupKey[field] = `$${field}`;
  }

  const pipeline: Array<Record<string, unknown>> = [];
  if (spec.partialFilterExpression) {
    pipeline.push({ $match: spec.partialFilterExpression });
  }
  pipeline.push(
    { $group: { _id: groupKey, count: { $sum: 1 } } },
    { $match: { count: { $gt: 1 } } },
    { $limit: 1 },
  );

  const duplicates = await collection
    .aggregate<{ _id: unknown; count: number }>(pipeline)
    .toArray();
  const firstDuplicate = duplicates[0];
  if (firstDuplicate) {
    throw new MigrationConflictError(
      'DUPLICATE_KEY_DATA',
      spec.collection,
      spec.name,
      `Cannot create unique index "${spec.name}" on collection "${spec.collection}": detected ${firstDuplicate.count} pre-existing duplicate documents matching key (${Object.keys(spec.key).join(', ')}). Clean up conflicting documents before re-running migrations.`,
    );
  }
}

async function executeManifestMigrations<TCollection extends string>(
  collectionNames: readonly TCollection[],
  manifest: ReadonlyArray<GenericIndexDefinition<TCollection>>,
  connection?: Connection,
): Promise<MigrationRunReport<TCollection>> {
  const conn = connection ?? getConnectedMongooseConnection();
  const db = conn.db;
  if (!db) {
    throw new Error('Cannot run migrations without an active MongoDB database handle.');
  }

  const collectionsEnsured: TCollection[] = [];
  const createdCollections: TCollection[] = [];
  const indexes: Array<IndexMigrationRecord<TCollection>> = [];

  for (const collectionName of collectionNames) {
    const wasCreated = await ensureCollectionExists(db, collectionName);
    collectionsEnsured.push(collectionName);
    if (wasCreated) {
      createdCollections.push(collectionName);
    }
  }

  const existingByCollection = new Map<TCollection, MongoIndexDescriptionLike[]>();

  for (const spec of manifest) {
    const collection = db.collection(spec.collection);
    let existingIndexes = existingByCollection.get(spec.collection);
    if (!existingIndexes) {
      existingIndexes = await collection.indexes();
      existingByCollection.set(spec.collection, existingIndexes);
    }

    const sameNameIndex = existingIndexes.find((idx) => idx.name === spec.name);
    if (sameNameIndex) {
      if (!isMatchingIndexDefinition(sameNameIndex, spec as Stage02IndexDefinition)) {
        throw new MigrationConflictError(
          'INDEX_CONFLICT',
          spec.collection,
          spec.name,
          `Index conflict on "${spec.collection}.${spec.name}": existing definition does not match DSS specification (expected keys=${serializeOrderedKey(spec.key)}, unique=${Boolean(spec.unique)}). Resolve the conflicting index manually without deleting data.`,
        );
      }
      indexes.push({
        collection: spec.collection,
        name: spec.name,
        action: 'already_applied',
      });
      continue;
    }

    const expectedKeySerialized = serializeOrderedKey(spec.key);
    const sameKeyIndex = existingIndexes.find(
      (idx) => serializeOrderedKey(idx.key) === expectedKeySerialized,
    );
    if (sameKeyIndex) {
      if (!isMatchingIndexDefinition(sameKeyIndex, spec as Stage02IndexDefinition)) {
        throw new MigrationConflictError(
          'INDEX_CONFLICT',
          spec.collection,
          spec.name,
          `Index key conflict on "${spec.collection}" for keys ${expectedKeySerialized}: existing index "${sameKeyIndex.name ?? 'unnamed'}" has incompatible options. Resolve manually before re-running migrations.`,
        );
      }
      indexes.push({
        collection: spec.collection,
        name: spec.name,
        action: 'already_applied',
      });
      continue;
    }

    if (spec.unique) {
      await assertNoDuplicateKeysBeforeUniqueIndex(collection, spec);
    }

    const createOptions: mongo.CreateIndexesOptions = {
      name: spec.name,
      ...(spec.unique ? { unique: true } : {}),
      ...(spec.partialFilterExpression
        ? { partialFilterExpression: spec.partialFilterExpression }
        : {}),
      ...(spec.expireAfterSeconds !== undefined
        ? { expireAfterSeconds: spec.expireAfterSeconds }
        : {}),
    };

    await collection.createIndex(spec.key, createOptions);
    existingIndexes.push({
      name: spec.name,
      key: spec.key,
      ...(spec.unique ? { unique: true } : {}),
      ...(spec.partialFilterExpression
        ? { partialFilterExpression: spec.partialFilterExpression }
        : {}),
      ...(spec.expireAfterSeconds !== undefined
        ? { expireAfterSeconds: spec.expireAfterSeconds }
        : {}),
    });

    indexes.push({
      collection: spec.collection,
      name: spec.name,
      action: 'created',
    });
  }

  return {
    collectionsEnsured,
    createdCollections,
    indexes,
  };
}

/**
 * Repeatable, non-destructive Stage 02 schema & index migration runner.
 */
export async function runStage02Migrations(
  options: MigrationManifestOptions & { connection?: Connection } = {},
): Promise<MigrationRunReport<Stage02CollectionName>> {
  return executeManifestMigrations(
    STAGE_02_COLLECTION_NAMES,
    getStage02IndexManifest(options),
    options.connection,
  );
}

/**
 * Repeatable, non-destructive Stage 03 schema & index migration runner.
 */
export async function runStage03Migrations(
  options: MigrationManifestOptions & { connection?: Connection } = {},
): Promise<MigrationRunReport<Stage03CollectionName>> {
  return executeManifestMigrations(
    STAGE_03_COLLECTION_NAMES,
    getStage03IndexManifest(options),
    options.connection,
  );
}

/**
 * Repeatable, non-destructive Stage 05 schema & index migration runner.
 */
export async function runStage05Migrations(
  options: MigrationManifestOptions & { connection?: Connection } = {},
): Promise<MigrationRunReport<Stage05CollectionName>> {
  return executeManifestMigrations(
    STAGE_05_COLLECTION_NAMES,
    getStage05IndexManifest(options),
    options.connection,
  );
}

/**
 * Repeatable, non-destructive Stage 07 schema & index migration runner.
 */
export async function runStage07Migrations(
  options: MigrationManifestOptions & { connection?: Connection } = {},
): Promise<MigrationRunReport<Stage07CollectionName>> {
  return executeManifestMigrations(
    STAGE_07_COLLECTION_NAMES,
    getStage07IndexManifest(options),
    options.connection,
  );
}

/**
 * Repeatable, non-destructive Stage 08 schema & index migration runner.
 */
export async function runStage08Migrations(
  options: MigrationManifestOptions & { connection?: Connection } = {},
): Promise<MigrationRunReport<Stage08ManagedCollectionName>> {
  return executeManifestMigrations<Stage08ManagedCollectionName>(
    [...STAGE_08_COLLECTION_NAMES, 'paymentattempts'],
    getStage08IndexManifest(options),
    options.connection,
  );
}

/**
 * Repeatable, non-destructive Stage 09 schema & index migration runner.
 */
export async function runStage09Migrations(
  options: MigrationManifestOptions & { connection?: Connection } = {},
): Promise<MigrationRunReport<Stage09ManagedCollectionName>> {
  return executeManifestMigrations<Stage09ManagedCollectionName>(
    ['orders'],
    getStage09IndexManifest(options),
    options.connection,
  );
}

/**
 * Repeatable, non-destructive Stage 11 schema & index migration runner.
 */
export async function runStage11Migrations(
  options: MigrationManifestOptions & { connection?: Connection } = {},
): Promise<MigrationRunReport<Stage11CollectionName>> {
  return executeManifestMigrations(
    STAGE_11_COLLECTION_NAMES,
    getStage11IndexManifest(options),
    options.connection,
  );
}

/**
 * Repeatable, non-destructive Stage 12 schema & index migration runner.
 */
export async function runStage12Migrations(
  options: MigrationManifestOptions & { connection?: Connection } = {},
): Promise<MigrationRunReport<Stage12ManagedCollectionName>> {
  return executeManifestMigrations<Stage12ManagedCollectionName>(
    ['deliveryotps', 'deliveryassignments'],
    getStage12IndexManifest(options),
    options.connection,
  );
}

/**
 * Repeatable, non-destructive Stage 13 schema & index migration runner.
 */
export async function runStage13Migrations(
  options: MigrationManifestOptions & { connection?: Connection } = {},
): Promise<MigrationRunReport<Stage13CollectionName>> {
  return executeManifestMigrations(
    STAGE_13_COLLECTION_NAMES,
    getStage13IndexManifest(options),
    options.connection,
  );
}

/**
 * Repeatable, non-destructive Stage 15 reporting and analytics index migration runner.
 */
export async function runStage15Migrations(
  options: MigrationManifestOptions & { connection?: Connection } = {},
): Promise<MigrationRunReport<Stage15ManagedCollectionName>> {
  return executeManifestMigrations<Stage15ManagedCollectionName>(
    ['orders', 'paymentattempts', 'refunds', 'deliveryassignments', 'groceryitems'],
    getStage15IndexManifest(options),
    options.connection,
  );
}

/**
 * Repeatable, non-destructive Stage 16 operational audit & recovery index migration runner.
 */
export async function runStage16Migrations(
  options: MigrationManifestOptions & { connection?: Connection } = {},
): Promise<MigrationRunReport<Stage16ManagedCollectionName>> {
  return executeManifestMigrations<Stage16ManagedCollectionName>(
    ['auditlogs', 'operationjobs', 'eventoutboxes', 'webhookevents'],
    getStage16IndexManifest(options),
    options.connection,
  );
}

/**
 * Runs all implemented baseline migrations sequentially across Stages 02, 03, 05, 07, 08, 09, 11, 12, 13, 15, and 16.
 */
export async function runAllMigrations(
  options: MigrationManifestOptions & { connection?: Connection } = {},
): Promise<MigrationRunReport<ImplementedCollectionName>> {
  const stage02 = await runStage02Migrations(options);
  const stage03 = await runStage03Migrations(options);
  const stage05 = await runStage05Migrations(options);
  const stage07 = await runStage07Migrations(options);
  const stage08 = await runStage08Migrations(options);
  const stage09 = await runStage09Migrations(options);
  const stage11 = await runStage11Migrations(options);
  const stage12 = await runStage12Migrations(options);
  const stage13 = await runStage13Migrations(options);
  const stage15 = await runStage15Migrations(options);
  const stage16 = await runStage16Migrations(options);
  return {
    collectionsEnsured: [
      ...stage02.collectionsEnsured,
      ...stage03.collectionsEnsured,
      ...stage05.collectionsEnsured,
      ...stage07.collectionsEnsured,
      ...stage08.collectionsEnsured.filter(
        (name): name is Stage08CollectionName => name !== 'paymentattempts',
      ),
      ...stage11.collectionsEnsured,
      ...stage12.collectionsEnsured.filter(
        (name): name is Stage12CollectionName => name !== 'deliveryassignments',
      ),
      ...stage13.collectionsEnsured,
    ],
    createdCollections: [
      ...stage02.createdCollections,
      ...stage03.createdCollections,
      ...stage05.createdCollections,
      ...stage07.createdCollections,
      ...stage08.createdCollections.filter(
        (name): name is Stage08CollectionName => name !== 'paymentattempts',
      ),
      ...stage11.createdCollections,
      ...stage12.createdCollections.filter(
        (name): name is Stage12CollectionName => name !== 'deliveryassignments',
      ),
      ...stage13.createdCollections,
    ],
    indexes: [
      ...stage02.indexes,
      ...stage03.indexes,
      ...stage05.indexes,
      ...stage07.indexes,
      ...stage08.indexes,
      ...stage09.indexes,
      ...stage11.indexes,
      ...stage12.indexes,
      ...stage13.indexes,
      ...stage15.indexes,
      ...stage16.indexes,
    ],
  };
}
