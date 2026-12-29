import 'server-only';
import {
  resolveCorrelationId,
  type AdminDispatchEntryDto,
  type AdminOrderDetailBundleDto,
  type PaginationMeta,
  type TrackingDto,
  type UserRole,
} from '@quickcart/contracts';
import {
  DispatchDomainError,
  OrderOperationsDomainError,
  getAdminOrderDetailService,
  getOrderTrackingService,
  listAdminDispatchService,
} from '@quickcart/domain';
import { ensureIdentityDbAndContext } from './identity-context';

export type OrderTrackingLoadResult =
  | {
      kind: 'ok';
      tracking: TrackingDto;
      gpsPolicy: { minDistanceMeters: number; targetIntervalMs: number };
    }
  | { kind: 'not_found' }
  | { kind: 'error'; message: string };

export async function loadOrderTrackingPage(
  actorId: string,
  actorRole: UserRole,
  orderId: string,
): Promise<OrderTrackingLoadResult> {
  try {
    const { env } = await ensureIdentityDbAndContext(resolveCorrelationId(undefined));
    const tracking = await getOrderTrackingService(actorId, actorRole, orderId);
    return {
      kind: 'ok',
      tracking,
      gpsPolicy: {
        minDistanceMeters: env.GPS_MIN_DISTANCE_METERS,
        targetIntervalMs: env.GPS_TARGET_INTERVAL_MS,
      },
    };
  } catch (error: unknown) {
    if (error instanceof DispatchDomainError && error.code === 'NOT_FOUND') {
      return { kind: 'not_found' };
    }
    return {
      kind: 'error',
      message: 'Unable to load live order tracking right now. Please refresh in a moment.',
    };
  }
}

export interface AdminFailureQueueEntry {
  entry: AdminDispatchEntryDto;
  bundle: AdminOrderDetailBundleDto;
}

export type AdminFailureDispatchLoadResult =
  | {
      kind: 'ok';
      items: AdminFailureQueueEntry[];
      meta: PaginationMeta;
    }
  | {
      kind: 'error';
      code: string;
      message: string;
    };

export async function loadAdminFailureDispatchPage(
  adminId: string,
  query: Record<string, string | undefined>,
): Promise<AdminFailureDispatchLoadResult> {
  try {
    await ensureIdentityDbAndContext(resolveCorrelationId(undefined));
    const filteredQuery: Record<string, string> = {
      queue: 'failed',
      limit: '20',
    };
    if (typeof query['cursor'] === 'string' && query['cursor'].trim().length > 0) {
      filteredQuery['cursor'] = query['cursor'].trim();
    }
    if (typeof query['orderId'] === 'string' && query['orderId'].trim().length > 0) {
      filteredQuery['orderId'] = query['orderId'].trim();
    }

    const res = await listAdminDispatchService(adminId, filteredQuery);
    const bundles = await Promise.all(
      res.items.map((item) => getAdminOrderDetailService(adminId, item.order.id)),
    );
    const items: AdminFailureQueueEntry[] = res.items.map((entry, idx) => ({
      entry,
      bundle: bundles[idx]!,
    }));

    return {
      kind: 'ok',
      items,
      meta: res.meta,
    };
  } catch (error: unknown) {
    if (error instanceof DispatchDomainError || error instanceof OrderOperationsDomainError) {
      return {
        kind: 'error',
        code: error.code,
        message: error.message,
      };
    }
    return {
      kind: 'error',
      code: 'UNAVAILABLE',
      message: 'Unable to load failed delivery custody records right now.',
    };
  }
}
