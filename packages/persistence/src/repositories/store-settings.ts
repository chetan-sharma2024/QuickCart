import { Types } from 'mongoose';
import type { PersistenceSession } from '../transactions.js';
import {
  StoreSettingsModel,
  type StoreSettingsAttrs,
  type StoreSettingsDocument,
} from '../models/StoreSettingsModel.js';

export async function getStoreSettings(
  session?: PersistenceSession,
): Promise<StoreSettingsDocument | null> {
  return StoreSettingsModel.findOne({ storeKey: 'default' }, null, { session }).exec();
}

export async function getStoreSettingsLean(
  session?: PersistenceSession,
): Promise<(StoreSettingsAttrs & { _id: Types.ObjectId }) | null> {
  return StoreSettingsModel.findOne({ storeKey: 'default' }, null, { session }).lean().exec();
}

/**
 * DSS §9 serialized last-admin guard:
 * Increments `adminGuardVersion` on the `storesettings` singleton inside the caller's
 * active transaction so concurrent staff-role/status mutations serialize cleanly.
 */
export async function bumpAdminGuardVersion(
  session: PersistenceSession,
  updatedBy?: string | Types.ObjectId | null,
): Promise<StoreSettingsDocument> {
  const setUpdate: Record<string, unknown> = {};
  if (updatedBy !== undefined) {
    setUpdate['updatedBy'] =
      updatedBy === null
        ? null
        : typeof updatedBy === 'string'
          ? new Types.ObjectId(updatedBy)
          : updatedBy;
  }

  const updated = await StoreSettingsModel.findOneAndUpdate(
    { storeKey: 'default' },
    {
      $inc: { adminGuardVersion: 1 },
      ...(Object.keys(setUpdate).length > 0 ? { $set: setUpdate } : {}),
    },
    {
      session,
      returnDocument: 'after',
    },
  ).exec();

  if (!updated) {
    throw new Error(
      'StoreSettings singleton (storeKey="default") not found; run db:seed:dev before bumping adminGuardVersion.',
    );
  }
  return updated;
}

export interface UpdateStoreSettingsVersionedInput {
  expectedVersion: number;
  updates: Partial<
    Pick<
      StoreSettingsAttrs,
      | 'name'
      | 'location'
      | 'deliveryRadiusMeters'
      | 'currency'
      | 'timeZone'
      | 'businessHours'
      | 'isOrderingEnabled'
      | 'minimumSubtotalMinor'
      | 'deliveryFeeMinor'
      | 'freeDeliveryThresholdMinor'
      | 'enabledPaymentMethods'
      | 'courierPayoutMinor'
      | 'reservationMinutes'
      | 'offerMinutes'
      | 'staleLocationSeconds'
    >
  > & {
    contactPhone?: string | null | undefined;
    contactEmail?: string | null | undefined;
    closedReason?: string | null | undefined;
  };
  updatedBy: string | Types.ObjectId | null;
  session: PersistenceSession;
}

export type UpdateStoreSettingsVersionedResult =
  | { updated: true; settings: StoreSettingsDocument }
  | { updated: false; reason: 'NOT_FOUND' }
  | { updated: false; reason: 'VERSION_CONFLICT'; currentVersion: number };

