import 'server-only';
import {
  resolveCorrelationId,
  type AuditEntryDto,
  type PaginationMeta,
  type RecoveryItemDto,
} from '@quickcart/contracts';
import {
  AuditRecoveryDomainError,
  listAdminAuditLogsService,
  listAdminRecoveryQueueService,
} from '@quickcart/domain';
import { ensureIdentityDbAndContext } from './identity-context';

export type AdminAuditLoadResult =
  | { kind: 'ok'; items: AuditEntryDto[]; meta: PaginationMeta }
  | { kind: 'error'; code: string; message: string };

export async function loadAdminAuditPage(
  adminId: string,
  query: Record<string, string | undefined>,
): Promise<AdminAuditLoadResult> {
  try {
    await ensureIdentityDbAndContext(resolveCorrelationId(undefined));
    const filtered: Record<string, string> = {};
    for (const [k, v] of Object.entries(query)) {
      if (typeof v === 'string' && v.trim().length > 0) {
        filtered[k] = v.trim();
      }
    }
    const res = await listAdminAuditLogsService(adminId, filtered);
    return { kind: 'ok', items: res.items, meta: res.meta };
  } catch (error: unknown) {
    if (error instanceof AuditRecoveryDomainError) {
      return { kind: 'error', code: error.code, message: error.message };
    }
    return {
      kind: 'error',
      code: 'UNAVAILABLE',
      message: 'Unable to load the privileged audit log right now.',
    };
  }
}

export type AdminRecoveryLoadResult =
  | { kind: 'ok'; items: RecoveryItemDto[]; meta: PaginationMeta }
  | { kind: 'error'; code: string; message: string };

export async function loadAdminRecoveryPage(
  adminId: string,
  query: Record<string, string | undefined>,
): Promise<AdminRecoveryLoadResult> {
  try {
    await ensureIdentityDbAndContext(resolveCorrelationId(undefined));
    const filtered: Record<string, string> = {};
    for (const [k, v] of Object.entries(query)) {
      if (typeof v === 'string' && v.trim().length > 0) {
        filtered[k] = v.trim();
      }
    }
    const res = await listAdminRecoveryQueueService(adminId, filtered);
    return { kind: 'ok', items: res.items, meta: res.meta };
  } catch (error: unknown) {
    if (error instanceof AuditRecoveryDomainError) {
      return { kind: 'error', code: error.code, message: error.message };
    }
    return {
      kind: 'error',
      code: 'UNAVAILABLE',
      message: 'Unable to load operational recovery items right now.',
    };
  }
}
