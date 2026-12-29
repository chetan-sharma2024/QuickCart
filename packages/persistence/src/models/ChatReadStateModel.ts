import mongoose, { Schema, type HydratedDocument, type Model, type Types } from 'mongoose';
import { ROOT_SCHEMA_OPTIONS } from '../options.js';

export interface ChatReadStateAttrs {
  assignmentId: Types.ObjectId;
  userId: Types.ObjectId;
  lastReadMessageId: Types.ObjectId | null;
  lastReadMessageAt: Date | null;
  purgeAt: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export type ChatReadStateDocument = HydratedDocument<ChatReadStateAttrs>;

export const ChatReadStateSchema = new Schema<ChatReadStateAttrs>(
  {
    assignmentId: {
      type: Schema.Types.ObjectId,
      required: true,
    },
    userId: {
      type: Schema.Types.ObjectId,
      required: true,
    },
    lastReadMessageId: {
      type: Schema.Types.ObjectId,
      default: null,
    },
    lastReadMessageAt: {
      type: Date,
      default: null,
    },
    purgeAt: {
      type: Date,
      default: null,
    },
  },
  {
    ...ROOT_SCHEMA_OPTIONS,
    collection: 'chatreadstates',
  },
);

ChatReadStateSchema.index(
  { assignmentId: 1, userId: 1 },
  { name: 'chatreadstates_assignment_user_uq', unique: true },
);
ChatReadStateSchema.index(
  { userId: 1, updatedAt: -1 },
  { name: 'chatreadstates_user_updated_idx' },
);

export const ChatReadStateModel: Model<ChatReadStateAttrs> =
  (mongoose.models['ChatReadState'] as Model<ChatReadStateAttrs> | undefined) ??
  mongoose.model<ChatReadStateAttrs>('ChatReadState', ChatReadStateSchema, 'chatreadstates');
