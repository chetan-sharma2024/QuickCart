import 'server-only';
import crypto from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import {
  CORRELATION_ID_HEADER,
  buildErrorEnvelope,
  buildSuccessEnvelope,
  parseWebEnv,
  resolveCorrelationId,
  type ApiErrorCode,
  type ApiErrorDetail,
  type CorrelationId,
  type PaginationMeta,
  type ValidatedWebEnv,
} from '@quickcart/contracts';
import {
  AuditRecoveryDomainError,
  CatalogDomainError,
  ChatDomainError,
  CheckoutDomainError,
  DispatchDomainError,
  IdentityDomainError,
  MediaDomainError,
  NotificationsDomainError,
  OffersDomainError,
  OrderOperationsDomainError,
  PaymentsDomainError,
  RealtimeDomainError,
  RefundRequestDomainError,
  ReportingDomainError,
  StoreSettingsDomainError,
  createInMemorySlidingWindowRateLimiter,
  createStructuredLogger,
  isStripeProviderReady,
  resolveSocketKeyMaterial,
  sharedOperationalMetrics,
  type AdminPaymentCommandContext,
  type CatalogServiceContext,
  type ChatPolicyOptions,
  type CheckoutQuoteContext,
  type RefundRequestServiceContext,
  type CreateCheckoutOrderContext,
  type CreateCodOrderContext,
  type DispatchCommandContext,
  type IdentityRuntimeConfig,
  type IdentityServiceContext,
  type InventoryCommandContext,
  type MediaUploadServiceContext,
  type OrderOperationsCommandContext,
  type PaymentCommandContext,
  type ProductCommandContext,
  type RateLimiter,
  type RecoveryCommandContext,
} from '@quickcart/domain';
import {
  createStripePaymentGateway,
  type CloudinaryMediaConfig,
  type StripePaymentTransport,
} from '@quickcart/integrations';
import { connectToDatabase } from '@quickcart/persistence';

declare global {
  var __quickcartIdentityRateLimiter: RateLimiter | undefined;
  var __quickcartEphemeralAuthSecret: string | undefined;
  var __quickcartEphemeralHmacKey: string | undefined;
  var __quickcartEphemeralEncKey: string | undefined;
}

const webServerLogger = createStructuredLogger('quickcart-web');

function getSharedRateLimiter(): RateLimiter {
  globalThis.__quickcartIdentityRateLimiter ??= createInMemorySlidingWindowRateLimiter();
  return globalThis.__quickcartIdentityRateLimiter;
}

export function getWebRuntimeEnv(): ValidatedWebEnv {
  return parseWebEnv(process.env, {
    requireDatabaseUri: false,
  });
}

export function resolveAuthSecret(env: ValidatedWebEnv): string {
  if (env.AUTH_SECRET) {
    return env.AUTH_SECRET;
  }
  if (env.ENVIRONMENT === 'staging' || env.ENVIRONMENT === 'production') {
    throw new Error('AUTH_SECRET is required in staging and production environments.');
  }
  globalThis.__quickcartEphemeralAuthSecret ??= crypto.randomBytes(32).toString('hex');
  return globalThis.__quickcartEphemeralAuthSecret;
}

export function resolveTokenHmacKey(env: ValidatedWebEnv): string {
  if (env.ACCOUNT_TOKEN_HMAC_KEY) {
    return env.ACCOUNT_TOKEN_HMAC_KEY;
  }
  if (env.ENVIRONMENT === 'staging' || env.ENVIRONMENT === 'production') {
    throw new Error('ACCOUNT_TOKEN_HMAC_KEY is required in staging and production.');
  }
  globalThis.__quickcartEphemeralHmacKey ??= crypto.randomBytes(32).toString('hex');
  return globalThis.__quickcartEphemeralHmacKey;
}

export function resolveMessageEncryptionKey(env: ValidatedWebEnv): string {
  if (env.ACCOUNT_MESSAGE_ENCRYPTION_KEY) {
    return env.ACCOUNT_MESSAGE_ENCRYPTION_KEY;
  }
  if (env.ENVIRONMENT === 'staging' || env.ENVIRONMENT === 'production') {
    throw new Error('ACCOUNT_MESSAGE_ENCRYPTION_KEY is required in staging and production.');
  }
  globalThis.__quickcartEphemeralEncKey ??= crypto.randomBytes(32).toString('base64');
  return globalThis.__quickcartEphemeralEncKey;
}

