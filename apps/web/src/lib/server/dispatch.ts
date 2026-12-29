import 'server-only';
import {
  resolveCorrelationId,
  type AdminDispatchEntryDto,
  type CourierActiveOrderDto,
  type CourierAvailabilityDto,
  type DeliveryOfferDto,
  type PaginationMeta,
} from '@quickcart/contracts';
import {
  DispatchDomainError,
  getCourierActiveOrderService,
  getCourierAvailabilityService,
  listAdminDispatchService,
  listCourierOffersService,
} from '@quickcart/domain';
import { ensureIdentityDbAndContext } from './identity-context';

export type AdminDispatchLoadResult =
  | {
      kind: 'ok';
      items: AdminDispatchEntryDto[];
      meta: PaginationMeta;
    }
  | {
      kind: 'error';
      code: string;
      message: string;
    };

export async function loadAdminDispatchPage(
  adminId: string,
  query: Record<string, string | undefined>,
): Promise<AdminDispatchLoadResult> {
  try {
    await ensureIdentityDbAndContext(resolveCorrelationId(undefined));
    const filteredQuery: Record<string, string> = {};
    for (const [key, value] of Object.entries(query)) {
      if (typeof value === 'string' && value.trim().length > 0) {
        filteredQuery[key] = value.trim();
      }
    }
    const res = await listAdminDispatchService(adminId, filteredQuery);
    return {
      kind: 'ok',
      items: res.items,
      meta: res.meta,
    };
  } catch (error: unknown) {
    if (error instanceof DispatchDomainError) {
      return {
        kind: 'error',
        code: error.code,
        message: error.message,
      };
    }
    return {
      kind: 'error',
      code: 'UNAVAILABLE',
      message: 'Unable to load the dispatch board right now. Please refresh in a moment.',
    };
  }
}

export type CourierWorkspaceLoadResult =
  | {
      kind: 'ok';
      availability: CourierAvailabilityDto;
      activeOrder: CourierActiveOrderDto;
      offers: DeliveryOfferDto[];
      offersMeta: PaginationMeta;
      gpsPolicy: {
        minDistanceMeters: number;
        targetIntervalMs: number;
      };
    }
  | {
      kind: 'error';
      code: string;
      message: string;
    };

export async function loadCourierWorkspaceData(
  courierId: string,
  options: { offerLimit?: number } = {},
): Promise<CourierWorkspaceLoadResult> {
  try {
    const { env } = await ensureIdentityDbAndContext(resolveCorrelationId(undefined));
    const offerLimit = options.offerLimit ?? 20;
    const ctx = {
      now: new Date(),
      heartbeatCutoffSeconds: env.AUTH_HEARTBEAT_CUTOFF_SECONDS,
    };

    const [availability, activeOrder, offersRes] = await Promise.all([
      getCourierAvailabilityService(courierId, ctx),
      getCourierActiveOrderService(courierId),
      listCourierOffersService(courierId, { limit: offerLimit }, ctx),
    ]);

    return {
      kind: 'ok',
      availability,
      activeOrder,
      offers: offersRes.items,
      offersMeta: offersRes.meta,
      gpsPolicy: {
        minDistanceMeters: env.GPS_MIN_DISTANCE_METERS,
        targetIntervalMs: env.GPS_TARGET_INTERVAL_MS,
      },
    };
  } catch (error: unknown) {
    if (error instanceof DispatchDomainError) {
      return {
        kind: 'error',
        code: error.code,
        message: error.message,
      };
    }
    return {
      kind: 'error',
      code: 'UNAVAILABLE',
      message: 'Unable to load your courier workspace right now. Please refresh in a moment.',
    };
  }
}
