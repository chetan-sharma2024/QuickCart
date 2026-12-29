import type { mongo } from 'mongoose';
import type { Stage13CollectionName } from '@quickcart/contracts';
import type { MigrationManifestOptions } from './manifest.js';

export interface Stage13IndexDefinition {
  collection: Stage13CollectionName;
  name: string;
  key: Record<string, mongo.IndexDirection>;
  unique?: boolean;
  partialFilterExpression?: Record<string, unknown>;
  expireAfterSeconds?: number;
  optionalRetentionTtl?: boolean;
}

const CORE_STAGE_13_INDEXES: readonly Stage13IndexDefinition[] = [
  {
    collection: 'chatmessages',
    name: 'chatmessages_assignment_sender_clientMsg_uq',
    key: { assignmentId: 1, senderId: 1, clientMessageId: 1 },
    unique: true,
  },
  {
    collection: 'chatmessages',
    name: 'chatmessages_assignment_created_idx',
    key: { assignmentId: 1, createdAt: 1, _id: 1 },
  },
  {
    collection: 'chatmessages',
    name: 'chatmessages_order_created_idx',
    key: { orderId: 1, createdAt: 1 },
  },
  {
    collection: 'chatreadstates',
    name: 'chatreadstates_assignment_user_uq',
    key: { assignmentId: 1, userId: 1 },
    unique: true,
  },
  {
    collection: 'chatreadstates',
    name: 'chatreadstates_user_updated_idx',
    key: { userId: 1, updatedAt: -1 },
  },
];

const OPTIONAL_STAGE_13_RETENTION_TTL_INDEXES: readonly Stage13IndexDefinition[] = [
  {
    collection: 'chatmessages',
    name: 'chatmessages_purgeAt_ttl',
    key: { purgeAt: 1 },
    expireAfterSeconds: 0,
    partialFilterExpression: { purgeAt: { $type: 'date' } },
    optionalRetentionTtl: true,
  },
  {
    collection: 'chatreadstates',
    name: 'chatreadstates_purgeAt_ttl',
    key: { purgeAt: 1 },
    expireAfterSeconds: 0,
    partialFilterExpression: { purgeAt: { $type: 'date' } },
    optionalRetentionTtl: true,
  },
];

export function getStage13IndexManifest(
  options: MigrationManifestOptions = {},
): readonly Stage13IndexDefinition[] {
  if (options.enableApprovedRetentionTtl) {
    return [...CORE_STAGE_13_INDEXES, ...OPTIONAL_STAGE_13_RETENTION_TTL_INDEXES];
  }
  return CORE_STAGE_13_INDEXES;
}