export function resolveSocketSigningKey(env: ValidatedWebEnv): string {
  return resolveSocketKeyMaterial(
    env.SOCKET_TOKEN_SIGNING_KEY,
    env.ENVIRONMENT,
    'SOCKET_TOKEN_SIGNING_KEY',
  );
}

export function buildCloudinaryMediaConfig(env: ValidatedWebEnv): CloudinaryMediaConfig {
  return {
    ...(env.CLOUDINARY_CLOUD_NAME ? { cloudName: env.CLOUDINARY_CLOUD_NAME } : {}),
    ...(env.CLOUDINARY_API_KEY ? { apiKey: env.CLOUDINARY_API_KEY } : {}),
    ...(env.CLOUDINARY_API_SECRET ? { apiSecret: env.CLOUDINARY_API_SECRET } : {}),
    uploadFolder: env.CLOUDINARY_UPLOAD_FOLDER,
    maxUploadBytes: env.MEDIA_MAX_UPLOAD_BYTES,
  };
}

export function buildMediaUploadContext(
  env: ValidatedWebEnv,
  correlationId: CorrelationId,
): MediaUploadServiceContext {
  return {
    cloudinary: buildCloudinaryMediaConfig(env),
    uploadRefHmacKey: resolveTokenHmacKey(env),
    correlationId,
    now: new Date(),
  };
}

export function buildRefundRequestContext(
  env: ValidatedWebEnv,
  correlationId: CorrelationId,
): RefundRequestServiceContext {
  return {
    correlationId,
    uploadRefHmacKey: resolveTokenHmacKey(env),
    now: new Date(),
  };
}

export function buildCatalogServiceContext(correlationId: CorrelationId): CatalogServiceContext {
  return {
    correlationId,
    now: new Date(),
  };
}

export function buildProductCommandContext(
  env: ValidatedWebEnv,
  correlationId: CorrelationId,
  idempotencyKey?: string | null,
): ProductCommandContext {
  return {
    correlationId,
    uploadRefHmacKey: resolveTokenHmacKey(env),
    ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
    now: new Date(),
  };
}

export function buildInventoryCommandContext(
  correlationId: CorrelationId,
  idempotencyKey?: string | null,
): InventoryCommandContext {
  return {
    correlationId,
    ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
    now: new Date(),
  };
}

export function resolveStripeProviderReady(env: ValidatedWebEnv): boolean {
  return isStripeProviderReady({
    ...(env.STRIPE_SECRET_KEY ? { stripeSecretKey: env.STRIPE_SECRET_KEY } : {}),
    ...(env.STRIPE_WEBHOOK_SECRET ? { stripeWebhookSecret: env.STRIPE_WEBHOOK_SECRET } : {}),
  });
}

export function buildStripePaymentGateway(env: ValidatedWebEnv): StripePaymentTransport {
  const requireTestMode = !(
    env.ENVIRONMENT === 'production' && env.STRIPE_LIVE_MODE_APPROVED === true
  );
  return createStripePaymentGateway({
    ...(env.STRIPE_SECRET_KEY ? { stripeSecretKey: env.STRIPE_SECRET_KEY } : {}),
    ...(env.STRIPE_WEBHOOK_SECRET ? { stripeWebhookSecret: env.STRIPE_WEBHOOK_SECRET } : {}),
    apiVersion: env.STRIPE_API_VERSION,
    requireTestMode,
  });
}

export function buildCheckoutQuoteContext(env: ValidatedWebEnv): CheckoutQuoteContext {
  return {
    checkoutQuoteHmacKey: resolveTokenHmacKey(env),
    quoteTtlSeconds: env.CHECKOUT_QUOTE_TTL_SECONDS,
    stripeProviderReady: resolveStripeProviderReady(env),
    now: new Date(),
  };
}

