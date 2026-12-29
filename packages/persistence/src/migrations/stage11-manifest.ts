import type { mongo } from 'mongoose';
import type { Stage11CollectionName } from '@quickcart/contracts';
import type { MigrationManifestOptions } from './manifest.js';

export interface Stage11IndexDefinition {
  collection: Stage11CollectionName;
  name: string;
  key: Record<string, mongo.IndexDirection>;
  unique?: boolean;
  partialFilterExpression?: Record<string, unknown>;
}

export function getStage11IndexManifest(
  _options: MigrationManifestOptions = {},
): Stage11IndexDefinition[] {
  return [
    {
      collection: 'deliveryassignments',
      name: 'deliveryassignments_order_attempt_uq',
      key: { orderId: 1, attemptNumber: 1 },
      unique: true,
    },
    {
      collection: 'deliveryassignments',
      name: 'deliveryassignments_order_active_uq',
      key: { orderId: 1, isActive: 1 },
      unique: true,
      partialFilterExpression: { isActive: true },
    },
    {
      collection: 'deliveryassignments',
      name: 'deliveryassignments_status_expiresAt_idx',
      key: { status: 1, expiresAt: 1, _id: 1 },
    },
    {
      collection: 'deliveryassignments',
      name: 'deliveryassignments_assignedTo_status_completed_idx',
      key: { assignedTo: 1, status: 1, completedAt: -1 },
    },
    {
      collection: 'deliveryassignments',
      name: 'deliveryassignments_assignedTo_created_idx',
      key: { assignedTo: 1, createdAt: -1 },
    },
    {
      collection: 'assignmentdeclines',
      name: 'assignmentdeclines_assignment_courier_uq',
      key: { assignmentId: 1, courierId: 1 },
      unique: true,
    },
    {
      collection: 'assignmentdeclines',
      name: 'assignmentdeclines_courier_declinedAt_idx',
      key: { courierId: 1, declinedAt: -1 },
    },
  ];
}
