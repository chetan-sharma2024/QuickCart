import type { LogLevel } from '@quickcart/contracts';

const LOG_LEVEL_WEIGHT: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const SENSITIVE_KEY_PATTERN =
  /uri|secret|token|password|passwd|credential|authorization|cookie|key|otp|verifier|ciphertext|authtag|payload|phone|email|address|coordinates|messagetext/i;
const CONNECTION_STRING_PATTERN = /mongodb(?:\+srv)?:\/\/[^\s"']+/gi;
const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const STRIPE_KEY_PATTERN = /\b(?:sk|rk|whsec)_(?:test|live)_[A-Za-z0-9]{8,}/g;
const EMAIL_PATTERN = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

function sanitizeString(value: string): string {
  return value
    .replace(CONNECTION_STRING_PATTERN, '[REDACTED_URI]')
    .replace(BEARER_PATTERN, 'Bearer [REDACTED]')
    .replace(STRIPE_KEY_PATTERN, '[REDACTED_STRIPE_KEY]')
    .replace(EMAIL_PATTERN, '[REDACTED_EMAIL]');
}

function sanitizeValue(value: unknown, depth = 0): unknown {
  if (depth > 3) {
    return '[TRUNCATED]';
  }
  if (
    value === null ||
    value === undefined ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return value;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (value instanceof Error) {
    return {
      name: value.name,
      message: sanitizeString(value.message).slice(0, 300),
    };
  }
  if (typeof value === 'string') {
    const clean = sanitizeString(value);
    return clean.length > 300 ? `${clean.slice(0, 297)}...` : clean;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((entry) => sanitizeValue(entry, depth + 1));
  }
  if (typeof value === 'object') {
    return sanitizeFields(value as Record<string, unknown>, depth + 1);
  }
  if (typeof value === 'bigint') {
    return value.toString();
  }
  if (typeof value === 'symbol') {
    return value.description ? `Symbol(${value.description})` : 'Symbol()';
  }
  return undefined;
}

function sanitizeFields(fields?: Record<string, unknown>, depth = 0): Record<string, unknown> {
  if (!fields) {
    return {};
  }

  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
      continue;
    }
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      sanitized[key] = '[REDACTED]';
    } else if (value !== undefined) {
      sanitized[key] = sanitizeValue(value, depth);
    }
  }
  return sanitized;
}

export interface RealtimeLogger {
  debug(message: string, fields?: Record<string, unknown>): void;
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
}

export function createRealtimeLogger(level: LogLevel): RealtimeLogger {
  const threshold = LOG_LEVEL_WEIGHT[level];

  const write = (entryLevel: LogLevel, message: string, fields?: Record<string, unknown>): void => {
    if (LOG_LEVEL_WEIGHT[entryLevel] < threshold) {
      return;
    }

    const sanitizedMeta = sanitizeFields(fields);
    const payload = {
      timestamp: new Date().toISOString(),
      level: entryLevel,
      service: 'quickcart-realtime',
      ...(typeof fields?.['correlationId'] === 'string'
        ? { correlationId: sanitizeString(fields['correlationId']) }
        : {}),
      message: sanitizeString(message),
      ...sanitizedMeta,
    };

    const line = JSON.stringify(payload);
    if (entryLevel === 'error' || entryLevel === 'warn') {
      process.stderr.write(`${line}\n`);
    } else {
      process.stdout.write(`${line}\n`);
    }
  };

  return {
    debug: (message, fields) => write('debug', message, fields),
    info: (message, fields) => write('info', message, fields),
    warn: (message, fields) => write('warn', message, fields),
    error: (message, fields) => write('error', message, fields),
  };
}
