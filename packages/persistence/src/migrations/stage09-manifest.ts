import type { mongo } from 'mongoose';
import type { Stage07CollectionName } from '@quickcart/contracts';
import type { MigrationManifestOptions } from './manifest.js';

export type Stage09ManagedCollectionName = Extract<Stage07CollectionName, 'orders'>;

export interface Stage09IndexDefinition {
  collection: Stage09ManagedCollectionName;
  name: string;
  key: Record<string, mongo.IndexDirection>;
  unique?: boolean;
  partialFilterExpression?: Record<string, unknown>;
}

export function getStage09IndexManifest(
  _options: MigrationManifestOptions = {},
): readonly Stage09IndexDefinition[] {
  return [
    {
      collection: 'orders',
      name: 'orders_created_id_idx',
      key: { createdAt: -1, _id: -1 },
    },
    {
      collection: 'orders',
      name: 'orders_paymentStatus_created_idx',
      key: { paymentStatus: 1, createdAt: -1, _id: -1 },
    },
    {
      collection: 'orders',
      name: 'orders_deliveryPartner_status_created_idx',
      key: { deliveryPartnerId: 1, orderStatus: 1, createdAt: -1, _id: -1 },
    },
  ];
}
