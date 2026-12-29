import mongoose, { Schema, type HydratedDocument, type Model, type Types } from 'mongoose';
import {
  CHAT_MAX_TEXT_LENGTH,
  CHAT_MIN_TEXT_LENGTH,
  CHAT_SENDER_ROLES,
  type ChatSenderRole,
} from '@quickcart/contracts';
import { ROOT_SCHEMA_OPTIONS } from '../options.js';

export interface ChatMessageAttrs {
  orderId: Types.ObjectId;
  assignmentId: Types.ObjectId;
  senderId: Types.ObjectId;
  senderRole: ChatSenderRole;
  clientMessageId: string;
  text: string;
  purgeAt: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export type ChatMessageDocument = HydratedDocument<ChatMessageAttrs>;

export const ChatMessageSchema = new Schema<ChatMessageAttrs>(
  {
    orderId: {
      type: Schema.Types.ObjectId,
      required: true,
    },
    assignmentId: {
      type: Schema.Types.ObjectId,
      required: true,
    },
    senderId: {
      type: Schema.Types.ObjectId,
      required: true,
    },
    senderRole: {
      type: String,
      required: true,
      enum: CHAT_SENDER_ROLES,
    },
    clientMessageId: {
      type: String,
      required: true,
      trim: true,
      minlength: 8,
      maxlength: 128,
      match: [/^[a-zA-Z0-9._:-]+$/, 'clientMessageId must contain 8-128 safe ASCII characters'],
    },
    text: {
      type: String,
      required: true,
      trim: true,
      minlength: CHAT_MIN_TEXT_LENGTH,
      maxlength: CHAT_MAX_TEXT_LENGTH,
    },
    purgeAt: {
      type: Date,
      default: null,
    },
  },
  {
    ...ROOT_SCHEMA_OPTIONS,
    collection: 'chatmessages',
  },
);

// Defense-in-depth append-only enforcement: chat messages are immutable once written (no edit/delete in v1.0).
const IMMUTABLE_CHAT_MESSAGE_OPERATIONS = [
  'updateOne',
  'updateMany',
  'findOneAndUpdate',
  'replaceOne',
  'deleteOne',
  'deleteMany',
  'findOneAndDelete',
] as const;

for (const op of IMMUTABLE_CHAT_MESSAGE_OPERATIONS) {
  ChatMessageSchema.pre(op, function () {
    throw new Error(`ChatMessage collection is append-only; "${op}" is forbidden.`);
  });
}

ChatMessageSchema.index(
  { assignmentId: 1, senderId: 1, clientMessageId: 1 },
  { name: 'chatmessages_assignment_sender_clientMsg_uq', unique: true },
);
ChatMessageSchema.index(
  { assignmentId: 1, createdAt: 1, _id: 1 },
  { name: 'chatmessages_assignment_created_idx' },
);
ChatMessageSchema.index({ orderId: 1, createdAt: 1 }, { name: 'chatmessages_order_created_idx' });

export const ChatMessageModel: Model<ChatMessageAttrs> =
  (mongoose.models['ChatMessage'] as Model<ChatMessageAttrs> | undefined) ??
  mongoose.model<ChatMessageAttrs>('ChatMessage', ChatMessageSchema, 'chatmessages');
