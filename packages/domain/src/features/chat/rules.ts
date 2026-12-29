import {
  CHAT_ACTIVE_ORDER_STATUSES,
  CHAT_DEFAULT_RETENTION_DAYS,
  type AssignmentStatus,
  type ChatSenderRole,
  type OrderStatus,
  type UserRole,
  type UserStatus,
} from '@quickcart/contracts';

const MS_PER_DAY = 86_400_000;

export function computeChatRetentionCutoff(
  now: Date,
  retentionDays: number = CHAT_DEFAULT_RETENTION_DAYS,
): Date {
  return new Date(now.getTime() - retentionDays * MS_PER_DAY);
}

export function computeChatPurgeAt(
  timestamp: Date,
  retentionDays: number = CHAT_DEFAULT_RETENTION_DAYS,
): Date {
  return new Date(timestamp.getTime() + retentionDays * MS_PER_DAY);
}

export function isWithinChatRetention(createdAt: Date, retentionCutoff: Date): boolean {
  return createdAt.getTime() >= retentionCutoff.getTime();
}

export interface AssignmentLiveEligibilityInput {
  orderStatus: OrderStatus;
  orderCurrentAssignmentId: string | null;
  orderDeliveryPartnerId: string | null;
  assignmentId: string;
  assignmentStatus: AssignmentStatus;
  assignmentIsActive: boolean;
  assignmentAssignedTo: string | null;
}

export function isAssignmentLiveChatEligible(input: AssignmentLiveEligibilityInput): boolean {
  return (
    (CHAT_ACTIVE_ORDER_STATUSES as readonly OrderStatus[]).includes(input.orderStatus) &&
    input.assignmentStatus === 'Assigned' &&
    input.assignmentIsActive === true &&
    input.orderCurrentAssignmentId !== null &&
    input.orderCurrentAssignmentId === input.assignmentId &&
    input.assignmentAssignedTo !== null &&
    input.orderDeliveryPartnerId !== null &&
    input.assignmentAssignedTo === input.orderDeliveryPartnerId
  );
}

export interface ChatAccessEvaluationInput {
  actor: {
    userId: string;
    role: UserRole;
    status: UserStatus;
    activeOrderId?: string | null;
    activeAssignmentId?: string | null;
  };
  order: {
    id: string;
    customerId: string;
    orderStatus: OrderStatus;
    currentAssignmentId: string | null;
    deliveryPartnerId: string | null;
  };
  assignment: {
    id: string;
    orderId: string;
    status: AssignmentStatus;
    isActive: boolean;
    assignedTo: string | null;
    revokedAt?: Date | null;
  };
  now: Date;
  retentionDays?: number;
}

export type ChatAccessEvaluationResult =
  | {
      allowed: true;
      participantRole: ChatSenderRole;
      counterpartyId: string | null;
      canSend: boolean;
      readOnlyReason: string | null;
      isLiveAssignment: boolean;
      retentionCutoff: Date;
    }
  | {
      allowed: false;
      httpStatus: 403 | 404;
      code: 'FORBIDDEN' | 'ACCOUNT_SUSPENDED' | 'ACCOUNT_NOT_ACTIVE' | 'ASSIGNMENT_NOT_FOUND';
      message: string;
    };

export function deriveChatReadOnlyReason(input: {
  orderStatus: OrderStatus;
  assignmentStatus: AssignmentStatus;
  assignmentRevokedAt?: Date | null;
}): string {
  if (input.assignmentStatus === 'Cancelled' || input.assignmentRevokedAt) {
    return 'This courier assignment was revoked. Historical messages remain read-only.';
  }
  if (input.orderStatus === 'Delivered' || input.assignmentStatus === 'Completed') {
    return 'Delivery is complete. This conversation is now read-only.';
  }
  if (input.orderStatus === 'DeliveryFailed' || input.assignmentStatus === 'Failed') {
    return 'This delivery attempt failed. Conversation is now read-only.';
  }
  if (input.orderStatus === 'Cancelled') {
    return 'This order was cancelled. Conversation is now read-only.';
  }
  if (input.assignmentStatus === 'Expired') {
    return 'This delivery offer expired without an active courier.';
  }
  return 'Real-time messaging is closed for this assignment.';
}

export function evaluateChatAccessRule(
  input: ChatAccessEvaluationInput,
): ChatAccessEvaluationResult {
  if (input.actor.status === 'Suspended') {
    return {
      allowed: false,
      httpStatus: 403,
      code: 'ACCOUNT_SUSPENDED',
      message: 'Your account has been suspended.',
    };
  }
  if (input.actor.status !== 'Active') {
    return {
      allowed: false,
      httpStatus: 403,
      code: 'ACCOUNT_NOT_ACTIVE',
      message: 'Your account must be active to access order chat.',
    };
  }

  // Admins have zero read or write access to private customer-courier conversations.
  if (input.actor.role === 'admin') {
    return {
      allowed: false,
      httpStatus: 403,
      code: 'FORBIDDEN',
      message: 'Store administrators do not have access to private delivery chat.',
    };
  }

  if (input.assignment.orderId !== input.order.id) {
    return {
      allowed: false,
      httpStatus: 404,
      code: 'ASSIGNMENT_NOT_FOUND',
      message: 'Delivery assignment was not found for this order.',
    };
  }

  const retentionCutoff = computeChatRetentionCutoff(
    input.now,
    input.retentionDays ?? CHAT_DEFAULT_RETENTION_DAYS,
  );
  const isLiveAssignment = isAssignmentLiveChatEligible({
    orderStatus: input.order.orderStatus,
    orderCurrentAssignmentId: input.order.currentAssignmentId,
    orderDeliveryPartnerId: input.order.deliveryPartnerId,
    assignmentId: input.assignment.id,
    assignmentStatus: input.assignment.status,
    assignmentIsActive: input.assignment.isActive,
    assignmentAssignedTo: input.assignment.assignedTo,
  });

  if (input.actor.role === 'customer') {
    if (input.order.customerId !== input.actor.userId) {
      return {
        allowed: false,
        httpStatus: 403,
        code: 'FORBIDDEN',
        message: 'You are not authorized to access this order conversation.',
      };
    }

    const canSend = isLiveAssignment;
    const readOnlyReason = canSend
      ? null
      : deriveChatReadOnlyReason({
          orderStatus: input.order.orderStatus,
          assignmentStatus: input.assignment.status,
          assignmentRevokedAt: input.assignment.revokedAt ?? null,
        });

    return {
      allowed: true,
      participantRole: 'customer',
      counterpartyId: input.assignment.assignedTo,
      canSend,
      readOnlyReason,
      isLiveAssignment,
      retentionCutoff,
    };
  }

  if (input.actor.role === 'delivery') {
    // Couriers may only read/send while holding the currently active assignment on the order.
    if (
      !isLiveAssignment ||
      input.assignment.assignedTo !== input.actor.userId ||
      input.order.deliveryPartnerId !== input.actor.userId
    ) {
      return {
        allowed: false,
        httpStatus: 403,
        code: 'FORBIDDEN',
        message: 'Only the currently assigned active courier may access this assignment chat.',
      };
    }

    return {
      allowed: true,
      participantRole: 'delivery',
      counterpartyId: input.order.customerId,
      canSend: true,
      readOnlyReason: null,
      isLiveAssignment: true,
      retentionCutoff,
    };
  }

  return {
    allowed: false,
    httpStatus: 403,
    code: 'FORBIDDEN',
    message: 'Role is not permitted to access order chat.',
  };
}
