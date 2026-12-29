import type { PaymentMethod, PaymentStatus } from '@quickcart/contracts';

export const DEFAULT_DELIVERY_OTP_TTL_MINUTES = 30;
export const DEFAULT_DELIVERY_OTP_MAX_ATTEMPTS = 5;
export const DEFAULT_DELIVERY_OTP_RESEND_COOLDOWN_SECONDS = 60;
export const DEFAULT_DELIVERY_OTP_MAX_TOTAL_FAILED_ATTEMPTS = 15;
export const DEFAULT_DELIVERY_OTP_MAX_REGENERATIONS = 3;

export interface OtpLifecyclePolicySnapshot {
  resendCooldownSeconds: number;
  maxTotalFailedAttempts: number;
  maxRegenerations: number;
}

export interface OtpRecordPolicyState {
  codeVersion: number;
  generatedAt: Date;
  lastRegeneratedAt: Date | null;
  expiresAt: Date;
  failedAttempts: number;
  totalFailedAttempts: number;
  maxAttempts: number;
  regenerationCount: number;
  consumedAt: Date | null;
  invalidatedAt: Date | null;
}

export interface OtpLifecycleEvaluation {
  isExpired: boolean;
  isActive: boolean;
  isAttemptsLimited: boolean;
  isRegenerationsExhausted: boolean;
  isTotalAttemptsExhausted: boolean;
  cooldownRemainingSeconds: number;
  canRegenerate: boolean;
  remainingAttempts: number;
  remainingRegenerations: number;
}

export function evaluateOtpLifecyclePolicy(params: {
  otp: OtpRecordPolicyState;
  policy: OtpLifecyclePolicySnapshot;
  now: Date;
}): OtpLifecycleEvaluation {
  const { otp, policy, now } = params;
  const isActive = otp.consumedAt === null && otp.invalidatedAt === null;
  const isExpired = otp.expiresAt.getTime() <= now.getTime();
  const remainingAttempts = Math.max(0, otp.maxAttempts - otp.failedAttempts);
  const remainingRegenerations = Math.max(0, policy.maxRegenerations - otp.regenerationCount);
  const isTotalAttemptsExhausted = otp.totalFailedAttempts >= policy.maxTotalFailedAttempts;
  const isAttemptsLimited = remainingAttempts === 0 || isTotalAttemptsExhausted;
  const isRegenerationsExhausted = remainingRegenerations === 0;

  const cooldownAnchor = otp.lastRegeneratedAt ?? otp.generatedAt;
  const cooldownEndsAtMs = cooldownAnchor.getTime() + policy.resendCooldownSeconds * 1000;
  const cooldownRemainingSeconds =
    cooldownEndsAtMs > now.getTime() ? Math.ceil((cooldownEndsAtMs - now.getTime()) / 1000) : 0;

  const canRegenerate =
    isActive &&
    cooldownRemainingSeconds === 0 &&
    !isRegenerationsExhausted &&
    !isTotalAttemptsExhausted;

  return {
    isExpired,
    isActive,
    isAttemptsLimited,
    isRegenerationsExhausted,
    isTotalAttemptsExhausted,
    cooldownRemainingSeconds,
    canRegenerate,
    remainingAttempts,
    remainingRegenerations,
  };
}

export type CodOrPrepaidValidationResult =
  | { valid: true }
  | {
      valid: false;
      httpStatus: 400 | 409;
      code: 'COD_CONFIRMATION_REQUIRED' | 'INVALID_TRANSITION';
      message: string;
    };

export function evaluateDeliveryPaymentSettlementRule(params: {
  paymentMethod: PaymentMethod;
  paymentStatus: PaymentStatus;
  orderTotalMinor: number;
  codCollected?: boolean;
  collectedAmountMinor?: number;
}): CodOrPrepaidValidationResult {
  if (params.paymentMethod === 'cod') {
    if (params.codCollected !== true || params.collectedAmountMinor !== params.orderTotalMinor) {
      return {
        valid: false,
        httpStatus: 400,
        code: 'COD_CONFIRMATION_REQUIRED',
        message: `Explicit confirmation of exact COD collection (${params.orderTotalMinor} paise) is required to complete this delivery.`,
      };
    }
    return { valid: true };
  }

  if (params.paymentStatus !== 'Paid') {
    return {
      valid: false,
      httpStatus: 409,
      code: 'INVALID_TRANSITION',
      message: `Prepaid order cannot be marked delivered unless paymentStatus is Paid (current: "${params.paymentStatus}").`,
    };
  }

  return { valid: true };
}
