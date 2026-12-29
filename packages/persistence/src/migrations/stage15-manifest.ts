import type { mongo } from 'mongoose';
import type { ImplementedCollectionName } from '@quickcart/contracts';
import type { MigrationManifestOptions } from './manifest.js';

export type Stage15ManagedCollectionName = Extract<
  ImplementedCollectionName,
  'orders' | 'paymentattempts' | 'refunds' | 'deliveryassignments' | 'groceryitems'
>;

export interface Stage15IndexDefinition {
  collection: Stage15ManagedCollectionName;
  name: string;
  key: Record<string, mongo.IndexDirection>;
  unique?: boolean;
  partialFilterExpression?: Record<string, unknown>;
}

/**
 * Additive Stage 15 reporting and low-stock operational indexes across existing collections.
 * Baseline Stage 02 notification indexes remain managed in `manifest.ts`.
 */
export function getStage15IndexManifest(
  _options: MigrationManifestOptions = {},
): readonly Stage15IndexDefinition[] {
  return [
    {
      collection: 'orders',
      name: 'orders_status_deliveredAt_idx',
      key: { orderStatus: 1, deliveredAt: 1 },
    },
    {
      collection: 'paymentattempts',
      name: 'paymentattempts_method_status_paidAt_idx',
      key: { method: 1, status: 1, paidAt: 1 },
    },
    {
      collection: 'paymentattempts',
      name: 'paymentattempts_method_status_collectedAt_idx',
      key: { method: 1, status: 1, collectionConfirmedAt: 1 },
    },
    {
      collection: 'refunds',
      name: 'refunds_status_refundedAt_idx',
      key: { status: 1, refundedAt: 1 },
    },
    {
      collection: 'deliveryassignments',
      name: 'deliveryassignments_status_completedAt_idx',
      key: { status: 1, completedAt: 1, _id: 1 },
    },
    {
      collection: 'groceryitems',
      name: 'groceryitems_active_onHand_idx',
      key: { isActive: 1, onHand: 1, _id: 1 },
    },
  ];
}
