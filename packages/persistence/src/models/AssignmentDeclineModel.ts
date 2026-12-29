import mongoose, { Schema, type HydratedDocument, type Model, type Types } from 'mongoose';
import { ROOT_SCHEMA_OPTIONS } from '../options.js';

export interface AssignmentDeclineAttrs {
  assignmentId: Types.ObjectId;
  courierId: Types.ObjectId;
  declinedAt: Date;
  createdAt?: Date;
  updatedAt?: Date;
}

export type AssignmentDeclineDocument = HydratedDocument<AssignmentDeclineAttrs>;

export const AssignmentDeclineSchema = new Schema<AssignmentDeclineAttrs>(
  {
    assignmentId: { type: Schema.Types.ObjectId, required: true },
    courierId: { type: Schema.Types.ObjectId, required: true },
    declinedAt: { type: Date, required: true, default: () => new Date() },
  },
  {
    ...ROOT_SCHEMA_OPTIONS,
    collection: 'assignmentdeclines',
  },
);

AssignmentDeclineSchema.index(
  { assignmentId: 1, courierId: 1 },
  { name: 'assignmentdeclines_assignment_courier_uq', unique: true },
);
AssignmentDeclineSchema.index(
  { courierId: 1, declinedAt: -1 },
  { name: 'assignmentdeclines_courier_declinedAt_idx' },
);

export const AssignmentDeclineModel: Model<AssignmentDeclineAttrs> =
  (mongoose.models['AssignmentDecline'] as Model<AssignmentDeclineAttrs> | undefined) ??
  mongoose.model<AssignmentDeclineAttrs>(
    'AssignmentDecline',
    AssignmentDeclineSchema,
    'assignmentdeclines',
  );
