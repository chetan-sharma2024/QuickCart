import { z } from 'zod';
import {
  EnvironmentSchema,
  LogLevelSchema,
  type DeploymentEnvironment,
  type LogLevel,
} from './enums.js';

const MONGO_URI_REGEX = /^mongodb(\+srv)?:\/\/.+/i;
const LOCAL_DB_HOST_REGEX = /(?:^|[@/,])(localhost|127\.0\.0\.1|::1)(?:[:/?]|$)/i;
const TEST_OR_LOCAL_DB_NAME_REGEX =
  /\/[^/?]*(?:_test|_local|quickcart_test|quickcart_local)(?:\?|$)/i;
const PROD_DB_NAME_REGEX = /\/[^/?]*(?:_prod|_production|quickcart_prod)(?:\?|$)/i;

function isLoopbackUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return (
      parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === '[::1]'
    );
  } catch {
    return false;
  }
}

function isHttpsUrl(rawUrl: string): boolean {
  try {
    return new URL(rawUrl).protocol === 'https:';
  } catch {
    return false;
  }
}

function normalizeOptionalString(val: unknown): string | undefined {
  if (typeof val !== 'string') {
    return undefined;
  }
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function normalizeOptionalBoolean(val: unknown): unknown {
  if (typeof val === 'boolean') {
    return val;
  }
  const normalized = normalizeOptionalString(val);
  if (!normalized) {
    return undefined;
  }
  if (normalized === 'true') {
    return true;
  }
  if (normalized === 'false') {
    return false;
  }
  return val;
}

function normalizeEnvironmentValue(val: unknown): unknown {
  const normalized = normalizeOptionalString(val);
  if (!normalized) {
    return undefined;
  }
  if (normalized === 'development' || normalized === 'dev') {
    return 'local';
  }
  return normalized;
}

export interface EnvValidationOptions {
  requireDatabaseUri?: boolean;
}

const BaseRuntimeEnvSchema = z.object({
  ENVIRONMENT: z.preprocess(normalizeEnvironmentValue, EnvironmentSchema.default('local')),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: LogLevelSchema.default('info'),
  MONGODB_URI: z.preprocess(
    normalizeOptionalString,
    z
      .string()
      .regex(MONGO_URI_REGEX, 'MONGODB_URI must use a valid standard or SRV MongoDB URI scheme')
      .optional(),
  ),
  ACCOUNT_TOKEN_HMAC_KEY: z.preprocess(
    normalizeOptionalString,
    z.string().min(16, 'ACCOUNT_TOKEN_HMAC_KEY must be at least 16 characters').optional(),
  ),
  ACCOUNT_MESSAGE_ENCRYPTION_KEY: z.preprocess(
    normalizeOptionalString,
    z
      .string()
      .min(32, 'ACCOUNT_MESSAGE_ENCRYPTION_KEY must be at least 32 characters (hex or base64)')
      .optional(),
  ),
  EMAIL_PROVIDER_KEY: z.preprocess(normalizeOptionalString, z.string().min(1).optional()),
  EMAIL_FROM: z.preprocess(
    normalizeOptionalString,
    z.string().min(3).max(200).default('QuickCart <no-reply@quickcart.local>'),
  ),
  SMS_PROVIDER_KEY: z.preprocess(normalizeOptionalString, z.string().min(1).optional()),
  AUTH_BCRYPT_COST: z.coerce.number().int().min(4).max(14).default(10),
  AUTH_SESSION_MAX_AGE_SECONDS: z.coerce.number().int().min(300).max(2_592_000).default(604_800),
  AUTH_HEARTBEAT_CUTOFF_SECONDS: z.coerce.number().int().min(15).max(3600).default(90),
  EMAIL_VERIFY_TTL_MINUTES: z.coerce.number().int().min(5).max(10_080).default(1440),
  PASSWORD_RESET_TTL_MINUTES: z.coerce.number().int().min(5).max(1440).default(30),
  STAFF_INVITE_TTL_HOURS: z.coerce.number().int().min(1).max(336).default(72),
  OTP_TTL_MINUTES: z.coerce.number().int().min(1).max(120).default(30),
  OTP_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(20).default(5),
  OTP_RESEND_COOLDOWN_SECONDS: z.coerce.number().int().min(10).max(3600).default(60),
  CLOUDINARY_CLOUD_NAME: z.preprocess(
    normalizeOptionalString,
    z
      .string()
      .regex(/^[a-zA-Z0-9_-]{1,100}$/, 'CLOUDINARY_CLOUD_NAME contains unsupported characters')
      .optional(),
  ),
  CLOUDINARY_API_KEY: z.preprocess(normalizeOptionalString, z.string().min(1).max(128).optional()),
  CLOUDINARY_API_SECRET: z.preprocess(
    normalizeOptionalString,
    z.string().min(1).max(256).optional(),
  ),
  CLOUDINARY_UPLOAD_FOLDER: z.preprocess(
    normalizeOptionalString,
    z
      .string()
      .regex(/^[a-zA-Z0-9_-]{1,64}$/, 'CLOUDINARY_UPLOAD_FOLDER contains unsupported characters')
      .default('quickcart'),
  ),
  MEDIA_MAX_UPLOAD_BYTES: z.coerce.number().int().min(102_400).max(10_485_760).default(5_242_880),
  CHECKOUT_QUOTE_TTL_SECONDS: z.coerce.number().int().min(30).max(3600).default(300),
  STRIPE_SECRET_KEY: z.preprocess(normalizeOptionalString, z.string().min(1).optional()),
  STRIPE_API_VERSION: z.preprocess(
    normalizeOptionalString,
    z.string().min(4).max(64).default('2026-11-18.endive'),
  ),
  OTP_ENCRYPTION_KEY: z.preprocess(
    normalizeOptionalString,
    z
      .string()
      .min(32, 'OTP_ENCRYPTION_KEY must be at least 32 characters (hex or base64)')
      .optional(),
  ),
  OTP_ENCRYPTION_KEY_ID: z.preprocess(
    normalizeOptionalString,
    z
      .string()
      .regex(/^[a-zA-Z0-9._-]{1,32}$/, 'OTP_ENCRYPTION_KEY_ID contains unsupported characters')
      .default('enc-v1'),
  ),
  OTP_PREVIOUS_ENCRYPTION_KEY: z.preprocess(
    normalizeOptionalString,
    z
      .string()
      .min(32, 'OTP_PREVIOUS_ENCRYPTION_KEY must be at least 32 characters (hex or base64)')
      .optional(),
  ),
  OTP_PREVIOUS_ENCRYPTION_KEY_ID: z.preprocess(
    normalizeOptionalString,
    z
      .string()
      .regex(
        /^[a-zA-Z0-9._-]{1,32}$/,
        'OTP_PREVIOUS_ENCRYPTION_KEY_ID contains unsupported characters',
      )
      .optional(),
  ),
  OTP_HMAC_KEY: z.preprocess(
    normalizeOptionalString,
    z.string().min(32, 'OTP_HMAC_KEY must be at least 32 characters').optional(),
  ),
  OTP_HMAC_KEY_ID: z.preprocess(
    normalizeOptionalString,
    z
      .string()
      .regex(/^[a-zA-Z0-9._-]{1,32}$/, 'OTP_HMAC_KEY_ID contains unsupported characters')
      .default('hmac-v1'),
  ),
  OTP_PREVIOUS_HMAC_KEY: z.preprocess(
    normalizeOptionalString,
    z.string().min(32, 'OTP_PREVIOUS_HMAC_KEY must be at least 32 characters').optional(),
  ),
  OTP_PREVIOUS_HMAC_KEY_ID: z.preprocess(
    normalizeOptionalString,
    z
      .string()
      .regex(/^[a-zA-Z0-9._-]{1,32}$/, 'OTP_PREVIOUS_HMAC_KEY_ID contains unsupported characters')
      .optional(),
  ),
  OTP_MAX_TOTAL_FAILED_ATTEMPTS: z.coerce.number().int().min(5).max(100).default(15),
  OTP_MAX_REGENERATIONS: z.coerce.number().int().min(1).max(20).default(3),
  GPS_MAX_ACCURACY_METERS: z.coerce.number().min(10).max(1000).default(150),
  GPS_MAX_FUTURE_SKEW_SECONDS: z.coerce.number().int().min(1).max(120).default(15),
  GPS_MAX_AGE_SECONDS: z.coerce.number().int().min(5).max(300).default(60),
  GPS_MIN_RATE_LIMIT_MS: z.coerce.number().int().min(200).max(10_000).default(1_000),
  GPS_MIN_DISTANCE_METERS: z.coerce.number().min(1).max(250).default(25),
  GPS_TARGET_INTERVAL_MS: z.coerce.number().int().min(1_000).max(30_000).default(5_000),
  GPS_STALE_CHECK_INTERVAL_MS: z.coerce.number().int().min(1_000).max(60_000).default(5_000),
  CHAT_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(90),
  CHAT_RATE_LIMIT_MAX_MESSAGES: z.coerce.number().int().min(1).max(120).default(20),
  CHAT_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1_000).max(60_000).default(10_000),
  STRIPE_LIVE_MODE_APPROVED: z.preprocess(normalizeOptionalBoolean, z.boolean().default(false)),
  RETENTION_CLEANUP_ENABLED: z.preprocess(normalizeOptionalBoolean, z.boolean().default(false)),
  D04_RETENTION_POLICY_APPROVED: z.preprocess(normalizeOptionalBoolean, z.boolean().default(false)),
  ERROR_REPORTING_DSN: z.preprocess(
    normalizeOptionalString,
    z.url('ERROR_REPORTING_DSN must be a valid URL').optional(),
  ),
  OTEL_EXPORTER_OTLP_ENDPOINT: z.preprocess(
    normalizeOptionalString,
    z.url('OTEL_EXPORTER_OTLP_ENDPOINT must be a valid URL').optional(),
  ),
});