export function buildCreateCheckoutOrderContext(
  env: ValidatedWebEnv,
  correlationId: CorrelationId,
  idempotencyKey?: string | null,
): CreateCheckoutOrderContext {
  return {
    correlationId,
    ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
    checkoutQuoteHmacKey: resolveTokenHmacKey(env),
    quoteTtlSeconds: env.CHECKOUT_QUOTE_TTL_SECONDS,
    stripeProviderReady: resolveStripeProviderReady(env),
    appOrigin: env.APP_ORIGIN,
    stripeGateway: buildStripePaymentGateway(env),
    now: new Date(),
  };
}

export function buildCreateCodOrderContext(
  env: ValidatedWebEnv,
  correlationId: CorrelationId,
  idempotencyKey?: string | null,
): CreateCodOrderContext {
  return buildCreateCheckoutOrderContext(env, correlationId, idempotencyKey);
}

export function buildPaymentCommandContext(
  env: ValidatedWebEnv,
  correlationId: CorrelationId,
  idempotencyKey?: string | null,
): PaymentCommandContext {
  return {
    correlationId,
    ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
    appOrigin: env.APP_ORIGIN,
    gateway: buildStripePaymentGateway(env),
    now: new Date(),
  };
}

export function buildAdminPaymentCommandContext(
  correlationId: CorrelationId,
  idempotencyKey?: string | null,
): AdminPaymentCommandContext {
  return {
    correlationId,
    ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
    now: new Date(),
  };
}

export function buildOrderOperationsCommandContext(
  correlationId: CorrelationId,
  idempotencyKey?: string | null,
): OrderOperationsCommandContext {
  return {
    correlationId,
    ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
    now: new Date(),
  };
}

export function buildRecoveryCommandContext(
  correlationId: CorrelationId,
  idempotencyKey?: string | null,
): RecoveryCommandContext {
  return {
    correlationId,
    ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
    now: new Date(),
  };
}

const LOCAL_DEV_OTP_ENCRYPTION_KEY = 'quickcart-local-dev-otp-encryption-key-v1';
const LOCAL_DEV_OTP_HMAC_KEY = 'quickcart-local-dev-otp-hmac-key-v1-secret';

function resolveDispatchOtpKey(
  configured: string | undefined,
  environment: ValidatedWebEnv['ENVIRONMENT'],
  fallback: string,
): string | undefined {
  const trimmed = configured?.trim();
  if (trimmed && trimmed.length >= 32) {
    return trimmed;
  }
  if (environment === 'local' || environment === 'test') {
    return fallback;
  }
  return trimmed;
}

export function buildDispatchCommandContext(
  env: ValidatedWebEnv,
  correlationId: CorrelationId,
  idempotencyKey?: string | null,
): DispatchCommandContext {
  const otpEncryptionKey = resolveDispatchOtpKey(
    env.OTP_ENCRYPTION_KEY,
    env.ENVIRONMENT,
    LOCAL_DEV_OTP_ENCRYPTION_KEY,
  );
  const otpHmacKey = resolveDispatchOtpKey(
    env.OTP_HMAC_KEY,
    env.ENVIRONMENT,
    LOCAL_DEV_OTP_HMAC_KEY,
  );

  return {
    correlationId,
    ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
    heartbeatCutoffSeconds: env.AUTH_HEARTBEAT_CUTOFF_SECONDS,
    ...(otpEncryptionKey ? { otpEncryptionKey } : {}),
    otpEncryptionKeyId: env.OTP_ENCRYPTION_KEY_ID,
    ...(env.OTP_PREVIOUS_ENCRYPTION_KEY
      ? { otpPreviousEncryptionKey: env.OTP_PREVIOUS_ENCRYPTION_KEY }
      : {}),
    ...(env.OTP_PREVIOUS_ENCRYPTION_KEY_ID
      ? { otpPreviousEncryptionKeyId: env.OTP_PREVIOUS_ENCRYPTION_KEY_ID }
      : {}),
    ...(otpHmacKey ? { otpHmacKey } : {}),
    otpHmacKeyId: env.OTP_HMAC_KEY_ID,
    ...(env.OTP_PREVIOUS_HMAC_KEY ? { otpPreviousHmacKey: env.OTP_PREVIOUS_HMAC_KEY } : {}),
    ...(env.OTP_PREVIOUS_HMAC_KEY_ID ? { otpPreviousHmacKeyId: env.OTP_PREVIOUS_HMAC_KEY_ID } : {}),
    otpTtlMinutes: env.OTP_TTL_MINUTES,
    otpMaxAttempts: env.OTP_MAX_ATTEMPTS,
    otpResendCooldownSeconds: env.OTP_RESEND_COOLDOWN_SECONDS,
    otpMaxTotalFailedAttempts: env.OTP_MAX_TOTAL_FAILED_ATTEMPTS,
    otpMaxRegenerations: env.OTP_MAX_REGENERATIONS,
    now: new Date(),
  };
}

