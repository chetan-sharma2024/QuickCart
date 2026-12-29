import {
  ChatHistoryResponseDtoSchema,
  ChatMessageDtoSchema,
  ChatThreadSummaryDtoSchema,
  MarkChatReadResultDtoSchema,
  serializeNullableUtcDate,
  serializeObjectId,
  serializeUtcDate,
  type ChatHistoryResponseDto,
  type ChatMessageDto,
  type ChatThreadSummaryDto,
  type MarkChatReadResultDto,
} from '@quickcart/contracts';
import type {
  ChatMessageRecord,
  ChatReadStateRecord,
  DeliveryAssignmentRecord,
  OrderRecord,
} from '@quickcart/persistence';

export function toChatMessageDto(record: ChatMessageRecord, senderName: string): ChatMessageDto {
  return ChatMessageDtoSchema.parse({
    id: serializeObjectId(record._id),
    orderId: serializeObjectId(record.orderId),
    assignmentId: serializeObjectId(record.assignmentId),
    senderId: serializeObjectId(record.senderId),
    senderRole: record.senderRole,
    senderName,
    clientMessageId: record.clientMessageId,
    text: record.text,
    createdAt: serializeUtcDate(record.createdAt),
  });
}

export function toChatThreadSummaryDto(params: {
  order: Pick<OrderRecord, '_id' | 'orderNumber' | 'orderStatus'>;
  assignment: Pick<DeliveryAssignmentRecord, '_id' | 'status' | 'attemptNumber'>;
  counterpartyName: string | null;
  canSend: boolean;
  readOnlyReason: string | null;
  retentionCutoff: Date;
  unreadCount: number;
  selfReadState: ChatReadStateRecord | null;
  counterpartyReadState: ChatReadStateRecord | null;
}): ChatThreadSummaryDto {
  const selfReadWithinRetention =
    params.selfReadState?.lastReadMessageAt &&
    params.selfReadState.lastReadMessageId &&
    params.selfReadState.lastReadMessageAt.getTime() >= params.retentionCutoff.getTime()
      ? params.selfReadState
      : null;

  const counterpartyReadWithinRetention =
    params.counterpartyReadState?.lastReadMessageAt &&
    params.counterpartyReadState.lastReadMessageId &&
    params.counterpartyReadState.lastReadMessageAt.getTime() >= params.retentionCutoff.getTime()
      ? params.counterpartyReadState
      : null;

  return ChatThreadSummaryDtoSchema.parse({
    assignmentId: serializeObjectId(params.assignment._id),
    orderId: serializeObjectId(params.order._id),
    orderNumber: params.order.orderNumber,
    orderStatus: params.order.orderStatus,
    assignmentStatus: params.assignment.status,
    attemptNumber: params.assignment.attemptNumber,
    counterpartyName: params.counterpartyName,
    canSend: params.canSend,
    readOnlyReason: params.readOnlyReason,
    retentionCutoffAt: serializeUtcDate(params.retentionCutoff),
    unreadCount: params.unreadCount,
    lastReadMessageId: selfReadWithinRetention?.lastReadMessageId
      ? serializeObjectId(selfReadWithinRetention.lastReadMessageId)
      : null,
    lastReadMessageAt: serializeNullableUtcDate(selfReadWithinRetention?.lastReadMessageAt ?? null),
    counterpartyLastReadMessageId: counterpartyReadWithinRetention?.lastReadMessageId
      ? serializeObjectId(counterpartyReadWithinRetention.lastReadMessageId)
      : null,
    counterpartyLastReadAt: serializeNullableUtcDate(
      counterpartyReadWithinRetention?.lastReadMessageAt ?? null,
    ),
  });
}

export function toChatHistoryResponseDto(params: {
  summary: ChatThreadSummaryDto;
  items: ChatMessageDto[];
  nextBeforeCursor: string | null;
  nextAfterCursor: string | null;
}): ChatHistoryResponseDto {
  return ChatHistoryResponseDtoSchema.parse({
    ...params.summary,
    items: params.items,
    nextBeforeCursor: params.nextBeforeCursor,
    nextAfterCursor: params.nextAfterCursor,
  });
}

export function toMarkChatReadResultDto(params: {
  assignmentId: string;
  userId: string;
  lastReadMessageId: string;
  readAt: Date;
  unreadCount: number;
  updated: boolean;
}): MarkChatReadResultDto {
  return MarkChatReadResultDtoSchema.parse({
    assignmentId: params.assignmentId,
    userId: params.userId,
    lastReadMessageId: params.lastReadMessageId,
    readAt: serializeUtcDate(params.readAt),
    unreadCount: params.unreadCount,
    updated: params.updated,
  });
}