const WebEnvObjectSchema = BaseRuntimeEnvSchema.extend({
  APP_ORIGIN: z.preprocess(
    normalizeOptionalString,
    z.url('APP_ORIGIN must be a valid URL').default('http://localhost:3000'),
  ),
  NEXT_PUBLIC_SOCKET_URL: z.preprocess(
    normalizeOptionalString,
    z.url('NEXT_PUBLIC_SOCKET_URL must be a valid URL').default('http://localhost:4000'),
  ),
  AUTH_SECRET: z.preprocess(
    normalizeOptionalString,
    z.string().min(16, 'AUTH_SECRET must be at least 16 characters').optional(),
  ),
  AUTH_URL: z.preprocess(normalizeOptionalString, z.url('AUTH_URL must be a valid URL').optional()),
  GOOGLE_CLIENT_ID: z.preprocess(normalizeOptionalString, z.string().min(1).optional()),
  GOOGLE_CLIENT_SECRET: z.preprocess(normalizeOptionalString, z.string().min(1).optional()),
  STRIPE_WEBHOOK_SECRET: z.preprocess(normalizeOptionalString, z.string().min(1).optional()),
  SOCKET_TOKEN_SIGNING_KEY: z.preprocess(
    normalizeOptionalString,
    z.string().min(32, 'SOCKET_TOKEN_SIGNING_KEY must be at least 32 characters').optional(),
  ),
  SOCKET_TOKEN_TTL_SECONDS: z.coerce.number().int().min(30).max(900).default(120),
  SOCKET_HEARTBEAT_INTERVAL_MS: z.coerce.number().int().min(5_000).max(120_000).default(25_000),
  SOCKET_ACK_TIMEOUT_MS: z.coerce.number().int().min(500).max(30_000).default(5_000),
  NEXT_PUBLIC_MAP_TILE_URL: z.preprocess(
    normalizeOptionalString,
    z
      .url('NEXT_PUBLIC_MAP_TILE_URL must be a valid URL template')
      .default('https://tile.openstreetmap.org/{z}/{x}/{y}.png'),
  ),
  NEXT_PUBLIC_MAP_TILE_ATTRIBUTION: z.preprocess(
    normalizeOptionalString,
    z.string().min(1).max(200).default('© OpenStreetMap contributors'),
  ),
});

