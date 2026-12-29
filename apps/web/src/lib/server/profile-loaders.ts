import 'server-only';
import {
  resolveCorrelationId,
  type AdminUsersListQuery,
  type PaginationMeta,
  type UserAdmin,
  type UserSelf,
} from '@quickcart/contracts';
import { getOwnProfile, listAdminUsers } from '@quickcart/domain';
import { ensureIdentityDbAndContext } from './identity-context';

export async function loadOwnProfile(userId: string): Promise<UserSelf> {
  await ensureIdentityDbAndContext(resolveCorrelationId(undefined));
  return getOwnProfile(userId);
}

export async function loadAdminUsersPage(
  actorId: string,
  query: AdminUsersListQuery = { limit: 20 },
): Promise<{ items: UserAdmin[]; meta: PaginationMeta }> {
  const { ctx } = await ensureIdentityDbAndContext(resolveCorrelationId(undefined));
  return listAdminUsers(actorId, query, ctx);
}
