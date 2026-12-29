import type { mongo } from 'mongoose';
import type { Stage12CollectionName } from '@quickcart/contracts';
import type { MigrationManifestOptions } from './manifest.js';

export type Stage12ManagedCollectionName = Stage12CollectionName | 'deliveryassignments';

export interface Stage12IndexDefinition {
  collection: Stage12ManagedCollectionName;
  name: string;
  key: Record<string, mongo.IndexDirection>;
  unique?: boolean;
  partialFilterExpression?: Record<string, unknown>;
}

export function getStage12IndexManifest(
  _options: MigrationManifestOptions = {},
): Stage12IndexDefinition[] {
  return [
    {
      collection: 'deliveryotps',
      name: 'deliveryotps_assignmentId_uq',
      key: { assignmentId: 1 },
      unique: true,
    },
    {
      collection: 'deliveryotps',
      name: 'deliveryotps_orderId_idx',
      key: { orderId: 1 },
    },
    {
      collection: 'deliveryotps',
      name: 'deliveryotps_expiresAt_idx',
      key: { expiresAt: 1 },
    },
    {
      collection: 'deliveryassignments',
      name: 'deliveryassignments_custody_status_failedAt_idx',
      key: { custodyStatus: 1, status: 1, failedAt: -1 },
    },
  ];
}
