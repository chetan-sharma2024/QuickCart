import 'server-only';
import {
  resolveCorrelationId,
  type AdminOrderDetailBundleDto,
  type AdminOrderSummaryDto,
  type OrderDetailDto,
  type OrderSummaryDto,
  type PaginationMeta,
} from '@quickcart/contracts';
import {
  CheckoutDomainError,
  OrderOperationsDomainError,
  getAdminOrderDetailService,
  getCustomerOrderDetailService,
  listAdminOrdersService,
  listCustomerOrdersService,
} from '@quickcart/domain';
import { ensureIdentityDbAndContext } from './identity-context';

export type OrdersListLoadResult =
  | {
      kind: 'ok';
      items: OrderSummaryDto[];
      meta: PaginationMeta;
    }
  | {
      kind: 'error';
      code: string;
      message: string;
    };

export async function loadCustomerOrdersPage(
  customerId: string,
  query: Record<string, string | undefined>,
): Promise<OrdersListLoadResult> {
  try {
    await ensureIdentityDbAndContext(resolveCorrelationId(undefined));
    const filteredQuery: Record<string, string> = {};
    for (const [key, value] of Object.entries(query)) {
      if (typeof value === 'string' && value.trim().length > 0) {
        filteredQuery[key] = value.trim();
      }
    }
    const res = await listCustomerOrdersService(customerId, filteredQuery);
    return {
      kind: 'ok',
      items: res.items,
      meta: res.meta,
    };
  } catch (error: unknown) {
    if (error instanceof CheckoutDomainError) {
      return {
        kind: 'error',
        code: error.code,
        message: error.message,
      };
    }
    return {
      kind: 'error',
      code: 'UNAVAILABLE',
      message: 'Unable to load your orders right now. Please refresh in a moment.',
    };
  }
}

export type OrderDetailLoadResult =
  | { kind: 'ok'; order: OrderDetailDto }
  | { kind: 'not_found' }
  | { kind: 'error'; message: string };

export async function loadCustomerOrderDetailPage(
  customerId: string,
  orderId: string,
): Promise<OrderDetailLoadResult> {
  try {
    await ensureIdentityDbAndContext(resolveCorrelationId(undefined));
    const order = await getCustomerOrderDetailService(customerId, orderId);
    return { kind: 'ok', order };
  } catch (error: unknown) {
    if (error instanceof CheckoutDomainError && error.code === 'NOT_FOUND') {
      return { kind: 'not_found' };
    }
    return {
      kind: 'error',
      message: 'Unable to load this order receipt right now. Please try again.',
    };
  }
}

export type AdminOrdersListLoadResult =
  | {
      kind: 'ok';
      items: AdminOrderSummaryDto[];
      meta: PaginationMeta;
    }
  | {
      kind: 'error';
      code: string;
      message: string;
    };

export async function loadAdminOrdersPage(
  adminId: string,
  query: Record<string, string | undefined>,
): Promise<AdminOrdersListLoadResult> {
  try {
    await ensureIdentityDbAndContext(resolveCorrelationId(undefined));
    const filteredQuery: Record<string, string> = {};
    for (const [key, value] of Object.entries(query)) {
      if (typeof value === 'string' && value.trim().length > 0) {
        filteredQuery[key] = value.trim();
      }
    }
    const res = await listAdminOrdersService(adminId, filteredQuery);
    return {
      kind: 'ok',
      items: res.items,
      meta: res.meta,
    };
  } catch (error: unknown) {
    if (error instanceof OrderOperationsDomainError) {
      return {
        kind: 'error',
        code: error.code,
        message: error.message,
      };
    }
    return {
      kind: 'error',
      code: 'UNAVAILABLE',
      message: 'Unable to load order operations queue right now. Please refresh in a moment.',
    };
  }
}

export type AdminOrderDetailLoadResult =
  | { kind: 'ok'; bundle: AdminOrderDetailBundleDto }
  | { kind: 'not_found' }
  | { kind: 'error'; message: string };

export async function loadAdminOrderDetailPage(
  adminId: string,
  orderId: string,
): Promise<AdminOrderDetailLoadResult> {
  try {
    await ensureIdentityDbAndContext(resolveCorrelationId(undefined));
    const bundle = await getAdminOrderDetailService(adminId, orderId);
    return { kind: 'ok', bundle };
  } catch (error: unknown) {
    if (error instanceof OrderOperationsDomainError && error.code === 'NOT_FOUND') {
      return { kind: 'not_found' };
    }
    return {
      kind: 'error',
      message: 'Unable to load this order detail bundle right now. Please try again.',
    };
  }
}