const RealtimeEnvObjectSchema = BaseRuntimeEnvSchema.extend({
  PORT: z.coerce
    .number()
    .int('PORT must be an integer')
    .min(1, 'PORT must be >= 1')
    .max(65535, 'PORT must be <= 65535')
    .default(4000),
  APP_ORIGIN: z.preprocess(
    normalizeOptionalString,
    z.url('APP_ORIGIN must be a valid URL').default('http://localhost:3000'),
  ),
  SOCKET_ALLOWED_ORIGINS: z
    .string()
    .trim()
    .min(1, 'SOCKET_ALLOWED_ORIGINS is required')
    .default('http://localhost:3000'),
  SOCKET_TOKEN_VERIFY_KEY: z.preprocess(
    normalizeOptionalString,
    z.string().min(32, 'SOCKET_TOKEN_VERIFY_KEY must be at least 32 characters').optional(),
  ),
  SOCKET_HEARTBEAT_INTERVAL_MS: z.coerce.number().int().min(5_000).max(120_000).default(25_000),
  SOCKET_ACK_TIMEOUT_MS: z.coerce.number().int().min(500).max(30_000).default(5_000),
  SOCKET_SESSION_CHECK_INTERVAL_MS: z.coerce.number().int().min(1_000).max(60_000).default(10_000),
  OUTBOX_POLL_INTERVAL_MS: z.coerce.number().int().min(200).max(30_000).default(1_000),
  RESERVATION_EXPIRY_POLL_MS: z.coerce.number().int().min(500).max(300_000).default(5_000),
  RESERVATION_EXPIRY_BATCH_LIMIT: z.coerce.number().int().min(1).max(500).default(50),
  OFFER_EXPIRY_POLL_MS: z.coerce.number().int().min(500).max(300_000).default(5_000),
  OFFER_EXPIRY_BATCH_LIMIT: z.coerce.number().int().min(1).max(500).default(50),
});

export interface ValidatedIdentityPolicyEnv {
  ACCOUNT_TOKEN_HMAC_KEY?: string;
  ACCOUNT_MESSAGE_ENCRYPTION_KEY?: string;
  EMAIL_PROVIDER_KEY?: string;
  EMAIL_FROM: string;
  SMS_PROVIDER_KEY?: string;
  AUTH_BCRYPT_COST: number;
  AUTH_SESSION_MAX_AGE_SECONDS: number;
  AUTH_HEARTBEAT_CUTOFF_SECONDS: number;
  EMAIL_VERIFY_TTL_MINUTES: number;
  PASSWORD_RESET_TTL_MINUTES: number;
  STAFF_INVITE_TTL_HOURS: number;
  OTP_TTL_MINUTES: number;
  OTP_MAX_ATTEMPTS: number;
  OTP_RESEND_COOLDOWN_SECONDS: number;
  CLOUDINARY_CLOUD_NAME?: string;
  CLOUDINARY_API_KEY?: string;
  CLOUDINARY_API_SECRET?: string;
  CLOUDINARY_UPLOAD_FOLDER: string;
  MEDIA_MAX_UPLOAD_BYTES: number;
  CHECKOUT_QUOTE_TTL_SECONDS: number;
  STRIPE_SECRET_KEY?: string;
  STRIPE_API_VERSION: string;
  OTP_ENCRYPTION_KEY?: string;
  OTP_ENCRYPTION_KEY_ID: string;
  OTP_PREVIOUS_ENCRYPTION_KEY?: string;
  OTP_PREVIOUS_ENCRYPTION_KEY_ID?: string;
  OTP_HMAC_KEY?: string;
  OTP_HMAC_KEY_ID: string;
  OTP_PREVIOUS_HMAC_KEY?: string;
  OTP_PREVIOUS_HMAC_KEY_ID?: string;
  OTP_MAX_TOTAL_FAILED_ATTEMPTS: number;
  OTP_MAX_REGENERATIONS: number;
  GPS_MAX_ACCURACY_METERS: number;
  GPS_MAX_FUTURE_SKEW_SECONDS: number;
  GPS_MAX_AGE_SECONDS: number;
  GPS_MIN_RATE_LIMIT_MS: number;
  GPS_MIN_DISTANCE_METERS: number;
  GPS_TARGET_INTERVAL_MS: number;
  GPS_STALE_CHECK_INTERVAL_MS: number;
  CHAT_RETENTION_DAYS: number;
  CHAT_RATE_LIMIT_MAX_MESSAGES: number;
  CHAT_RATE_LIMIT_WINDOW_MS: number;
  STRIPE_LIVE_MODE_APPROVED: boolean;
  RETENTION_CLEANUP_ENABLED: boolean;
  D04_RETENTION_POLICY_APPROVED: boolean;
  ERROR_REPORTING_DSN?: string;
  OTEL_EXPORTER_OTLP_ENDPOINT?: string;
}

export interface ValidatedWebEnv extends ValidatedIdentityPolicyEnv {
  ENVIRONMENT: DeploymentEnvironment;
  NODE_ENV: 'development' | 'test' | 'production';
  LOG_LEVEL: LogLevel;
  MONGODB_URI?: string;
  APP_ORIGIN: string;
  NEXT_PUBLIC_SOCKET_URL: string;
  AUTH_SECRET?: string;
  AUTH_URL: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  SOCKET_TOKEN_SIGNING_KEY?: string;
  SOCKET_TOKEN_TTL_SECONDS: number;
  SOCKET_HEARTBEAT_INTERVAL_MS: number;
  SOCKET_ACK_TIMEOUT_MS: number;
  NEXT_PUBLIC_MAP_TILE_URL: string;
  NEXT_PUBLIC_MAP_TILE_ATTRIBUTION: string;
}