export function buildChatPolicyOptions(
  env: ValidatedWebEnv,
  correlationId: CorrelationId,
): ChatPolicyOptions {
  return {
    correlationId,
    retentionDays: env.CHAT_RETENTION_DAYS,
    rateLimitMaxMessages: env.CHAT_RATE_LIMIT_MAX_MESSAGES,
    rateLimitWindowMs: env.CHAT_RATE_LIMIT_WINDOW_MS,
    rateLimiter: getSharedRateLimiter(),
    now: new Date(),
  };
}

export function extractIdempotencyKeyHeader(request: NextRequest): string | null {
  const raw = request.headers.get('idempotency-key');
  if (!raw) {
    return null;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function searchParamsToRecord(searchParams: URLSearchParams): Record<string, string> {
  const queryObject: Record<string, string> = {};
  for (const [key, value] of searchParams.entries()) {
    if (value.trim().length > 0) {
      queryObject[key] = value;
    }
  }
  return queryObject;
}

export function buildIdentityRuntimeConfig(env: ValidatedWebEnv): IdentityRuntimeConfig {
  return {
    environment: env.ENVIRONMENT,
    appOrigin: env.APP_ORIGIN,
    accountTokenHmacKey: resolveTokenHmacKey(env),
    accountMessageEncryptionKey: resolveMessageEncryptionKey(env),
    ...(env.EMAIL_PROVIDER_KEY ? { emailProviderKey: env.EMAIL_PROVIDER_KEY } : {}),
    emailFrom: env.EMAIL_FROM,
    ...(env.SMS_PROVIDER_KEY ? { smsProviderKey: env.SMS_PROVIDER_KEY } : {}),
    bcryptCost: env.AUTH_BCRYPT_COST,
    sessionMaxAgeSeconds: env.AUTH_SESSION_MAX_AGE_SECONDS,
    heartbeatCutoffSeconds: env.AUTH_HEARTBEAT_CUTOFF_SECONDS,
    emailVerifyTtlMinutes: env.EMAIL_VERIFY_TTL_MINUTES,
    passwordResetTtlMinutes: env.PASSWORD_RESET_TTL_MINUTES,
    staffInviteTtlHours: env.STAFF_INVITE_TTL_HOURS,
    otpTtlMinutes: env.OTP_TTL_MINUTES,
    otpMaxAttempts: env.OTP_MAX_ATTEMPTS,
    otpResendCooldownSeconds: env.OTP_RESEND_COOLDOWN_SECONDS,
  };
}

export function extractClientIp(request: NextRequest): string {
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) {
      return first;
    }
  }
  const realIp = request.headers.get('x-real-ip')?.trim();
  return realIp || '127.0.0.1';
}

export async function ensureIdentityDbAndContext(
  inboundCorrelationId: string | null | undefined,
  clientIp?: string,
): Promise<{
  env: ValidatedWebEnv;
  ctx: IdentityServiceContext;
}> {
  const env = getWebRuntimeEnv();
  if (!env.MONGODB_URI) {
    throw new IdentityDomainError({
      httpStatus: 503,
      code: 'UNAVAILABLE',
      message: 'Database connection is not configured for this environment.',
    });
  }

  try {
    await connectToDatabase(env.MONGODB_URI, 2500);
  } catch {
    throw new IdentityDomainError({
      httpStatus: 503,
      code: 'UNAVAILABLE',
      message: 'Service database is temporarily unavailable.',
    });
  }

  const correlationId = resolveCorrelationId(inboundCorrelationId);
  const config = buildIdentityRuntimeConfig(env);

  return {
    env,
    ctx: {
      config,
      correlationId,
      ...(clientIp ? { clientIp } : {}),
      rateLimiter: getSharedRateLimiter(),
      dispatchNow: true,
    },
  };
}

