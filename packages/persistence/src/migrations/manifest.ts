import type { mongo } from 'mongoose';
import type { Stage02CollectionName } from '@quickcart/contracts';

export interface Stage02IndexDefinition {
  collection: Stage02CollectionName;
  name: string;
  key: Record<string, mongo.IndexDirection>;
  unique?: boolean;
  partialFilterExpression?: Record<string, unknown>;
  expireAfterSeconds?: number;
  optionalRetentionTtl?: boolean;
}

export interface MigrationManifestOptions {
  /**
   * Stage 00 decision D-04 (retention policy) remains pending owner approval.
   * Keep false unless explicitly enabled after retention policy sign-off.
   */
  enableApprovedRetentionTtl?: boolean;
}

const CORE_STAGE_02_INDEXES: readonly Stage02IndexDefinition[] = [
  // DSS §9: storesettings
  {
    collection: 'storesettings',
    name: 'storesettings_storeKey_uq',
    key: { storeKey: 1 },
    unique: true,
  },

  // DSS §18: notifications
  {
    collection: 'notifications',
    name: 'notifications_user_event_type_uq',
    key: { userId: 1, eventId: 1, type: 1 },
    unique: true,
  },
  {
    collection: 'notifications',
    name: 'notifications_user_read_created_idx',
    key: { userId: 1, readAt: 1, createdAt: -1, _id: -1 },
  },
  {
    collection: 'notifications',
    name: 'notifications_user_created_idx',
    key: { userId: 1, createdAt: -1, _id: -1 },
  },

  // DSS §18 & §20: eventoutboxes
  {
    collection: 'eventoutboxes',
    name: 'eventoutboxes_eventId_uq',
    key: { eventId: 1 },
    unique: true,
  },
  {
    collection: 'eventoutboxes',
    name: 'eventoutboxes_aggregate_version_idx',
    key: { aggregateType: 1, aggregateId: 1, aggregateVersion: 1 },
  },
  {
    collection: 'eventoutboxes',
    name: 'eventoutboxes_status_nextAttempt_idx',
    key: { status: 1, nextAttemptAt: 1, _id: 1 },
  },
  {
    collection: 'eventoutboxes',
    name: 'eventoutboxes_status_leaseUntil_idx',
    key: { status: 1, leaseUntil: 1 },
  },

  // DSS §19: auditlogs
  {
    collection: 'auditlogs',
    name: 'auditlogs_operationKey_uq',
    key: { operationKey: 1 },
    unique: true,
  },
  {
    collection: 'auditlogs',
    name: 'auditlogs_entity_occurredAt_idx',
    key: { entityType: 1, entityId: 1, occurredAt: -1 },
  },
  {
    collection: 'auditlogs',
    name: 'auditlogs_actor_occurredAt_idx',
    key: { actorId: 1, occurredAt: -1 },
  },
  {
    collection: 'auditlogs',
    name: 'auditlogs_occurredAt_id_idx',
    key: { occurredAt: -1, _id: -1 },
  },

  // DSS §19 & §20: operationjobs
  {
    collection: 'operationjobs',
    name: 'operationjobs_operationKey_uq',
    key: { operationKey: 1 },
    unique: true,
  },
  {
    collection: 'operationjobs',
    name: 'operationjobs_status_nextAttempt_idx',
    key: { status: 1, nextAttemptAt: 1, _id: 1 },
  },
  {
    collection: 'operationjobs',
    name: 'operationjobs_status_leaseUntil_idx',
    key: { status: 1, leaseUntil: 1 },
  },
];

const OPTIONAL_APPROVED_TTL_INDEXES: readonly Stage02IndexDefinition[] = [
  {
    collection: 'notifications',
    name: 'notifications_purgeAt_ttl',
    key: { purgeAt: 1 },
    expireAfterSeconds: 0,
    partialFilterExpression: { purgeAt: { $type: 'date' } },
    optionalRetentionTtl: true,
  },
  {
    collection: 'eventoutboxes',
    name: 'eventoutboxes_terminal_purgeAt_ttl',
    key: { purgeAt: 1 },
    expireAfterSeconds: 0,
    partialFilterExpression: {
      status: { $in: ['Completed', 'DeadLetter'] },
      purgeAt: { $type: 'date' },
    },
    optionalRetentionTtl: true,
  },
  {
    collection: 'operationjobs',
    name: 'operationjobs_terminal_purgeAt_ttl',
    key: { purgeAt: 1 },
    expireAfterSeconds: 0,
    partialFilterExpression: {
      status: { $in: ['Completed', 'DeadLetter'] },
      purgeAt: { $type: 'date' },
    },
    optionalRetentionTtl: true,
  },
];

export function getStage02IndexManifest(
  options: MigrationManifestOptions = {},
): readonly Stage02IndexDefinition[] {
  if (options.enableApprovedRetentionTtl) {
    return [...CORE_STAGE_02_INDEXES, ...OPTIONAL_APPROVED_TTL_INDEXES];
  }
  return CORE_STAGE_02_INDEXES;
}