export interface ValidatedRealtimeEnv extends ValidatedIdentityPolicyEnv {
  ENVIRONMENT: DeploymentEnvironment;
  NODE_ENV: 'development' | 'test' | 'production';
  LOG_LEVEL: LogLevel;
  MONGODB_URI?: string;
  PORT: number;
  APP_ORIGIN: string;
  SOCKET_ALLOWED_ORIGINS: string[];
  SOCKET_TOKEN_VERIFY_KEY?: string;
  SOCKET_HEARTBEAT_INTERVAL_MS: number;
  SOCKET_ACK_TIMEOUT_MS: number;
  SOCKET_SESSION_CHECK_INTERVAL_MS: number;
  OUTBOX_POLL_INTERVAL_MS: number;
  RESERVATION_EXPIRY_POLL_MS: number;
  RESERVATION_EXPIRY_BATCH_LIMIT: number;
  OFFER_EXPIRY_POLL_MS: number;
  OFFER_EXPIRY_BATCH_LIMIT: number;
}

function validateCrossEnvInvariants(
  data: {
    ENVIRONMENT: DeploymentEnvironment;
    NODE_ENV: 'development' | 'test' | 'production';
    MONGODB_URI?: string;
    ACCOUNT_TOKEN_HMAC_KEY?: string;
    ACCOUNT_MESSAGE_ENCRYPTION_KEY?: string;
    SMS_PROVIDER_KEY?: string;
    STRIPE_SECRET_KEY?: string;
    STRIPE_LIVE_MODE_APPROVED: boolean;
    RETENTION_CLEANUP_ENABLED: boolean;
    D04_RETENTION_POLICY_APPROVED: boolean;
    ERROR_REPORTING_DSN?: string;
    OTEL_EXPORTER_OTLP_ENDPOINT?: string;
    OTP_ENCRYPTION_KEY?: string;
    OTP_ENCRYPTION_KEY_ID: string;
    OTP_PREVIOUS_ENCRYPTION_KEY?: string;
    OTP_PREVIOUS_ENCRYPTION_KEY_ID?: string;
    OTP_HMAC_KEY?: string;
    OTP_HMAC_KEY_ID: string;
    OTP_PREVIOUS_HMAC_KEY?: string;
    OTP_PREVIOUS_HMAC_KEY_ID?: string;
    AUTH_BCRYPT_COST: number;
    CLOUDINARY_CLOUD_NAME?: string;
    CLOUDINARY_API_KEY?: string;
    CLOUDINARY_API_SECRET?: string;
  },
  ctx: z.RefinementCtx,
  options: EnvValidationOptions,
): void {
  if (
    (data.OTP_PREVIOUS_ENCRYPTION_KEY && !data.OTP_PREVIOUS_ENCRYPTION_KEY_ID) ||
    (!data.OTP_PREVIOUS_ENCRYPTION_KEY && data.OTP_PREVIOUS_ENCRYPTION_KEY_ID)
  ) {
    ctx.addIssue({
      code: 'custom',
      path: [
        data.OTP_PREVIOUS_ENCRYPTION_KEY
          ? 'OTP_PREVIOUS_ENCRYPTION_KEY_ID'
          : 'OTP_PREVIOUS_ENCRYPTION_KEY',
      ],
      message:
        'OTP_PREVIOUS_ENCRYPTION_KEY and OTP_PREVIOUS_ENCRYPTION_KEY_ID must both be configured together',
    });
  }
  if (
    data.OTP_PREVIOUS_ENCRYPTION_KEY_ID &&
    data.OTP_PREVIOUS_ENCRYPTION_KEY_ID === data.OTP_ENCRYPTION_KEY_ID
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['OTP_PREVIOUS_ENCRYPTION_KEY_ID'],
      message: 'OTP_PREVIOUS_ENCRYPTION_KEY_ID must differ from active OTP_ENCRYPTION_KEY_ID',
    });
  }
  if (
    (data.OTP_PREVIOUS_HMAC_KEY && !data.OTP_PREVIOUS_HMAC_KEY_ID) ||
    (!data.OTP_PREVIOUS_HMAC_KEY && data.OTP_PREVIOUS_HMAC_KEY_ID)
  ) {
    ctx.addIssue({
      code: 'custom',
      path: [data.OTP_PREVIOUS_HMAC_KEY ? 'OTP_PREVIOUS_HMAC_KEY_ID' : 'OTP_PREVIOUS_HMAC_KEY'],
      message:
        'OTP_PREVIOUS_HMAC_KEY and OTP_PREVIOUS_HMAC_KEY_ID must both be configured together',
    });
  }
  if (data.OTP_PREVIOUS_HMAC_KEY_ID && data.OTP_PREVIOUS_HMAC_KEY_ID === data.OTP_HMAC_KEY_ID) {
    ctx.addIssue({
      code: 'custom',
      path: ['OTP_PREVIOUS_HMAC_KEY_ID'],
      message: 'OTP_PREVIOUS_HMAC_KEY_ID must differ from active OTP_HMAC_KEY_ID',
    });
  }
  const cloudinaryValues = [
    data.CLOUDINARY_CLOUD_NAME,
    data.CLOUDINARY_API_KEY,
    data.CLOUDINARY_API_SECRET,
  ];
  const cloudinarySetCount = cloudinaryValues.filter(Boolean).length;
  if (cloudinarySetCount > 0 && cloudinarySetCount < 3) {
    if (!data.CLOUDINARY_CLOUD_NAME) {
      ctx.addIssue({
        code: 'custom',
        path: ['CLOUDINARY_CLOUD_NAME'],
        message: 'CLOUDINARY_CLOUD_NAME must be set whenever Cloudinary credentials are configured',
      });
    }
    if (!data.CLOUDINARY_API_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['CLOUDINARY_API_KEY'],
        message: 'CLOUDINARY_API_KEY must be set whenever Cloudinary credentials are configured',
      });
    }
    if (!data.CLOUDINARY_API_SECRET) {
      ctx.addIssue({
        code: 'custom',
        path: ['CLOUDINARY_API_SECRET'],
        message: 'CLOUDINARY_API_SECRET must be set whenever Cloudinary credentials are configured',
      });
    }
  }
  const requireDb =
    options.requireDatabaseUri ??
    (data.ENVIRONMENT === 'preview' ||
      data.ENVIRONMENT === 'staging' ||
      data.ENVIRONMENT === 'production');

  if (requireDb && !data.MONGODB_URI) {
    ctx.addIssue({
      code: 'custom',
      path: ['MONGODB_URI'],
      message: 'MONGODB_URI is required for this environment/check',
    });
  }

  if (data.ENVIRONMENT === 'production' && data.NODE_ENV !== 'production') {
    ctx.addIssue({
      code: 'custom',
      path: ['NODE_ENV'],
      message: 'NODE_ENV must be "production" when ENVIRONMENT is "production"',
    });
  }

  if (data.ENVIRONMENT === 'production' || data.ENVIRONMENT === 'staging') {
    if (!data.ACCOUNT_TOKEN_HMAC_KEY || data.ACCOUNT_TOKEN_HMAC_KEY.length < 32) {
      ctx.addIssue({
        code: 'custom',
        path: ['ACCOUNT_TOKEN_HMAC_KEY'],
        message: `${data.ENVIRONMENT} requires ACCOUNT_TOKEN_HMAC_KEY (>= 32 chars)`,
      });
    }
    if (!data.ACCOUNT_MESSAGE_ENCRYPTION_KEY || data.ACCOUNT_MESSAGE_ENCRYPTION_KEY.length < 32) {
      ctx.addIssue({
        code: 'custom',
        path: ['ACCOUNT_MESSAGE_ENCRYPTION_KEY'],
        message: `${data.ENVIRONMENT} requires ACCOUNT_MESSAGE_ENCRYPTION_KEY (>= 32 chars)`,
      });
    }
    if (data.AUTH_BCRYPT_COST < 10) {
      ctx.addIssue({
        code: 'custom',
        path: ['AUTH_BCRYPT_COST'],
        message: `${data.ENVIRONMENT} requires AUTH_BCRYPT_COST >= 10`,
      });
    }
    if (!data.OTP_ENCRYPTION_KEY || data.OTP_ENCRYPTION_KEY.length < 32) {
      ctx.addIssue({
        code: 'custom',
        path: ['OTP_ENCRYPTION_KEY'],
        message: `${data.ENVIRONMENT} requires OTP_ENCRYPTION_KEY (>= 32 chars)`,
      });
    }
    if (!data.OTP_HMAC_KEY || data.OTP_HMAC_KEY.length < 32) {
      ctx.addIssue({
        code: 'custom',
        path: ['OTP_HMAC_KEY'],
        message: `${data.ENVIRONMENT} requires OTP_HMAC_KEY (>= 32 chars)`,
      });
    }
    if (data.ERROR_REPORTING_DSN && !isHttpsUrl(data.ERROR_REPORTING_DSN)) {
      ctx.addIssue({
        code: 'custom',
        path: ['ERROR_REPORTING_DSN'],
        message: `${data.ENVIRONMENT} ERROR_REPORTING_DSN must use https://`,
      });
    }
    if (data.OTEL_EXPORTER_OTLP_ENDPOINT && !isHttpsUrl(data.OTEL_EXPORTER_OTLP_ENDPOINT)) {
      ctx.addIssue({
        code: 'custom',
        path: ['OTEL_EXPORTER_OTLP_ENDPOINT'],
        message: `${data.ENVIRONMENT} OTEL_EXPORTER_OTLP_ENDPOINT must use https://`,
      });
    }
    if (data.SMS_PROVIDER_KEY) {
      const smsParts = data.SMS_PROVIDER_KEY.split(':');
      if (smsParts.length < 3 || !smsParts[0] || !smsParts[1] || !smsParts[2]) {
        ctx.addIssue({
          code: 'custom',
          path: ['SMS_PROVIDER_KEY'],
          message: 'SMS_PROVIDER_KEY must use format <accountSid>:<authToken>:<fromNumber>',
        });
      }
    }
  }

  if (
    data.OTP_ENCRYPTION_KEY &&
    data.OTP_HMAC_KEY &&
    data.OTP_ENCRYPTION_KEY === data.OTP_HMAC_KEY
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['OTP_HMAC_KEY'],
      message: 'OTP_HMAC_KEY must be distinct from OTP_ENCRYPTION_KEY',
    });
  }

  if (data.D04_RETENTION_POLICY_APPROVED && !data.RETENTION_CLEANUP_ENABLED) {
    ctx.addIssue({
      code: 'custom',
      path: ['RETENTION_CLEANUP_ENABLED'],
      message: 'RETENTION_CLEANUP_ENABLED must be true when D04_RETENTION_POLICY_APPROVED is true',
    });
  }

  if (data.STRIPE_SECRET_KEY) {
    const isTestStripeKey =
      data.STRIPE_SECRET_KEY.startsWith('sk_test_') ||
      data.STRIPE_SECRET_KEY.startsWith('rk_test_');
    const isLiveStripeKey =
      data.STRIPE_SECRET_KEY.startsWith('sk_live_') ||
      data.STRIPE_SECRET_KEY.startsWith('rk_live_');

    if (!isTestStripeKey && !isLiveStripeKey) {
      ctx.addIssue({
        code: 'custom',
        path: ['STRIPE_SECRET_KEY'],
        message: 'STRIPE_SECRET_KEY must begin with sk_test_, rk_test_, sk_live_, or rk_live_',
      });
    }

    if (isLiveStripeKey && data.ENVIRONMENT !== 'production') {
      ctx.addIssue({
        code: 'custom',
        path: ['STRIPE_SECRET_KEY'],
        message: `Live Stripe keys are forbidden in ${data.ENVIRONMENT}; use test-mode keys`,
      });
    }

    if (isLiveStripeKey && data.ENVIRONMENT === 'production' && !data.STRIPE_LIVE_MODE_APPROVED) {
      ctx.addIssue({
        code: 'custom',
        path: ['STRIPE_SECRET_KEY'],
        message:
          'Production live Stripe keys require explicit STRIPE_LIVE_MODE_APPROVED=true sign-off (Release 1.0 stays in test mode by default)',
      });
    }
  }

  if (data.STRIPE_LIVE_MODE_APPROVED && data.ENVIRONMENT !== 'production') {
    ctx.addIssue({
      code: 'custom',
      path: ['STRIPE_LIVE_MODE_APPROVED'],
      message: `STRIPE_LIVE_MODE_APPROVED can only be true when ENVIRONMENT is production`,
    });
  }

  if (data.MONGODB_URI) {
    if (data.ENVIRONMENT === 'production') {
      if (
        LOCAL_DB_HOST_REGEX.test(data.MONGODB_URI) ||
        TEST_OR_LOCAL_DB_NAME_REGEX.test(data.MONGODB_URI)
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['MONGODB_URI'],
          message:
            'Production ENVIRONMENT must not point to localhost or test/local database names',
        });
      }
    }

    if (data.ENVIRONMENT === 'staging' && TEST_OR_LOCAL_DB_NAME_REGEX.test(data.MONGODB_URI)) {
      ctx.addIssue({
        code: 'custom',
        path: ['MONGODB_URI'],
        message: 'Staging ENVIRONMENT must not point to test/local database names',
      });
    }

    if (data.ENVIRONMENT === 'test' && PROD_DB_NAME_REGEX.test(data.MONGODB_URI)) {
      ctx.addIssue({
        code: 'custom',
        path: ['MONGODB_URI'],
        message: 'Test ENVIRONMENT must not point to a production database',
      });
    }
  }
}