export function assertSameOriginRequest(request: NextRequest, appOrigin: string): void {
  const method = request.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return;
  }

  const allowedOrigins = new Set<string>();
  try {
    allowedOrigins.add(new URL(appOrigin).origin);
  } catch {
    // Fallback below uses host header
  }

  const forwardedHost = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim();
  const host = forwardedHost || request.headers.get('host')?.trim();
  const forwardedProto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim();
  const proto = forwardedProto || request.nextUrl.protocol.replace(':', '') || 'http';
  if (host) {
    allowedOrigins.add(`${proto}://${host}`);
  }

  const originHeader = request.headers.get('origin');
  if (originHeader) {
    let parsedOrigin: string;
    try {
      parsedOrigin = new URL(originHeader).origin;
    } catch {
      throw new IdentityDomainError({
        httpStatus: 403,
        code: 'CSRF_MISMATCH',
        message: 'Cross-origin request rejected.',
      });
    }
    if (!allowedOrigins.has(parsedOrigin)) {
      throw new IdentityDomainError({
        httpStatus: 403,
        code: 'CSRF_MISMATCH',
        message: 'Cross-origin request rejected.',
      });
    }
    return;
  }

  const refererHeader = request.headers.get('referer');
  if (refererHeader) {
    let refererOrigin: string;
    try {
      refererOrigin = new URL(refererHeader).origin;
    } catch {
      throw new IdentityDomainError({
        httpStatus: 403,
        code: 'CSRF_MISMATCH',
        message: 'Cross-origin referer rejected.',
      });
    }
    if (!allowedOrigins.has(refererOrigin)) {
      throw new IdentityDomainError({
        httpStatus: 403,
        code: 'CSRF_MISMATCH',
        message: 'Cross-origin referer rejected.',
      });
    }
    return;
  }

  // Allow explicit non-browser fetch/curl callers when Sec-Fetch-Site is absent and origin/referer omitted,
  // unless Sec-Fetch-Site marks cross-site.
  const secFetchSite = request.headers.get('sec-fetch-site');
  if (
    secFetchSite &&
    secFetchSite !== 'same-origin' &&
    secFetchSite !== 'same-site' &&
    secFetchSite !== 'none'
  ) {
    throw new IdentityDomainError({
      httpStatus: 403,
      code: 'CSRF_MISMATCH',
      message: 'Cross-site request rejected.',
    });
  }
}

export async function parseJsonBody<T>(request: NextRequest, schema: z.ZodType<T>): Promise<T> {
  const contentType = request.headers.get('content-type') ?? '';
  if (!contentType.toLowerCase().includes('application/json')) {
    throw new IdentityDomainError({
      httpStatus: 415,
      code: 'VALIDATION_ERROR',
      message: 'Content-Type must be application/json.',
    });
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    throw new IdentityDomainError({
      httpStatus: 400,
      code: 'VALIDATION_ERROR',
      message: 'Request body must contain valid JSON.',
    });
  }

  const parsed = schema.safeParse(rawBody);
  if (!parsed.success) {
    throw parsed.error;
  }
  return parsed.data;
}

export function buildIdentityJsonResponse<T>(
  data: T,
  correlationId: CorrelationId,
  status = 200,
  options?: {
    meta?: PaginationMeta;
    extraHeaders?: Record<string, string>;
  },
): NextResponse {
  sharedOperationalMetrics.recordHttpRequest(status);
  return NextResponse.json(buildSuccessEnvelope(data, correlationId, options?.meta), {
    status,
    headers: {
      [CORRELATION_ID_HEADER]: correlationId,
      'Cache-Control': 'no-store',
      ...options?.extraHeaders,
    },
  });
}

function mapZodIssuesToDetails(error: z.ZodError): ApiErrorDetail[] {
  return error.issues.slice(0, 20).map((issue) => ({
    ...(issue.path.length > 0 ? { field: issue.path.join('.') } : {}),
    code: 'VALIDATION_ERROR',
    message: issue.message,
  }));
}

