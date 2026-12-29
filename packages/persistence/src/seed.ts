import type { Connection } from 'mongoose';
import {
  STAGE_02_PROPOSED_DEV_SEED_DEFAULTS,
  StoreSettingsInputSchema,
  type DeploymentEnvironment,
} from '@quickcart/contracts';
import { getConnectedMongooseConnection } from './connection.js';
import { StoreSettingsModel, type StoreSettingsAttrs } from './models/StoreSettingsModel.js';
import { isMongoDuplicateKeyError } from './transactions.js';

const PROD_DB_NAME_PATTERN = /(?:_prod|_production|quickcart_prod)$/i;

export class SeedEnvironmentRejectedError extends Error {
  public readonly code = 'SEED_FORBIDDEN_IN_PRODUCTION';

  public constructor(reason: string) {
    super(reason);
    this.name = 'SeedEnvironmentRejectedError';
  }
}

export interface DevelopmentSeedResult {
  inserted: boolean;
  preservedExisting: boolean;
  storeKey: 'default';
  settings: StoreSettingsAttrs;
  unapprovedDefaultsNotice: string;
}

export function assertSafeDevelopmentSeedEnvironment(
  rawEnv: Record<string, string | undefined>,
  databaseName?: string,
): DeploymentEnvironment {
  const environment = (rawEnv['ENVIRONMENT']?.trim() || 'local') as DeploymentEnvironment;
  if (environment === 'production') {
    throw new SeedEnvironmentRejectedError(
      'Development seed script is strictly forbidden when ENVIRONMENT=production.',
    );
  }

  const nodeEnv = rawEnv['NODE_ENV']?.trim();
  const allowSeedFlag = rawEnv['QUICKCART_ALLOW_DEV_SEED']?.trim();
  if (
    nodeEnv === 'production' &&
    environment !== 'local' &&
    environment !== 'test' &&
    allowSeedFlag !== 'true'
  ) {
    throw new SeedEnvironmentRejectedError(
      'Development seed script refused under NODE_ENV=production unless explicitly targeted to local/test.',
    );
  }

  if (databaseName && PROD_DB_NAME_PATTERN.test(databaseName)) {
    throw new SeedEnvironmentRejectedError(
      `Development seed refused against production-named database "${databaseName}".`,
    );
  }

  return environment;
}

/**
 * Idempotently seeds the singleton `storesettings` (`storeKey: "default"`) document
 * for local/test development using insert-only (`$setOnInsert`) semantics.
 *
 * - Never overwrites admin-modified settings, `version`, `adminGuardVersion`, or `location`.
 * - Leaves `isOrderingEnabled: false`, omits `location`, and keeps `enabledPaymentMethods: []`.
 * - Rejects production environments and production database names.
 */
export async function seedDevelopmentStoreSettings(
  rawEnv: Record<string, string | undefined>,
  options: { connection?: Connection } = {},
): Promise<DevelopmentSeedResult> {
  const connection = options.connection ?? getConnectedMongooseConnection();
  const dbName = connection.db?.databaseName;
  assertSafeDevelopmentSeedEnvironment(rawEnv, dbName);

  const validatedDefaults = StoreSettingsInputSchema.parse(STAGE_02_PROPOSED_DEV_SEED_DEFAULTS);

  let inserted = false;
  try {
    const updateResult = await StoreSettingsModel.updateOne(
      { storeKey: 'default' },
      { $setOnInsert: validatedDefaults },
      { upsert: true },
    );
    inserted = updateResult.upsertedCount > 0;
  } catch (error: unknown) {
    if (!isMongoDuplicateKeyError(error)) {
      throw error;
    }
    // Concurrent first-time seeder lost race on unique `storeKey: "default"`; treat as preserved.
    inserted = false;
  }

  const persisted = await StoreSettingsModel.findOne({ storeKey: 'default' }).lean().exec();
  if (!persisted) {
    throw new Error('Failed to load storesettings singleton after development seed.');
  }

  return {
    inserted,
    preservedExisting: !inserted,
    storeKey: 'default',
    settings: persisted,
    unapprovedDefaultsNotice:
      'PRD BR-01..BR-12 numeric defaults are seeded for development only; isOrderingEnabled=false, enabledPaymentMethods=[], and location omitted until owner approval.',
  };
}
