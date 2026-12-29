import type { CorrelationId } from '@quickcart/contracts';

/**
 * Provider boundary definitions for QuickCart external integrations.
 *
 * Stage 01 keeps all external provider integrations unconfigured and decoupled:
 * - Auth / Google OAuth arrives in Stage 03
 * - Cloudinary media storage arrives in Stage 05
 * - Stripe Checkout & webhooks arrive in Stage 08
 * - Email / SMS delivery arrives in Stage 03 / Stage 14
 */
export type ExternalProviderKind = 'stripe' | 'google-oauth' | 'cloudinary' | 'email' | 'sms';

export interface ProviderBoundaryDescriptor {
  readonly kind: ExternalProviderKind;
  readonly configured: false;
  readonly stageOwner: string;
}

export interface ProviderCallContext {
  readonly correlationId: CorrelationId;
  readonly idempotencyKey?: string;
}

export class IntegrationNotConfiguredError extends Error {
  public readonly provider: ExternalProviderKind;

  public constructor(provider: ExternalProviderKind) {
    super(`Integration "${provider}" is not active in Stage 01`);
    this.name = 'IntegrationNotConfiguredError';
    this.provider = provider;
  }
}

export function getStage01IntegrationBoundaries(): readonly ProviderBoundaryDescriptor[] {
  return [
    { kind: 'google-oauth', configured: false, stageOwner: 'Stage 03' },
    { kind: 'email', configured: false, stageOwner: 'Stage 03' },
    { kind: 'cloudinary', configured: false, stageOwner: 'Stage 05' },
    { kind: 'stripe', configured: false, stageOwner: 'Stage 08' },
    { kind: 'sms', configured: false, stageOwner: 'Stage 03' },
  ] as const;
}

export {
  AccountMessagingError,
  clearCapturedAccountMessages,
  decryptAccountMessagePayload,
  dispatchAccountMessage,
  encryptAccountMessagePayload,
  getCapturedAccountMessages,
  renderAccountMessageContent,
  type AccountMessageCipherConfig,
  type AccountMessageProviderConfig,
  type CapturedOutboxMessage,
  type EmailDispatchRequest,
  type EncryptedAccountMessage,
  type SmsDispatchRequest,
} from './account-messaging.js';

export {
  CloudinaryMediaError,
  buildCloudinarySignature,
  buildOptimizedCloudinaryDeliveryUrl,
  defaultCloudinaryMediaTransport,
  destroyImageFromCloudinary,
  inspectRasterImageBytes,
  isCloudinaryConfigured,
  uploadImageToCloudinary,
  type CloudinaryDestroyResult,
  type CloudinaryMediaConfig,
  type CloudinaryMediaTransport,
  type InspectedRasterImage,
  type UploadedCloudinaryAsset,
} from './cloudinary-media.js';

export {
  DEFAULT_STRIPE_API_VERSION,
  StripeGatewayError,
  createStripePaymentGateway,
  extractAllowlistedWebhookSummary,
  type CreateStripeCheckoutSessionInput,
  type CreateStripeRefundInput,
  type StripeGatewayConfig,
  type StripePaymentTransport,
  type StripeSessionLineItemInput,
  type VerifiedStripeCheckoutSession,
  type VerifiedStripePaymentIntent,
  type VerifiedStripeRefund,
  type VerifiedStripeWebhookEvent,
} from './stripe-payments.js';
