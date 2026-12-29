import 'server-only';
import {
  resolveCorrelationId,
  type OrderPaymentStateDto,
  type PaginationMeta,
  type PaymentViewDto,
  type RefundViewDto,
} from '@quickcart/contracts';
import {
  PaymentsDomainError,
  getOrderPaymentStatusService,
  listAdminPaymentsService,
  listAdminRefundsService,
} from '@quickcart/domain';
import { ensureIdentityDbAndContext } from './identity-context';

export type OrderPaymentPageLoadResult =
  | { kind: 'ok'; paymentState: OrderPaymentStateDto }
  | { kind: 'not_found' }
  | { kind: 'error'; message: string };

export async function loadOrderPaymentPage(
  customerId: string,
  orderId: string,
): Promise<OrderPaymentPageLoadResult> {
  try {
    await ensureIdentityDbAndContext(resolveCorrelationId(undefined));
    const paymentState = await getOrderPaymentStatusService(customerId, orderId);
    return { kind: 'ok', paymentState };
  } catch (error: unknown) {
    if (error instanceof PaymentsDomainError && error.code === 'NOT_FOUND') {
      return { kind: 'not_found' };
    }
    return {
      kind: 'error',
      message: 'Unable to load payment details for this order right now.',
    };
  }
}

export type AdminPaymentsLoadResult =
  | { kind: 'ok'; items: PaymentViewDto[]; meta: PaginationMeta }
  | { kind: 'error'; code: string; message: string };

export async function loadAdminPaymentsPage(
  adminId: string,
  query: Record<string, string | undefined>,
): Promise<AdminPaymentsLoadResult> {
  try {
    await ensureIdentityDbAndContext(resolveCorrelationId(undefined));
    const filtered: Record<string, string> = {};
    for (const [k, v] of Object.entries(query)) {
      if (typeof v === 'string' && v.trim().length > 0) {
        filtered[k] = v.trim();
      }
    }
    const res = await listAdminPaymentsService(adminId, filtered);
    return { kind: 'ok', items: res.items, meta: res.meta };
  } catch (error: unknown) {
    if (error instanceof PaymentsDomainError) {
      return { kind: 'error', code: error.code, message: error.message };
    }
    return {
      kind: 'error',
      code: 'UNAVAILABLE',
      message: 'Unable to load payment records right now.',
    };
  }
}

export type AdminRefundsLoadResult =
  | { kind: 'ok'; items: RefundViewDto[]; meta: PaginationMeta }
  | { kind: 'error'; code: string; message: string };

export async function loadAdminRefundsPage(
  adminId: string,
  query: Record<string, string | undefined>,
): Promise<AdminRefundsLoadResult> {
  try {
    await ensureIdentityDbAndContext(resolveCorrelationId(undefined));
    const filtered: Record<string, string> = {};
    for (const [k, v] of Object.entries(query)) {
      if (typeof v === 'string' && v.trim().length > 0) {
        filtered[k] = v.trim();
      }
    }
    const res = await listAdminRefundsService(adminId, filtered);
    return { kind: 'ok', items: res.items, meta: res.meta };
  } catch (error: unknown) {
    if (error instanceof PaymentsDomainError) {
      return { kind: 'error', code: error.code, message: error.message };
    }
    return {
      kind: 'error',
      code: 'UNAVAILABLE',
      message: 'Unable to load refund obligations right now.',
    };
  }
}
