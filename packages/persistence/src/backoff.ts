import {
  DEFAULT_BACKOFF_CONFIG,
  SafeErrorCodeSchema,
  type BackoffConfig,
} from '@quickcart/contracts';

const SENSITIVE_URI_REGEX = /mongodb(?:\+srv)?:\/\/\S+/gi;

/**
 * Pure bounded exponential backoff calculation with injectable jitter for
 * deterministic testing.
 */
export function computeBoundedBackoffDelayMs(
  attemptCount: number,
  config: Partial<BackoffConfig> = {},
  jitterFn: (maxJitterMs: number) => number = (max) => Math.floor(Math.random() * (max + 1)),
): number {
  const merged: BackoffConfig = {
    ...DEFAULT_BACKOFF_CONFIG,
    ...config,
  };
  const safeAttempt = Math.max(1, Math.floor(attemptCount));
  const rawExponentDelay = merged.baseDelayMs * Math.pow(merged.multiplier, safeAttempt - 1);
  const clampedBaseDelay = Math.min(
    merged.maxDelayMs,
    Math.max(merged.baseDelayMs, rawExponentDelay),
  );

  const maxJitterMs = Math.max(0, Math.floor(clampedBaseDelay * merged.jitterRatio));
  const rawJitter = maxJitterMs > 0 ? jitterFn(maxJitterMs) : 0;
  const clampedJitter = Math.max(0, Math.min(maxJitterMs, Math.floor(rawJitter)));

  return Math.min(merged.maxDelayMs, Math.floor(clampedBaseDelay + clampedJitter));
}

/**
 * Normalizes arbitrary failure codes into bounded UPPER_SNAKE_CASE values
 * while stripping URIs, credentials, and raw provider messages.
 */
export function sanitizeSafeErrorCode(rawErrorCode?: string): string {
  if (!rawErrorCode) {
    return 'WORK_EXECUTION_FAILED';
  }
  const withoutUri = rawErrorCode.replace(SENSITIVE_URI_REGEX, 'REDACTED');
  const normalized = withoutUri
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);

  const parsed = SafeErrorCodeSchema.safeParse(normalized);
  return parsed.success ? parsed.data : 'WORK_EXECUTION_FAILED';
}
