import mongoose, { type ConnectOptions, type Connection, type Mongoose } from 'mongoose';
import { DEFAULT_MONGO_CONNECT_OPTIONS } from './options.js';

export type DatabaseReadinessReason = 'DB_NOT_CONFIGURED' | 'DB_TIMEOUT' | 'DB_UNAVAILABLE';

export interface DatabaseReadinessResult {
  ready: boolean;
  reasonCode?: DatabaseReadinessReason;
}

export type MongoTopologyKind = 'replica_set' | 'sharded' | 'standalone';

export interface MongoConnectInputOptions {
  timeoutMs?: number;
  maxPoolSize?: number;
  minPoolSize?: number;
}

export class UnsupportedTopologyError extends Error {
  public readonly code = 'UNSUPPORTED_TOPOLOGY';
  public readonly detectedTopology: MongoTopologyKind;

  public constructor(detectedTopology: MongoTopologyKind) {
    super(
      `MongoDB multi-document transactions require a replica set or sharded cluster, but detected "${detectedTopology}" topology. Start MongoDB with "--replSet rs0" and initialize it with rs.initiate().`,
    );
    this.name = 'UnsupportedTopologyError';
    this.detectedTopology = detectedTopology;
  }
}

interface MongooseGlobalCache {
  conn: Mongoose | null;
  promise: Promise<Mongoose> | null;
  uri: string | null;
  verifiedTopologyConnection: Connection | null;
}

declare global {
  var __quickcartMongooseCache: MongooseGlobalCache | undefined;
}

function getCache(): MongooseGlobalCache {
  if (!globalThis.__quickcartMongooseCache) {
    globalThis.__quickcartMongooseCache = {
      conn: null,
      promise: null,
      uri: null,
      verifiedTopologyConnection: null,
    };
  }
  return globalThis.__quickcartMongooseCache;
}

function resolveConnectConfig(
  optionsOrTimeout?: number | MongoConnectInputOptions,
): ConnectOptions {
  const timeoutMs =
    typeof optionsOrTimeout === 'number'
      ? optionsOrTimeout
      : (optionsOrTimeout?.timeoutMs ?? DEFAULT_MONGO_CONNECT_OPTIONS.serverSelectionTimeoutMS);
  const maxPoolSize =
    typeof optionsOrTimeout === 'object'
      ? (optionsOrTimeout.maxPoolSize ?? DEFAULT_MONGO_CONNECT_OPTIONS.maxPoolSize)
      : DEFAULT_MONGO_CONNECT_OPTIONS.maxPoolSize;
  const minPoolSize =
    typeof optionsOrTimeout === 'object'
      ? (optionsOrTimeout.minPoolSize ?? DEFAULT_MONGO_CONNECT_OPTIONS.minPoolSize)
      : DEFAULT_MONGO_CONNECT_OPTIONS.minPoolSize;

  return {
    ...DEFAULT_MONGO_CONNECT_OPTIONS,
    autoIndex: false,
    maxPoolSize,
    minPoolSize,
    serverSelectionTimeoutMS: timeoutMs,
    connectTimeoutMS: timeoutMs,
    socketTimeoutMS: Math.max(timeoutMs * 2, 2000),
  };
}

/**
 * Connects to MongoDB using a bounded global cache safe for Next.js,
 * the persistent Realtime worker, migrations, seeders, and tests.
 * Always enforces `autoIndex: false`.
 */
export async function connectToDatabase(
  uri: string,
  optionsOrTimeout: number | MongoConnectInputOptions = 2000,
): Promise<Mongoose> {
  const trimmedUri = uri.trim();
  if (trimmedUri.length === 0) {
    throw new Error('Database URI is required');
  }

  const cache = getCache();

  if (cache.uri !== null && cache.uri !== trimmedUri) {
    await disconnectFromDatabase();
  }

  if (cache.conn && cache.conn.connection.readyState === mongoose.ConnectionStates.connected) {
    return cache.conn;
  }

  if (!cache.promise) {
    cache.uri = trimmedUri;
    const connectPromise = mongoose.connect(trimmedUri, resolveConnectConfig(optionsOrTimeout));
    cache.promise = connectPromise
      .then((instance) => {
        cache.conn = instance;
        return instance;
      })
      .catch((error: unknown) => {
        cache.conn = null;
        cache.promise = null;
        cache.verifiedTopologyConnection = null;
        throw error;
      });
  }

  return cache.promise;
}

