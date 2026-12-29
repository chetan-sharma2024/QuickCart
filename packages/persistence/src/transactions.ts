import type { ClientSession, Connection, mongo } from 'mongoose';
import { assertReplicaSetTopology, getConnectedMongooseConnection } from './connection.js';

export type PersistenceSession = ClientSession;

export interface WithTransactionOptions {
  connection?: Connection;
  transactionOptions?: mongo.TransactionOptions;
  skipTopologyCheck?: boolean;
}

const DEFAULT_TRANSACTION_OPTIONS: mongo.TransactionOptions = {
  readConcern: { level: 'snapshot' },
  writeConcern: { w: 'majority' },
  readPreference: 'primary',
};

export function isMongoDuplicateKeyError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  const code = (error as { code?: unknown }).code;
  return code === 11000;
}

export function isTransientTransactionError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  const maybeHasLabel = (error as { hasErrorLabel?: (label: string) => boolean }).hasErrorLabel;
  if (typeof maybeHasLabel === 'function') {
    return (
      maybeHasLabel.call(error, 'TransientTransactionError') ||
      maybeHasLabel.call(error, 'UnknownTransactionCommitResult')
    );
  }
  const errorLabels = (error as { errorLabels?: unknown }).errorLabels;
  if (Array.isArray(errorLabels)) {
    return (
      errorLabels.includes('TransientTransactionError') ||
      errorLabels.includes('UnknownTransactionCommitResult')
    );
  }
  return false;
}

/**
 * Executes a multi-document unit of work inside a replica-set MongoDB transaction.
 *
 * - Verifies replica-set / sharded topology before starting a transaction.
 * - Delegates transient transaction and unknown commit retry handling strictly
 *   to the MongoDB driver's `session.withTransaction(...)` implementation.
 * - Callers MUST NOT place external HTTP/Stripe/Email/SMS/Socket side effects
 *   inside `fn` and MUST pass `session` into every Mongoose/Mongo operation.
 */
export async function withTransaction<T>(
  fn: (session: PersistenceSession) => Promise<T>,
  options: WithTransactionOptions = {},
): Promise<T> {
  const connection = options.connection ?? getConnectedMongooseConnection();
  if (!options.skipTopologyCheck) {
    await assertReplicaSetTopology(connection);
  }

  const session = await connection.startSession();
  const mergedTxOptions: mongo.TransactionOptions = {
    ...DEFAULT_TRANSACTION_OPTIONS,
    ...options.transactionOptions,
  };

  let outcome!: T;
  let completed = false;

  try {
    await session.withTransaction(async () => {
      completed = false;
      outcome = await fn(session);
      completed = true;
    }, mergedTxOptions);

    if (!completed) {
      throw new Error('Transaction callback did not complete.');
    }
    return outcome;
  } finally {
    await session.endSession();
  }
}