export function formatEnvValidationError(error: z.ZodError): string {
  const lines = error.issues.map((issue) => {
    const varName = issue.path.length > 0 ? issue.path.join('.') : 'ENV';
    return `- ${varName}: ${issue.message}`;
  });
  return `Invalid QuickCart environment configuration (secret values redacted):\n${lines.join('\n')}`;
}

export function parseWebEnv(
  rawEnv: Record<string, string | undefined>,
  options: EnvValidationOptions = {},
): ValidatedWebEnv {
  const normalizedEnv: Record<string, string | undefined> = {
    ...rawEnv,
    AUTH_SECRET:
      normalizeOptionalString(rawEnv.AUTH_SECRET) ??
      normalizeOptionalString(rawEnv.NEXTAUTH_SECRET),
    AUTH_URL:
      normalizeOptionalString(rawEnv.AUTH_URL) ?? normalizeOptionalString(rawEnv.NEXTAUTH_URL),
  };

  const schema = WebEnvObjectSchema.superRefine((data, ctx) => {
    validateCrossEnvInvariants(data, ctx, options);

    if (
      (data.GOOGLE_CLIENT_ID && !data.GOOGLE_CLIENT_SECRET) ||
      (!data.GOOGLE_CLIENT_ID && data.GOOGLE_CLIENT_SECRET)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: [data.GOOGLE_CLIENT_ID ? 'GOOGLE_CLIENT_SECRET' : 'GOOGLE_CLIENT_ID'],
        message:
          'GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must both be set when enabling Google OAuth',
      });
    }

    if (data.STRIPE_WEBHOOK_SECRET && !data.STRIPE_WEBHOOK_SECRET.startsWith('whsec_')) {
      ctx.addIssue({
        code: 'custom',
        path: ['STRIPE_WEBHOOK_SECRET'],
        message: 'STRIPE_WEBHOOK_SECRET must begin with whsec_',
      });
    }

    if (data.ENVIRONMENT === 'production' || data.ENVIRONMENT === 'staging') {
      if (
        (data.STRIPE_SECRET_KEY && !data.STRIPE_WEBHOOK_SECRET) ||
        (!data.STRIPE_SECRET_KEY && data.STRIPE_WEBHOOK_SECRET)
      ) {
        ctx.addIssue({
          code: 'custom',
          path: [data.STRIPE_SECRET_KEY ? 'STRIPE_WEBHOOK_SECRET' : 'STRIPE_SECRET_KEY'],
          message:
            'STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET must both be configured together in staging/production',
        });
      }
      if (!data.AUTH_SECRET || data.AUTH_SECRET.length < 32) {
        ctx.addIssue({
          code: 'custom',
          path: ['AUTH_SECRET'],
          message: `${data.ENVIRONMENT} requires AUTH_SECRET (>= 32 chars)`,
        });
      }
      if (!data.SOCKET_TOKEN_SIGNING_KEY || data.SOCKET_TOKEN_SIGNING_KEY.length < 32) {
        ctx.addIssue({
          code: 'custom',
          path: ['SOCKET_TOKEN_SIGNING_KEY'],
          message: `${data.ENVIRONMENT} requires SOCKET_TOKEN_SIGNING_KEY (>= 32 chars)`,
        });
      }
      if (isLoopbackUrl(data.APP_ORIGIN)) {
        ctx.addIssue({
          code: 'custom',
          path: ['APP_ORIGIN'],
          message: `${data.ENVIRONMENT} APP_ORIGIN cannot be a loopback URL`,
        });
      } else if (!isHttpsUrl(data.APP_ORIGIN)) {
        ctx.addIssue({
          code: 'custom',
          path: ['APP_ORIGIN'],
          message: `${data.ENVIRONMENT} APP_ORIGIN must use https://`,
        });
      }
      if (isLoopbackUrl(data.NEXT_PUBLIC_SOCKET_URL)) {
        ctx.addIssue({
          code: 'custom',
          path: ['NEXT_PUBLIC_SOCKET_URL'],
          message: `${data.ENVIRONMENT} NEXT_PUBLIC_SOCKET_URL cannot be a loopback URL`,
        });
      } else if (!isHttpsUrl(data.NEXT_PUBLIC_SOCKET_URL)) {
        ctx.addIssue({
          code: 'custom',
          path: ['NEXT_PUBLIC_SOCKET_URL'],
          message: `${data.ENVIRONMENT} NEXT_PUBLIC_SOCKET_URL must use https://`,
        });
      }
      if (data.AUTH_URL && isLoopbackUrl(data.AUTH_URL)) {
        ctx.addIssue({
          code: 'custom',
          path: ['AUTH_URL'],
          message: `${data.ENVIRONMENT} AUTH_URL cannot be a loopback URL`,
        });
      } else if (data.AUTH_URL && !isHttpsUrl(data.AUTH_URL)) {
        ctx.addIssue({
          code: 'custom',
          path: ['AUTH_URL'],
          message: `${data.ENVIRONMENT} AUTH_URL must use https://`,
        });
      }
      if (!isHttpsUrl(data.NEXT_PUBLIC_MAP_TILE_URL)) {
        ctx.addIssue({
          code: 'custom',
          path: ['NEXT_PUBLIC_MAP_TILE_URL'],
          message: `${data.ENVIRONMENT} NEXT_PUBLIC_MAP_TILE_URL must use https://`,
        });
      }
    }
  });

  const parsed = schema.safeParse(normalizedEnv);
  if (!parsed.success) {
    throw new Error(formatEnvValidationError(parsed.error));
  }
  return {
    ...parsed.data,
    AUTH_URL: parsed.data.AUTH_URL ?? parsed.data.APP_ORIGIN,
  };
}

