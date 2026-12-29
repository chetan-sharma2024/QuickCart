import type {
  ApiErrorDetail,
  ErrorEnvelope,
  PaginationMeta,
  SuccessEnvelope,
  UserRole,
} from '@quickcart/contracts';

export class ApiRequestError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly correlationId?: string;
  public readonly details?: ApiErrorDetail[];
  public readonly retryAfterSeconds?: number;
  public readonly serverTimeMs?: number;

  public constructor(options: {
    status: number;
    code: string;
    message: string;
    correlationId?: string;
    details?: ApiErrorDetail[];
    retryAfterSeconds?: number;
    serverTimeMs?: number;
  }) {
    super(options.message);
    this.name = 'ApiRequestError';
    this.status = options.status;
    this.code = options.code;
    if (options.correlationId) {
      this.correlationId = options.correlationId;
    }
    if (options.details) {
      this.details = options.details;
    }
    if (options.retryAfterSeconds !== undefined) {
      this.retryAfterSeconds = options.retryAfterSeconds;
    }
    if (options.serverTimeMs !== undefined) {
      this.serverTimeMs = options.serverTimeMs;
    }
  }
}

export function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === 'AbortError') ||
    (error instanceof Error && error.name === 'AbortError')
  );
}

function parseServerTimeHeaderMs(response: Response): number | undefined {
  const raw = response.headers.get('X-Server-Time') ?? response.headers.get('Date');
  if (!raw) {
    return undefined;
  }
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export async function apiFetch<TData>(
  path: string,
  init: Omit<RequestInit, 'body'> & { body?: unknown } = {},
): Promise<{
  data: TData;
  meta?: PaginationMeta;
  correlationId: string;
  status: number;
  serverTimeMs?: number;
}> {
  const { body: rawBody, headers: initHeaders, ...restInit } = init;
  const headers = new Headers(initHeaders);
  let serializedBody: BodyInit | undefined;

  if (rawBody !== undefined) {
    if (!headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    serializedBody = typeof rawBody === 'string' ? rawBody : JSON.stringify(rawBody);
  }

  let response: Response;
  try {
    response = await fetch(path, {
      ...restInit,
      headers,
      ...(serializedBody !== undefined ? { body: serializedBody } : {}),
      credentials: 'same-origin',
      cache: 'no-store',
    });
  } catch (error: unknown) {
    if (isAbortError(error) || restInit.signal?.aborted) {
      throw error;
    }
    throw new ApiRequestError({
      status: 0,
      code: 'NETWORK_ERROR',
      message: 'Unable to reach the QuickCart server. Check your connection and try again.',
    });
  }

  const headerCorrelation = response.headers.get('X-Correlation-Id') ?? undefined;
  const serverTimeMs = parseServerTimeHeaderMs(response);
  const retryAfterHeader = response.headers.get('Retry-After');
  const parsedRetryAfter =
    retryAfterHeader && /^\d+$/.test(retryAfterHeader.trim())
      ? Number.parseInt(retryAfterHeader.trim(), 10)
      : undefined;

  let json: unknown = null;
  try {
    json = await response.json();
  } catch {
    throw new ApiRequestError({
      status: response.status,
      code: response.ok ? 'INVALID_RESPONSE' : 'INTERNAL_ERROR',
      message: 'The server returned an unexpected response.',
      ...(headerCorrelation ? { correlationId: headerCorrelation } : {}),
      ...(parsedRetryAfter !== undefined ? { retryAfterSeconds: parsedRetryAfter } : {}),
      ...(serverTimeMs !== undefined ? { serverTimeMs } : {}),
    });
  }

  if (
    !response.ok ||
    (typeof json === 'object' && json !== null && (json as { success?: unknown }).success === false)
  ) {
    const errEnvelope = json as Partial<ErrorEnvelope> | null;
    const errorCode = errEnvelope?.error?.code ?? 'REQUEST_FAILED';
    const errorMessage =
      errEnvelope?.error?.message ?? 'The request could not be completed. Please try again.';
    const correlationId = errEnvelope?.correlationId ?? headerCorrelation;

    throw new ApiRequestError({
      status: response.status,
      code: errorCode,
      message: errorMessage,
      ...(correlationId ? { correlationId } : {}),
      ...(errEnvelope?.error?.details ? { details: errEnvelope.error.details } : {}),
      ...(parsedRetryAfter !== undefined ? { retryAfterSeconds: parsedRetryAfter } : {}),
      ...(serverTimeMs !== undefined ? { serverTimeMs } : {}),
    });
  }

  const successEnvelope = json as SuccessEnvelope<TData>;
  return {
    data: successEnvelope.data,
    ...(successEnvelope.meta ? { meta: successEnvelope.meta } : {}),
    correlationId: successEnvelope.correlationId ?? headerCorrelation ?? '',
    status: response.status,
    ...(serverTimeMs !== undefined ? { serverTimeMs } : {}),
  };
}

export { sanitizeClientReturnTo } from './redirect';

export function getDefaultHomeForRole(role: UserRole | undefined): string {
  if (role === 'admin') {
    return '/admin';
  }
  if (role === 'delivery') {
    return '/delivery';
  }
  return '/';
}

const CART_NAMESPACE_STORAGE_PREFIX = 'quickcart:cart:';

export function clearClientSensitiveState(): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    const keysToDelete: string[] = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (key && key.startsWith('quickcart:') && !key.startsWith(CART_NAMESPACE_STORAGE_PREFIX)) {
        keysToDelete.push(key);
      }
    }
    for (const key of keysToDelete) {
      window.localStorage.removeItem(key);
    }
    window.sessionStorage.clear();
  } catch {
    // Ignore storage access errors in restricted environments.
  }
}

export function formatUtcDateTime(iso: string | null | undefined): string {
  if (!iso) {
    return 'Never';
  }
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    return 'Unknown';
  }
  return new Intl.DateTimeFormat('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(parsed);
}
