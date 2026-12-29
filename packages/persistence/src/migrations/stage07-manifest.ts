import type { mongo } from 'mongoose';
import type { Stage07CollectionName } from '@quickcart/contracts';
import type { MigrationManifestOptions } from './manifest.js';

export interface Stage07IndexDefinition {
  collection: Stage07CollectionName;
  name: string;
  key: Record<string, mongo.IndexDirection>;
  unique?: boolean;
  partialFilterExpression?: Record<string, unknown>;
}

export function getStage07IndexManifest(
  _options: MigrationManifestOptions = {},
): readonly Stage07IndexDefinition[] {
  return [
    // orders (DSS §10)
    {
      collection: 'orders',
      name: 'orders_orderNumber_uq',
      key: { orderNumber: 1 },
      unique: true,
    },
    {
      collection: 'orders',
      name: 'orders_customer_idempotencyKey_uq',
      key: { customerId: 1, idempotencyKey: 1 },
      unique: true,
    },
    {
      collection: 'orders',
      name: 'orders_customer_created_id_idx',
      key: { customerId: 1, createdAt: -1, _id: -1 },
    },
    {
      collection: 'orders',
      name: 'orders_status_created_id_idx',
      key: { orderStatus: 1, createdAt: -1, _id: -1 },
    },
    {
      collection: 'orders',
      name: 'orders_customer_status_created_idx',
      key: { customerId: 1, orderStatus: 1, createdAt: -1, _id: -1 },
    },
    {
      collection: 'orders',
      name: 'orders_customer_payment_created_idx',
      key: { customerId: 1, paymentStatus: 1, createdAt: -1, _id: -1 },
    },

    // orderstatushistories (DSS §11)
    {
      collection: 'orderstatushistories',
      name: 'orderstatushistories_operationKey_uq',
      key: { operationKey: 1 },
      unique: true,
    },
    {
      collection: 'orderstatushistories',
      name: 'orderstatushistories_order_occurred_idx',
      key: { orderId: 1, occurredAt: 1, _id: 1 },
    },

    // inventoryreservations (DSS §12)
    {
      collection: 'inventoryreservations',
      name: 'inventoryreservations_orderId_uq',
      key: { orderId: 1 },
      unique: true,
    },
    {
      collection: 'inventoryreservations',
      name: 'inventoryreservations_status_expires_idx',
      key: { status: 1, expiresAt: 1, _id: 1 },
    },
    {
      collection: 'inventoryreservations',
      name: 'inventoryreservations_customer_created_idx',
      key: { customerId: 1, createdAt: -1 },
    },

    // paymentattempts (DSS §13)
    {
      collection: 'paymentattempts',
      name: 'paymentattempts_order_idempotency_uq',
      key: { orderId: 1, idempotencyKey: 1 },
      unique: true,
    },
    {
      collection: 'paymentattempts',
      name: 'paymentattempts_order_created_idx',
      key: { orderId: 1, createdAt: -1 },
    },
    {
      collection: 'paymentattempts',
      name: 'paymentattempts_status_created_idx',
      key: { status: 1, createdAt: -1 },
    },
  ];
}