export function parseRealtimeEnv(
  rawEnv: Record<string, string | undefined>,
  options: EnvValidationOptions = {},
): ValidatedRealtimeEnv {
  const schema = RealtimeEnvObjectSchema.superRefine((data, ctx) => {
    validateCrossEnvInvariants(data, ctx, options);

    const origins = data.SOCKET_ALLOWED_ORIGINS.split(',')
      .map((item) => item.trim())
      .filter((item) => item.length > 0);

    if (origins.length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['SOCKET_ALLOWED_ORIGINS'],
        message: 'At least one exact allowed origin must be specified',
      });
      return;
    }

    for (const origin of origins) {
      if (origin === '*') {
        ctx.addIssue({
          code: 'custom',
          path: ['SOCKET_ALLOWED_ORIGINS'],
          message: 'Wildcard "*" is forbidden in SOCKET_ALLOWED_ORIGINS',
        });
        continue;
      }
      try {
        const parsedOrigin = new URL(origin);
        if (parsedOrigin.protocol !== 'http:' && parsedOrigin.protocol !== 'https:') {
          ctx.addIssue({
            code: 'custom',
            path: ['SOCKET_ALLOWED_ORIGINS'],
            message: 'SOCKET_ALLOWED_ORIGINS entries must use http:// or https://',
          });
        }
        if (data.ENVIRONMENT === 'production' || data.ENVIRONMENT === 'staging') {
          if (isLoopbackUrl(origin)) {
            ctx.addIssue({
              code: 'custom',
              path: ['SOCKET_ALLOWED_ORIGINS'],
              message: `${data.ENVIRONMENT} SOCKET_ALLOWED_ORIGINS cannot contain loopback origins`,
            });
          } else if (parsedOrigin.protocol !== 'https:') {
            ctx.addIssue({
              code: 'custom',
              path: ['SOCKET_ALLOWED_ORIGINS'],
              message: `${data.ENVIRONMENT} SOCKET_ALLOWED_ORIGINS entries must use https://`,
            });
          }
        }
      } catch {
        ctx.addIssue({
          code: 'custom',
          path: ['SOCKET_ALLOWED_ORIGINS'],
          message: 'Each SOCKET_ALLOWED_ORIGINS entry must be a valid origin URL',
        });
      }
    }

    if (data.ENVIRONMENT === 'production' || data.ENVIRONMENT === 'staging') {
      if (isLoopbackUrl(data.APP_ORIGIN)) {
        ctx.addIssue({
          code: 'custom',
          path: ['APP_ORIGIN'],
          message: `${data.ENVIRONMENT} APP_ORIGIN cannot be a loopback URL`,
        });
      } else if (!isHttpsUrl(data.APP_ORIGIN)) {
        ctx.addIssue({
          code: 'custom',
          path: ['APP_ORIGIN'],
          message: `${data.ENVIRONMENT} APP_ORIGIN must use https://`,
        });
      }
      if (!data.SOCKET_TOKEN_VERIFY_KEY || data.SOCKET_TOKEN_VERIFY_KEY.length < 32) {
        ctx.addIssue({
          code: 'custom',
          path: ['SOCKET_TOKEN_VERIFY_KEY'],
          message: `${data.ENVIRONMENT} requires SOCKET_TOKEN_VERIFY_KEY (>= 32 chars)`,
        });
      }
    }
  });

  const parsed = schema.safeParse(rawEnv);
  if (!parsed.success) {
    throw new Error(formatEnvValidationError(parsed.error));
  }

  return {
    ENVIRONMENT: parsed.data.ENVIRONMENT,
    NODE_ENV: parsed.data.NODE_ENV,
    LOG_LEVEL: parsed.data.LOG_LEVEL,
    MONGODB_URI: parsed.data.MONGODB_URI,
    ACCOUNT_TOKEN_HMAC_KEY: parsed.data.ACCOUNT_TOKEN_HMAC_KEY,
    ACCOUNT_MESSAGE_ENCRYPTION_KEY: parsed.data.ACCOUNT_MESSAGE_ENCRYPTION_KEY,
    EMAIL_PROVIDER_KEY: parsed.data.EMAIL_PROVIDER_KEY,
    EMAIL_FROM: parsed.data.EMAIL_FROM,
    SMS_PROVIDER_KEY: parsed.data.SMS_PROVIDER_KEY,
    AUTH_BCRYPT_COST: parsed.data.AUTH_BCRYPT_COST,
    AUTH_SESSION_MAX_AGE_SECONDS: parsed.data.AUTH_SESSION_MAX_AGE_SECONDS,
    AUTH_HEARTBEAT_CUTOFF_SECONDS: parsed.data.AUTH_HEARTBEAT_CUTOFF_SECONDS,
    EMAIL_VERIFY_TTL_MINUTES: parsed.data.EMAIL_VERIFY_TTL_MINUTES,
    PASSWORD_RESET_TTL_MINUTES: parsed.data.PASSWORD_RESET_TTL_MINUTES,
    STAFF_INVITE_TTL_HOURS: parsed.data.STAFF_INVITE_TTL_HOURS,
    OTP_TTL_MINUTES: parsed.data.OTP_TTL_MINUTES,
    OTP_MAX_ATTEMPTS: parsed.data.OTP_MAX_ATTEMPTS,
    OTP_RESEND_COOLDOWN_SECONDS: parsed.data.OTP_RESEND_COOLDOWN_SECONDS,
    CLOUDINARY_CLOUD_NAME: parsed.data.CLOUDINARY_CLOUD_NAME,
    CLOUDINARY_API_KEY: parsed.data.CLOUDINARY_API_KEY,
    CLOUDINARY_API_SECRET: parsed.data.CLOUDINARY_API_SECRET,
    CLOUDINARY_UPLOAD_FOLDER: parsed.data.CLOUDINARY_UPLOAD_FOLDER,
    MEDIA_MAX_UPLOAD_BYTES: parsed.data.MEDIA_MAX_UPLOAD_BYTES,
    CHECKOUT_QUOTE_TTL_SECONDS: parsed.data.CHECKOUT_QUOTE_TTL_SECONDS,
    STRIPE_SECRET_KEY: parsed.data.STRIPE_SECRET_KEY,
    STRIPE_API_VERSION: parsed.data.STRIPE_API_VERSION,
    OTP_ENCRYPTION_KEY: parsed.data.OTP_ENCRYPTION_KEY,
    OTP_ENCRYPTION_KEY_ID: parsed.data.OTP_ENCRYPTION_KEY_ID,
    OTP_PREVIOUS_ENCRYPTION_KEY: parsed.data.OTP_PREVIOUS_ENCRYPTION_KEY,
    OTP_PREVIOUS_ENCRYPTION_KEY_ID: parsed.data.OTP_PREVIOUS_ENCRYPTION_KEY_ID,
    OTP_HMAC_KEY: parsed.data.OTP_HMAC_KEY,
    OTP_HMAC_KEY_ID: parsed.data.OTP_HMAC_KEY_ID,
    OTP_PREVIOUS_HMAC_KEY: parsed.data.OTP_PREVIOUS_HMAC_KEY,
    OTP_PREVIOUS_HMAC_KEY_ID: parsed.data.OTP_PREVIOUS_HMAC_KEY_ID,
    OTP_MAX_TOTAL_FAILED_ATTEMPTS: parsed.data.OTP_MAX_TOTAL_FAILED_ATTEMPTS,
    OTP_MAX_REGENERATIONS: parsed.data.OTP_MAX_REGENERATIONS,
    GPS_MAX_ACCURACY_METERS: parsed.data.GPS_MAX_ACCURACY_METERS,
    GPS_MAX_FUTURE_SKEW_SECONDS: parsed.data.GPS_MAX_FUTURE_SKEW_SECONDS,
    GPS_MAX_AGE_SECONDS: parsed.data.GPS_MAX_AGE_SECONDS,
    GPS_MIN_RATE_LIMIT_MS: parsed.data.GPS_MIN_RATE_LIMIT_MS,
    GPS_MIN_DISTANCE_METERS: parsed.data.GPS_MIN_DISTANCE_METERS,
    GPS_TARGET_INTERVAL_MS: parsed.data.GPS_TARGET_INTERVAL_MS,
    GPS_STALE_CHECK_INTERVAL_MS: parsed.data.GPS_STALE_CHECK_INTERVAL_MS,
    CHAT_RETENTION_DAYS: parsed.data.CHAT_RETENTION_DAYS,
    CHAT_RATE_LIMIT_MAX_MESSAGES: parsed.data.CHAT_RATE_LIMIT_MAX_MESSAGES,
    CHAT_RATE_LIMIT_WINDOW_MS: parsed.data.CHAT_RATE_LIMIT_WINDOW_MS,
    STRIPE_LIVE_MODE_APPROVED: parsed.data.STRIPE_LIVE_MODE_APPROVED,
    RETENTION_CLEANUP_ENABLED: parsed.data.RETENTION_CLEANUP_ENABLED,
    D04_RETENTION_POLICY_APPROVED: parsed.data.D04_RETENTION_POLICY_APPROVED,
    ERROR_REPORTING_DSN: parsed.data.ERROR_REPORTING_DSN,
    OTEL_EXPORTER_OTLP_ENDPOINT: parsed.data.OTEL_EXPORTER_OTLP_ENDPOINT,
    PORT: parsed.data.PORT,
    APP_ORIGIN: parsed.data.APP_ORIGIN,
    SOCKET_ALLOWED_ORIGINS: (() => {
      const origins = new Set(
        parsed.data.SOCKET_ALLOWED_ORIGINS.split(',')
          .map((item) => item.trim())
          .filter((item) => item.length > 0),
      );
      if (parsed.data.ENVIRONMENT === 'local' || parsed.data.ENVIRONMENT === 'test') {
        origins.add(parsed.data.APP_ORIGIN);
        for (const entry of Array.from(origins)) {
          try {
            const parsedUrl = new URL(entry);
            if (parsedUrl.hostname === 'localhost') {
              parsedUrl.hostname = '127.0.0.1';
              origins.add(parsedUrl.origin);
            } else if (parsedUrl.hostname === '127.0.0.1') {
              parsedUrl.hostname = 'localhost';
              origins.add(parsedUrl.origin);
            }
          } catch {
            // Leave invalid entries to schema validation.
          }
        }
      }
      return Array.from(origins);
    })(),
    SOCKET_TOKEN_VERIFY_KEY: parsed.data.SOCKET_TOKEN_VERIFY_KEY,
    SOCKET_HEARTBEAT_INTERVAL_MS: parsed.data.SOCKET_HEARTBEAT_INTERVAL_MS,
    SOCKET_ACK_TIMEOUT_MS: parsed.data.SOCKET_ACK_TIMEOUT_MS,
    SOCKET_SESSION_CHECK_INTERVAL_MS: parsed.data.SOCKET_SESSION_CHECK_INTERVAL_MS,
    OUTBOX_POLL_INTERVAL_MS: parsed.data.OUTBOX_POLL_INTERVAL_MS,
    RESERVATION_EXPIRY_POLL_MS: parsed.data.RESERVATION_EXPIRY_POLL_MS,
    RESERVATION_EXPIRY_BATCH_LIMIT: parsed.data.RESERVATION_EXPIRY_BATCH_LIMIT,
    OFFER_EXPIRY_POLL_MS: parsed.data.OFFER_EXPIRY_POLL_MS,
    OFFER_EXPIRY_BATCH_LIMIT: parsed.data.OFFER_EXPIRY_BATCH_LIMIT,
  };
}
