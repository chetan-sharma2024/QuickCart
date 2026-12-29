import type { mongo } from 'mongoose';
import type { Stage03CollectionName } from '@quickcart/contracts';
import type { MigrationManifestOptions } from './manifest.js';

export interface Stage03IndexDefinition {
  collection: Stage03CollectionName;
  name: string;
  key: Record<string, mongo.IndexDirection>;
  unique?: boolean;
  partialFilterExpression?: Record<string, unknown>;
  expireAfterSeconds?: number;
  optionalRetentionTtl?: boolean;
}

const CORE_STAGE_03_INDEXES: readonly Stage03IndexDefinition[] = [
  // DSS §5: users
  {
    collection: 'users',
    name: 'users_normalizedEmail_uq',
    key: { normalizedEmail: 1 },
    unique: true,
  },
  {
    collection: 'users',
    name: 'users_courier_eligibility_idx',
    key: { role: 1, status: 1, isAvailable: 1, activeOrderId: 1, lastSeenAt: -1 },
  },
  {
    collection: 'users',
    name: 'users_admin_list_idx',
    key: { role: 1, status: 1, createdAt: -1, _id: -1 },
  },
  {
    collection: 'users',
    name: 'users_createdAt_id_idx',
    key: { createdAt: -1, _id: -1 },
  },

  // DSS §6: accountlinks
  {
    collection: 'accountlinks',
    name: 'accountlinks_provider_subject_uq',
    key: { provider: 1, providerSubject: 1 },
    unique: true,
  },
  {
    collection: 'accountlinks',
    name: 'accountlinks_user_provider_uq',
    key: { userId: 1, provider: 1 },
    unique: true,
  },

  // DSS §6: accounttokens
  {
    collection: 'accounttokens',
    name: 'accounttokens_tokenDigest_uq',
    key: { tokenDigest: 1 },
    unique: true,
  },
  {
    collection: 'accounttokens',
    name: 'accounttokens_user_purpose_created_idx',
    key: { userId: 1, purpose: 1, createdAt: -1 },
  },

  // DSS §6: usersessions
  {
    collection: 'usersessions',
    name: 'usersessions_sessionId_uq',
    key: { sessionId: 1 },
    unique: true,
  },
  {
    collection: 'usersessions',
    name: 'usersessions_user_revokedAt_idx',
    key: { userId: 1, revokedAt: 1 },
  },
];

const OPTIONAL_STAGE_03_TTL_INDEXES: readonly Stage03IndexDefinition[] = [
  {
    collection: 'accounttokens',
    name: 'accounttokens_purgeAt_ttl',
    key: { purgeAt: 1 },
    expireAfterSeconds: 0,
    partialFilterExpression: { purgeAt: { $type: 'date' } },
    optionalRetentionTtl: true,
  },
  {
    collection: 'usersessions',
    name: 'usersessions_purgeAt_ttl',
    key: { purgeAt: 1 },
    expireAfterSeconds: 0,
    partialFilterExpression: { purgeAt: { $type: 'date' } },
    optionalRetentionTtl: true,
  },
];

export function getStage03IndexManifest(
  options: MigrationManifestOptions = {},
): readonly Stage03IndexDefinition[] {
  if (options.enableApprovedRetentionTtl) {
    return [...CORE_STAGE_03_INDEXES, ...OPTIONAL_STAGE_03_TTL_INDEXES];
  }
  return CORE_STAGE_03_INDEXES;
}