export function buildIdentityErrorResponse(
  error: unknown,
  correlationId: CorrelationId,
): NextResponse {
  if (error instanceof IdentityDomainError) {
    sharedOperationalMetrics.recordHttpRequest(error.httpStatus);
    if (error.httpStatus >= 500) {
      webServerLogger.error(
        'api_identity_5xx',
        { code: error.code, httpStatus: error.httpStatus },
        correlationId,
      );
    }
    const headers: Record<string, string> = {
      [CORRELATION_ID_HEADER]: correlationId,
      'Cache-Control': 'no-store',
    };
    if (error.httpStatus === 429 && error.retryAfterSeconds !== undefined) {
      headers['Retry-After'] = String(error.retryAfterSeconds);
    }

    return NextResponse.json(
      buildErrorEnvelope(error.code, error.message, correlationId, error.details),
      { status: error.httpStatus, headers },
    );
  }

  if (error instanceof StoreSettingsDomainError) {
    sharedOperationalMetrics.recordHttpRequest(error.httpStatus);
    return NextResponse.json(
      buildErrorEnvelope(error.code, error.message, correlationId, error.details),
      {
        status: error.httpStatus,
        headers: {
          [CORRELATION_ID_HEADER]: correlationId,
          'Cache-Control': 'no-store',
        },
      },
    );
  }

  if (
    error instanceof MediaDomainError ||
    error instanceof CatalogDomainError ||
    error instanceof CheckoutDomainError ||
    error instanceof PaymentsDomainError ||
    error instanceof OrderOperationsDomainError ||
    error instanceof RealtimeDomainError ||
    error instanceof DispatchDomainError ||
    error instanceof ChatDomainError ||
    error instanceof NotificationsDomainError ||
    error instanceof ReportingDomainError ||
    error instanceof AuditRecoveryDomainError ||
    error instanceof OffersDomainError ||
    error instanceof RefundRequestDomainError
  ) {
    sharedOperationalMetrics.recordHttpRequest(error.httpStatus);
    if (error.httpStatus >= 500) {
      webServerLogger.error(
        'api_domain_5xx',
        { code: error.code, httpStatus: error.httpStatus },
        correlationId,
      );
    }
    const headers: Record<string, string> = {
      [CORRELATION_ID_HEADER]: correlationId,
      'Cache-Control': 'no-store',
    };
    if (
      (error instanceof RealtimeDomainError ||
        error instanceof ChatDomainError ||
        error instanceof DispatchDomainError) &&
      error.httpStatus === 429 &&
      error.retryAfterSeconds !== undefined
    ) {
      headers['Retry-After'] = String(error.retryAfterSeconds);
    }
    return NextResponse.json(
      buildErrorEnvelope(error.code, error.message, correlationId, error.details),
      {
        status: error.httpStatus,
        headers,
      },
    );
  }

  if (error instanceof z.ZodError) {
    sharedOperationalMetrics.recordHttpRequest(400);
    return NextResponse.json(
      buildErrorEnvelope(
        'VALIDATION_ERROR',
        'One or more input fields failed validation.',
        correlationId,
        mapZodIssuesToDetails(error),
      ),
      {
        status: 400,
        headers: {
          [CORRELATION_ID_HEADER]: correlationId,
          'Cache-Control': 'no-store',
        },
      },
    );
  }

  sharedOperationalMetrics.recordHttpRequest(500);
  webServerLogger.error('api_unexpected_error', { error }, correlationId);

  const fallbackCode: ApiErrorCode = 'INTERNAL_ERROR';
  return NextResponse.json(
    buildErrorEnvelope(
      fallbackCode,
      'An unexpected error occurred. Reference the correlation ID.',
      correlationId,
    ),
    {
      status: 500,
      headers: {
        [CORRELATION_ID_HEADER]: correlationId,
        'Cache-Control': 'no-store',
      },
    },
  );
}

export function sanitizeSameOriginReturnTo(
  rawReturnTo: string | null | undefined,
  fallback = '/',
): string {
  if (!rawReturnTo) {
    return fallback;
  }
  const trimmed = rawReturnTo.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.startsWith('/\\')) {
    return fallback;
  }
  if (/[\r\n\t\0]/.test(trimmed)) {
    return fallback;
  }
  try {
    const parsed = new URL(trimmed, 'http://localhost');
    if (parsed.origin !== 'http://localhost') {
      return fallback;
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return fallback;
  }
}
