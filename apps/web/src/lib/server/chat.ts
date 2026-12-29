import 'server-only';
import {
  resolveCorrelationId,
  type ChatHistoryResponseDto,
  type ChatThreadSummaryDto,
  type OrderStatus,
} from '@quickcart/contracts';
import {
  ChatDomainError,
  getChatHistoryService,
  getCustomerOrderChatThreadsService,
} from '@quickcart/domain';
import { buildChatPolicyOptions, ensureIdentityDbAndContext } from './identity-context';

export type CustomerOrderChatPageLoadResult =
  | {
      kind: 'ok';
      orderId: string;
      orderNumber: string;
      orderStatus: OrderStatus;
      threads: ChatThreadSummaryDto[];
      selectedThread: ChatThreadSummaryDto | null;
      initialHistory: ChatHistoryResponseDto | null;
    }
  | { kind: 'not_found' }
  | { kind: 'forbidden'; message: string }
  | { kind: 'error'; message: string };

export async function loadCustomerOrderChatPageData(
  customerId: string,
  orderId: string,
  preferredAssignmentId?: string,
): Promise<CustomerOrderChatPageLoadResult> {
  const correlationId = resolveCorrelationId(undefined);

  try {
    const { env } = await ensureIdentityDbAndContext(correlationId);
    const chatPolicy = buildChatPolicyOptions(env, correlationId);
    const actor = {
      userId: customerId,
      role: 'customer' as const,
      status: 'Active' as const,
    };

    const { order, threads } = await getCustomerOrderChatThreadsService({
      actor,
      orderId,
      ...chatPolicy,
    });

    if (threads.length === 0) {
      return {
        kind: 'ok',
        orderId: order._id.toHexString(),
        orderNumber: order.orderNumber,
        orderStatus: order.orderStatus,
        threads: [],
        selectedThread: null,
        initialHistory: null,
      };
    }

    const matchedByQuery = preferredAssignmentId
      ? threads.find((thread) => thread.assignmentId === preferredAssignmentId)
      : undefined;
    const activeThread = threads.find((thread) => thread.canSend);
    const selectedThread = matchedByQuery ?? activeThread ?? threads[0]!;

    const initialHistory = await getChatHistoryService({
      actor,
      assignmentId: selectedThread.assignmentId,
      rawQuery: { limit: 20 },
      ...chatPolicy,
    });

    return {
      kind: 'ok',
      orderId: order._id.toHexString(),
      orderNumber: order.orderNumber,
      orderStatus: order.orderStatus,
      threads,
      selectedThread,
      initialHistory,
    };
  } catch (error: unknown) {
    if (error instanceof ChatDomainError) {
      if (error.code === 'NOT_FOUND' || error.code === 'ASSIGNMENT_NOT_FOUND') {
        return { kind: 'not_found' };
      }
      if (
        error.code === 'FORBIDDEN' ||
        error.code === 'ACCOUNT_SUSPENDED' ||
        error.code === 'ACCOUNT_NOT_ACTIVE'
      ) {
        return { kind: 'forbidden', message: error.message };
      }
      return { kind: 'error', message: error.message };
    }
    return {
      kind: 'error',
      message: 'Unable to load order conversations right now. Please refresh in a moment.',
    };
  }
}
