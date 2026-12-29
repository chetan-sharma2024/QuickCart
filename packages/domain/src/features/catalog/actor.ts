import { ObjectIdSchema } from '@quickcart/contracts';
import {
  findUserByIdLean,
  getStoreSettingsLean,
  type PersistenceSession,
  type UserRecord,
} from '@quickcart/persistence';
import { CatalogDomainError } from './errors.js';

export async function assertActiveAdminForCatalog(
  actorId: string,
  session?: PersistenceSession,
): Promise<UserRecord> {
  const parsed = ObjectIdSchema.safeParse(actorId);
  if (!parsed.success) {
    throw new CatalogDomainError({
      httpStatus: 401,
      code: 'UNAUTHENTICATED',
      message: 'Authentication is required.',
    });
  }

  const actor = await findUserByIdLean(parsed.data, session);
  if (!actor) {
    throw new CatalogDomainError({
      httpStatus: 401,
      code: 'UNAUTHENTICATED',
      message: 'Authentication is required.',
    });
  }
  if (actor.status === 'Suspended') {
    throw new CatalogDomainError({
      httpStatus: 403,
      code: 'ACCOUNT_SUSPENDED',
      message: 'Account has been suspended.',
    });
  }
  if (actor.role !== 'admin' || actor.status !== 'Active') {
    throw new CatalogDomainError({
      httpStatus: 403,
      code: 'FORBIDDEN',
      message: 'Active administrator access is required.',
    });
  }

  return actor;
}

export async function resolveStoreDisplayConfig(
  session?: PersistenceSession,
): Promise<{ currency: string; timeZone: string }> {
  const settings = await getStoreSettingsLean(session);
  return {
    currency: settings?.currency ?? 'INR',
    timeZone: settings?.timeZone ?? 'Asia/Kolkata',
  };
}
