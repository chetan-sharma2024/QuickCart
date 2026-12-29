import type { mongo } from 'mongoose';
import type { ImplementedCollectionName } from '@quickcart/contracts';
import type { MigrationManifestOptions } from './manifest.js';

export type Stage16ManagedCollectionName = Extract<
  ImplementedCollectionName,
  'auditlogs' | 'operationjobs' | 'eventoutboxes' | 'webhookevents'
>;

export interface Stage16IndexDefinition {
  collection: Stage16ManagedCollectionName;
  name: string;
  key: Record<string, mongo.IndexDirection>;
  unique?: boolean;
  partialFilterExpression?: Record<string, unknown>;
}

/**
 * Additive Stage 16 operational audit & recovery indexes across existing collections.
 * Preserves the 23-collection DSS v1.1 architecture and keeps baseline TTL decisions intact.
 */
export function getStage16IndexManifest(
  _options: MigrationManifestOptions = {},
): readonly Stage16IndexDefinition[] {
  return [
    {
      collection: 'auditlogs',
      name: 'auditlogs_action_occurredAt_idx',
      key: { action: 1, occurredAt: -1, _id: -1 },
    },
    {
      collection: 'auditlogs',
      name: 'auditlogs_entityType_occurredAt_idx',
      key: { entityType: 1, occurredAt: -1, _id: -1 },
    },
    {
      collection: 'operationjobs',
      name: 'operationjobs_status_updatedAt_idx',
      key: { status: 1, updatedAt: -1, _id: -1 },
    },
    {
      collection: 'eventoutboxes',
      name: 'eventoutboxes_status_updatedAt_idx',
      key: { status: 1, updatedAt: -1, _id: -1 },
    },
    {
      collection: 'webhookevents',
      name: 'webhookevents_status_receivedAt_idx',
      key: { status: 1, receivedAt: -1, _id: -1 },
    },
  ];
}
