import { z } from 'zod';
import { AssignmentStatusSchema, OrderStatusSchema } from './enums.js';
import {
  IsoDateSchema,
  ObjectIdSchema,
  hasForbiddenOperatorKey,
  trimmedStringSchema,
} from './primitives.js';

export const CHAT_MIN_TEXT_LENGTH = 1 as const;
export const CHAT_MAX_TEXT_LENGTH = 1000 as const;
export const CHAT_DEFAULT_PAGE_LIMIT = 20 as const;
export const CHAT_MAX_PAGE_LIMIT = 50 as const;
export const CHAT_DEFAULT_RETENTION_DAYS = 90 as const;
export const CHAT_DEFAULT_RATE_LIMIT_MAX_MESSAGES = 20 as const;
export const CHAT_DEFAULT_RATE_LIMIT_WINDOW_MS = 10_000 as const;

export const CHAT_ACTIVE_ORDER_STATUSES = [
  'Assigned',
  'PickedUp',
  'OutForDelivery',
] as const satisfies readonly z.infer<typeof OrderStatusSchema>[];

export const CHAT_CUSTOMER_HISTORY_ORDER_STATUSES = [
  'ReadyForPickup',
  'Assigned',
  'PickedUp',
  'OutForDelivery',
  'Delivered',
  'Cancelled',
  'DeliveryFailed',
] as const satisfies readonly z.infer<typeof OrderStatusSchema>[];

export const STAGE_13_ERROR_CODES = [
  'CHAT_CLOSED',
  'MESSAGE_ID_CONFLICT',
  'MESSAGE_NOT_IN_THREAD',
  'CURSOR_INVALID',
  'FILTER_INVALID',
  'RATE_LIMITED',
  'ASSIGNMENT_NOT_FOUND',
  'FORBIDDEN',
] as const;
export type Stage13ErrorCode = (typeof STAGE_13_ERROR_CODES)[number];

export const CHAT_SENDER_ROLES = ['customer', 'delivery'] as const;
export const ChatSenderRoleSchema = z.enum(CHAT_SENDER_ROLES);
export type ChatSenderRole = z.infer<typeof ChatSenderRoleSchema>;

export const ClientMessageIdSchema = z
  .string()
  .trim()
  .min(8, 'clientMessageId must be at least 8 characters')
  .max(128, 'clientMessageId must not exceed 128 characters')
  .regex(
    /^[a-zA-Z0-9._:-]+$/,
    'clientMessageId may only contain letters, numbers, ".", "_", ":", or "-"',
  );
export type ClientMessageId = z.infer<typeof ClientMessageIdSchema>;

function normalizeChatMessageTextInput(raw: unknown): unknown {
  if (typeof raw !== 'string') {
    return raw;
  }
  return raw.replace(/\r\n?/g, '\n').trim();
}

function containsDisallowedChatControlChar(value: string): boolean {
  for (let idx = 0; idx < value.length; idx += 1) {
    const code = value.charCodeAt(idx);
    if (
      code <= 0x08 ||
      code === 0x0b ||
      code === 0x0c ||
      (code >= 0x0e && code <= 0x1f) ||
      code === 0x7f
    ) {
      return true;
    }
  }
  return false;
}

export const ChatMessageTextSchema = z.preprocess(
  normalizeChatMessageTextInput,
  z
    .string({
      error: 'Message text is required',
    })
    .min(CHAT_MIN_TEXT_LENGTH, 'Message text cannot be empty')
    .max(CHAT_MAX_TEXT_LENGTH, `Message text cannot exceed ${CHAT_MAX_TEXT_LENGTH} characters`)
    .refine(
      (value) => !containsDisallowedChatControlChar(value),
      'Message text contains unsupported control characters',
    ),
);

export const SendChatMessageInputSchema = z
  .strictObject({
    clientMessageId: ClientMessageIdSchema,
    text: ChatMessageTextSchema,
  })
  .refine((val) => !hasForbiddenOperatorKey(val), {
    message: 'Request contains disallowed operator keys',
  });
export type SendChatMessageInput = z.infer<typeof SendChatMessageInputSchema>;

export const SocketChatSendPayloadSchema = z
  .strictObject({
    assignmentId: ObjectIdSchema,
    clientMessageId: ClientMessageIdSchema,
    text: ChatMessageTextSchema,
  })
  .refine((val) => !hasForbiddenOperatorKey(val), {
    message: 'Payload contains disallowed operator keys',
  });