export async function updateStoreSettingsWithExpectedVersion(
  input: UpdateStoreSettingsVersionedInput,
): Promise<UpdateStoreSettingsVersionedResult> {
  const existing = await StoreSettingsModel.findOne({ storeKey: 'default' }, null, {
    session: input.session,
  }).exec();

  if (!existing) {
    return { updated: false, reason: 'NOT_FOUND' };
  }

  if (existing.version !== input.expectedVersion) {
    return {
      updated: false,
      reason: 'VERSION_CONFLICT',
      currentVersion: existing.version,
    };
  }

  const nextOrderingEnabled = input.updates.isOrderingEnabled ?? existing.isOrderingEnabled;
  const nextLocation = input.updates.location ?? existing.location;
  if (nextOrderingEnabled && !nextLocation) {
    throw new Error('Confirmed store location is required before enabling ordering.');
  }

  const updatedByObj =
    input.updatedBy === null
      ? null
      : typeof input.updatedBy === 'string'
        ? new Types.ObjectId(input.updatedBy)
        : input.updatedBy;

  const setFields: Record<string, unknown> = {
    updatedBy: updatedByObj,
  };
  const unsetFields: Record<string, ''> = {};

  const nullableOptionalKeys = ['contactPhone', 'contactEmail', 'closedReason'] as const;
  for (const key of nullableOptionalKeys) {
    const value = input.updates[key];
    if (value === null) {
      unsetFields[key] = '';
    } else if (value !== undefined) {
      setFields[key] = value;
    }
  }

  const directKeys = [
    'name',
    'location',
    'deliveryRadiusMeters',
    'currency',
    'timeZone',
    'businessHours',
    'isOrderingEnabled',
    'minimumSubtotalMinor',
    'deliveryFeeMinor',
    'freeDeliveryThresholdMinor',
    'enabledPaymentMethods',
    'courierPayoutMinor',
    'reservationMinutes',
    'offerMinutes',
    'staleLocationSeconds',
  ] as const;

  for (const key of directKeys) {
    const value = input.updates[key];
    if (value !== undefined) {
      setFields[key] = value;
    }
  }

  const updateDoc: Record<string, unknown> = {
    $set: setFields,
    $inc: { version: 1 },
  };
  if (Object.keys(unsetFields).length > 0) {
    updateDoc['$unset'] = unsetFields;
  }

  const updated = await StoreSettingsModel.findOneAndUpdate(
    { storeKey: 'default', version: input.expectedVersion },
    updateDoc,
    {
      session: input.session,
      returnDocument: 'after',
      runValidators: true,
    },
  ).exec();

  if (!updated) {
    const latest = await StoreSettingsModel.findOne(
      { storeKey: 'default' },
      { version: 1 },
      {
        session: input.session,
      },
    )
      .lean()
      .exec();
    if (!latest) {
      return { updated: false, reason: 'NOT_FOUND' };
    }
    return {
      updated: false,
      reason: 'VERSION_CONFLICT',
      currentVersion: latest.version,
    };
  }

  return { updated: true, settings: updated };
}

export interface StoreActivityLockStatus {
  verified: boolean;
  hasCatalogRecords: boolean;
  hasFinancialRecords: boolean;
}

const CATALOG_LOCK_COLLECTIONS = ['groceryitems'] as const;
const FINANCIAL_LOCK_COLLECTIONS = [
  'orders',
  'paymentattempts',
  'refunds',
  'deliveryassignments',
] as const;

/**
 * Checks whether existing catalog or financial collections already contain records
 * without registering Stage 05/07 Mongoose models prematurely.
 * Fails closed (`verified: false`) if the database handle cannot be inspected.
 */
export async function inspectStoreActivityLocks(
  session?: PersistenceSession,
): Promise<StoreActivityLockStatus> {
  const db = StoreSettingsModel.db?.db;
  if (!db) {
    return {
      verified: false,
      hasCatalogRecords: true,
      hasFinancialRecords: true,
    };
  }

  try {
    const existingCollections = await db.listCollections({}, { nameOnly: true }).toArray();
    const existingNames = new Set(existingCollections.map((entry) => entry.name));

    let hasCatalogRecords = false;
    for (const collectionName of CATALOG_LOCK_COLLECTIONS) {
      if (!existingNames.has(collectionName)) {
        continue;
      }
      const count = await db
        .collection(collectionName)
        .countDocuments({}, { limit: 1, ...(session ? { session } : {}) });
      if (count > 0) {
        hasCatalogRecords = true;
        break;
      }
    }

    let hasFinancialRecords = false;
    for (const collectionName of FINANCIAL_LOCK_COLLECTIONS) {
      if (!existingNames.has(collectionName)) {
        continue;
      }
      const count = await db
        .collection(collectionName)
        .countDocuments({}, { limit: 1, ...(session ? { session } : {}) });
      if (count > 0) {
        hasFinancialRecords = true;
        break;
      }
    }

    return {
      verified: true,
      hasCatalogRecords,
      hasFinancialRecords,
    };
  } catch {
    return {
      verified: false,
      hasCatalogRecords: true,
      hasFinancialRecords: true,
    };
  }
}
