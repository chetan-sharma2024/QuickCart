import mongoose, { Schema, type HydratedDocument, type Model, type Types } from 'mongoose';
import { NOTIFICATION_RESOURCE_TYPES, type NotificationResourceType } from '@quickcart/contracts';
import { ROOT_SCHEMA_OPTIONS } from '../options.js';

export interface NotificationAttrs {
  userId: Types.ObjectId;
  type: string;
  title: string;
  body: string;
  resourceType?: NotificationResourceType;
  resourceId?: Types.ObjectId;
  eventId: string;
  readAt: Date | null;
  purgeAt: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export type NotificationDocument = HydratedDocument<NotificationAttrs>;

export const NotificationSchema = new Schema<NotificationAttrs>(
  {
    userId: {
      type: Schema.Types.ObjectId,
      required: true,
    },
    type: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 64,
    },
    title: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: 120,
    },
    body: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: 500,
    },
    resourceType: {
      type: String,
      enum: NOTIFICATION_RESOURCE_TYPES,
      required: false,
    },
    resourceId: {
      type: Schema.Types.ObjectId,
      required: false,
    },
    eventId: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: 128,
    },
    readAt: {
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
    collection: 'notifications',
  },
);

NotificationSchema.pre('validate', function () {
  const hasType = this.resourceType !== undefined;
  const hasId = this.resourceId !== undefined;
  if (hasType !== hasId) {
    this.invalidate(
      'resourceType',
      'resourceType and resourceId must either both be provided or both omitted',
    );
  }
});

NotificationSchema.index(
  { userId: 1, eventId: 1, type: 1 },
  { name: 'notifications_user_event_type_uq', unique: true },
);
NotificationSchema.index(
  { userId: 1, readAt: 1, createdAt: -1, _id: -1 },
  { name: 'notifications_user_read_created_idx' },
);
NotificationSchema.index(
  { userId: 1, createdAt: -1, _id: -1 },
  { name: 'notifications_user_created_idx' },
);

export const NotificationModel: Model<NotificationAttrs> =
  (mongoose.models['Notification'] as Model<NotificationAttrs> | undefined) ??
  mongoose.model<NotificationAttrs>('Notification', NotificationSchema, 'notifications');