export type SocketChatSendPayload = z.infer<typeof SocketChatSendPayloadSchema>;

export const MarkChatReadInputSchema = z
  .strictObject({
    lastReadMessageId: ObjectIdSchema,
  })
  .refine((val) => !hasForbiddenOperatorKey(val), {
    message: 'Request contains disallowed operator keys',
  });
export type MarkChatReadInput = z.infer<typeof MarkChatReadInputSchema>;

export const ChatHistoryQuerySchema = z
  .strictObject({
    before: trimmedStringSchema(4, 128, 'Before cursor').optional(),
    after: trimmedStringSchema(4, 128, 'After cursor').optional(),
    limit: z.coerce
      .number()
      .int('Limit must be an integer')
      .min(1, 'Limit must be at least 1')
      .max(CHAT_MAX_PAGE_LIMIT, `Limit cannot exceed ${CHAT_MAX_PAGE_LIMIT}`)
      .default(CHAT_DEFAULT_PAGE_LIMIT),
  })
  .superRefine((val, ctx) => {
    if (val.before && val.after) {
      ctx.addIssue({
        code: 'custom',
        path: ['before'],
        message: 'Specify either "before" or "after" cursor, not both',
      });
    }
  });
export type ChatHistoryQuery = z.infer<typeof ChatHistoryQuerySchema>;

export const ChatMessageDtoSchema = z.strictObject({
  id: ObjectIdSchema,
  orderId: ObjectIdSchema,
  assignmentId: ObjectIdSchema,
  senderId: ObjectIdSchema,
  senderRole: ChatSenderRoleSchema,
  senderName: trimmedStringSchema(1, 80, 'Sender name'),
  clientMessageId: ClientMessageIdSchema,
  text: ChatMessageTextSchema,
  createdAt: IsoDateSchema,
});
export type ChatMessageDto = z.infer<typeof ChatMessageDtoSchema>;

export const ChatThreadSummaryDtoSchema = z.strictObject({
  assignmentId: ObjectIdSchema,
  orderId: ObjectIdSchema,
  orderNumber: trimmedStringSchema(4, 32, 'Order number'),
  orderStatus: OrderStatusSchema,
  assignmentStatus: AssignmentStatusSchema,
  attemptNumber: z.number().int().min(1),
  counterpartyName: trimmedStringSchema(1, 80, 'Counterparty name').nullable(),
  canSend: z.boolean(),
  readOnlyReason: trimmedStringSchema(1, 240, 'Read-only reason').nullable(),
  retentionCutoffAt: IsoDateSchema,
  unreadCount: z.number().int().min(0),
  lastReadMessageId: ObjectIdSchema.nullable(),
  lastReadMessageAt: IsoDateSchema.nullable(),
  counterpartyLastReadMessageId: ObjectIdSchema.nullable(),
  counterpartyLastReadAt: IsoDateSchema.nullable(),
});
export type ChatThreadSummaryDto = z.infer<typeof ChatThreadSummaryDtoSchema>;

export const ChatHistoryResponseDtoSchema = ChatThreadSummaryDtoSchema.extend({
  items: z.array(ChatMessageDtoSchema).max(CHAT_MAX_PAGE_LIMIT),
  nextBeforeCursor: trimmedStringSchema(4, 128, 'Next before cursor').nullable(),
  nextAfterCursor: trimmedStringSchema(4, 128, 'Next after cursor').nullable(),
});
export type ChatHistoryResponseDto = z.infer<typeof ChatHistoryResponseDtoSchema>;

export const MarkChatReadResultDtoSchema = z.strictObject({
  assignmentId: ObjectIdSchema,
  userId: ObjectIdSchema,
  lastReadMessageId: ObjectIdSchema,
  readAt: IsoDateSchema,
  unreadCount: z.number().int().min(0),
  updated: z.boolean(),
});
export type MarkChatReadResultDto = z.infer<typeof MarkChatReadResultDtoSchema>;

export const SocketChatReadUpdatedPayloadSchema = z.strictObject({
  assignmentId: ObjectIdSchema,
  userId: ObjectIdSchema,
  lastReadMessageId: ObjectIdSchema,
  readAt: IsoDateSchema,
});
export type SocketChatReadUpdatedPayload = z.infer<typeof SocketChatReadUpdatedPayloadSchema>;