export async function disconnectFromDatabase(): Promise<void> {
  const cache = getCache();
  cache.conn = null;
  cache.promise = null;
  cache.uri = null;
  cache.verifiedTopologyConnection = null;

  if (mongoose.connection.readyState !== mongoose.ConnectionStates.disconnected) {
    await mongoose.disconnect();
  }
}

export function getConnectedMongooseConnection(): Connection {
  const cache = getCache();
  const conn = cache.conn?.connection ?? mongoose.connection;
  if (conn.readyState !== mongoose.ConnectionStates.connected || !conn.db) {
    throw new Error('Database connection is not active. Call connectToDatabase() first.');
  }
  return conn;
}

export function classifyMongoTopology(helloResult: Record<string, unknown>): MongoTopologyKind {
  const setName = helloResult['setName'];
  if (typeof setName === 'string' && setName.trim().length > 0) {
    return 'replica_set';
  }
  if (helloResult['msg'] === 'isdbgrid') {
    return 'sharded';
  }
  return 'standalone';
}

/**
 * Verifies that the connected MongoDB deployment supports multi-document ACID
 * transactions (replica set or mongos sharded cluster). Standalone servers pass
 * `{ ping: 1 }` but fail transactions, so this check inspects `{ hello: 1 }`.
 * Throws UnsupportedTopologyError without exposing MONGODB_URI or credentials.
 */
export async function assertReplicaSetTopology(
  connection: Connection = getConnectedMongooseConnection(),
  options: { bypassCache?: boolean } = {},
): Promise<MongoTopologyKind> {
  const cache = getCache();
  if (!options.bypassCache && cache.verifiedTopologyConnection === connection) {
    return 'replica_set';
  }

  const db = connection.db;
  if (connection.readyState !== mongoose.ConnectionStates.connected || !db) {
    throw new Error('Cannot verify MongoDB topology before connection is established.');
  }

  let helloResult: Record<string, unknown>;
  try {
    helloResult = await db.admin().command({ hello: 1 });
  } catch {
    helloResult = await db.admin().command({ isMaster: 1 });
  }

  const topology = classifyMongoTopology(helloResult);
  if (topology === 'standalone') {
    cache.verifiedTopologyConnection = null;
    throw new UnsupportedTopologyError(topology);
  }

  cache.verifiedTopologyConnection = connection;
  return topology;
}

async function runWithTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error('DB_PROBE_TIMEOUT'));
    }, timeoutMs);
  });

  try {
    return await Promise.race([work, timeoutPromise]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

/**
 * Performs a fresh, uncached, bounded read-only readiness check against MongoDB.
 * Never returns URIs, hostnames, credentials, topology details, or stack traces.
 */
export async function probeDatabaseReadiness(
  uri: string | undefined,
  timeoutMs = 2000,
): Promise<DatabaseReadinessResult> {
  const trimmedUri = typeof uri === 'string' ? uri.trim() : '';
  if (trimmedUri.length === 0) {
    return { ready: false, reasonCode: 'DB_NOT_CONFIGURED' };
  }

  const boundedTimeoutMs = Math.max(250, Math.min(timeoutMs, 10000));

  try {
    const client = await runWithTimeout(
      connectToDatabase(trimmedUri, boundedTimeoutMs),
      boundedTimeoutMs,
    );

    const db = client.connection.db;
    if (client.connection.readyState !== mongoose.ConnectionStates.connected || !db) {
      await disconnectFromDatabase().catch(() => undefined);
      return { ready: false, reasonCode: 'DB_UNAVAILABLE' };
    }

    await runWithTimeout(db.admin().command({ ping: 1 }), boundedTimeoutMs);
    return { ready: true };
  } catch (error: unknown) {
    const isTimeout = error instanceof Error && error.message === 'DB_PROBE_TIMEOUT';
    await disconnectFromDatabase().catch(() => undefined);
    return {
      ready: false,
      reasonCode: isTimeout ? 'DB_TIMEOUT' : 'DB_UNAVAILABLE',
    };
  }
}
