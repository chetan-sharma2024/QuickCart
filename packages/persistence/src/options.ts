import type { ConnectOptions, SchemaOptions } from 'mongoose';

/**
 * Canonical Mongoose root schema policy options (DSS-QC-001 v1.1 §3).
 *
 * Stage 01 defines policy constants only — collections, schemas, and index
 * migrations belong strictly to Stage 02.
 */
export const ROOT_SCHEMA_OPTIONS = {
  timestamps: true,
  strict: 'throw',
  autoIndex: false,
  versionKey: false,
} as const satisfies SchemaOptions;

export const SUBDOCUMENT_SCHEMA_OPTIONS = {
  _id: false,
} as const satisfies SchemaOptions;

export const DEFAULT_MONGO_CONNECT_OPTIONS = {
  autoIndex: false,
  maxPoolSize: 10,
  minPoolSize: 0,
  serverSelectionTimeoutMS: 2000,
  connectTimeoutMS: 2000,
  socketTimeoutMS: 4000,
} as const satisfies ConnectOptions;
