import type { mongo } from 'mongoose';
import type { Stage07CollectionName, Stage08CollectionName } from '@quickcart/contracts';
import type { MigrationManifestOptions } from './manifest.js';

export type Stage08ManagedCollectionName =
  Stage08CollectionName | Extract<Stage07CollectionName, 'paymentattempts'>;

export interface Stage08IndexDefinition {
  collection: Stage08ManagedCollectionName;
  name: string;
  key: Record<string, mongo.IndexDirection>;
  unique?: boolean;
  partialFilterExpression?: Record<string, unknown>;
  expireAfterSeconds?: number;
  optionalRetentionTtl?: boolean;
}

export function getStage08IndexManifest(
  options: MigrationManifestOptions = {},
): readonly Stage08IndexDefinition[] {
  const base: Stage08IndexDefinition[] = [
    // paymentattempts Stage 08 concurrency/provider indexes (DSS §§12, 21, 23)
    {
      collection: 'paymentattempts',
      name: 'paymentattempts_order_attemptNumber_uq',
      key: { orderId: 1, attemptNumber: 1 },
      unique: true,
      partialFilterExpression: { attemptNumber: { $type: 'number' } },
    },
    {
      collection: 'paymentattempts',
      name: 'paymentattempts_order_primary_uq',
      key: { orderId: 1, isPrimary: 1 },
      unique: true,
      partialFilterExpression: { isPrimary: true },
    },
    {
      collection: 'paymentattempts',
      name: 'paymentattempts_providerIdempotencyKey_uq',
      key: { providerIdempotencyKey: 1 },
      unique: true,
      partialFilterExpression: { providerIdempotencyKey: { $type: 'string' } },
    },
    {
      collection: 'paymentattempts',
      name: 'paymentattempts_stripeSessionId_uq',
      key: { stripeSessionId: 1 },
      unique: true,
      partialFilterExpression: { stripeSessionId: { $type: 'string' } },
    },
    {
      collection: 'paymentattempts',
      name: 'paymentattempts_stripePaymentIntentId_uq',
      key: { stripePaymentIntentId: 1 },
      unique: true,
      partialFilterExpression: { stripePaymentIntentId: { $type: 'string' } },
    },
    {
      collection: 'paymentattempts',
      name: 'paymentattempts_stripeChargeId_uq',
      key: { stripeChargeId: 1 },
      unique: true,
      partialFilterExpression: { stripeChargeId: { $type: 'string' } },
    },
    {
      collection: 'paymentattempts',
      name: 'paymentattempts_method_created_idx',
      key: { method: 1, createdAt: -1, _id: -1 },
    },

    // refunds (DSS §§13, 21, 23)
    {
      collection: 'refunds',
      name: 'refunds_paymentAttemptId_uq',
      key: { paymentAttemptId: 1 },
      unique: true,
    },
    {
      collection: 'refunds',
      name: 'refunds_providerIdempotencyKey_uq',
      key: { providerIdempotencyKey: 1 },
      unique: true,
    },
    {
      collection: 'refunds',
      name: 'refunds_stripeRefundId_uq',
      key: { stripeRefundId: 1 },
      unique: true,
      partialFilterExpression: { stripeRefundId: { $type: 'string' } },
    },
    {
      collection: 'refunds',
      name: 'refunds_order_created_idx',
      key: { orderId: 1, createdAt: -1, _id: -1 },
    },
    {
      collection: 'refunds',
      name: 'refunds_status_created_idx',
      key: { status: 1, createdAt: -1, _id: -1 },
    },
    {
      collection: 'refunds',
      name: 'refunds_reasonType_created_idx',
      key: { reasonType: 1, createdAt: -1, _id: -1 },
    },

    // webhookevents (DSS §§13, 20)
    {
      collection: 'webhookevents',
      name: 'webhookevents_provider_eventId_uq',
      key: { provider: 1, providerEventId: 1 },
      unique: true,
    },
    {
      collection: 'webhookevents',
      name: 'webhookevents_status_nextAttempt_idx',
      key: { status: 1, nextAttemptAt: 1, _id: 1 },
    },
    {
      collection: 'webhookevents',
      name: 'webhookevents_leaseUntil_idx',
      key: { status: 1, leaseUntil: 1 },
    },
    {
      collection: 'webhookevents',
      name: 'webhookevents_objectId_idx',
      key: { objectId: 1, receivedAt: -1 },
    },
  ];

  if (options.enableApprovedRetentionTtl) {
    base.push({
      collection: 'webhookevents',
      name: 'webhookevents_purgeAt_ttl',
      key: { purgeAt: 1 },
      expireAfterSeconds: 0,
      optionalRetentionTtl: true,
      partialFilterExpression: { purgeAt: { $type: 'date' } },
    });
  }

  return base;
}
