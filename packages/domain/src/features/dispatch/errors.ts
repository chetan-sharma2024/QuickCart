import type { ApiErrorCode, ApiErrorDetail } from '@quickcart/contracts';

export class DispatchDomainError extends Error {
  public readonly httpStatus: 400 | 401 | 403 | 404 | 409 | 429 | 500 | 503;
  public readonly code: ApiErrorCode;
  public readonly details?: ApiErrorDetail[];
  public readonly currentVersion?: number;
  public readonly retryAfterSeconds?: number;

  public constructor(params: {
    httpStatus: 400 | 401 | 403 | 404 | 409 | 429 | 500 | 503;
    code: ApiErrorCode;
    message: string;
    details?: ApiErrorDetail[];
    currentVersion?: number;
    retryAfterSeconds?: number;
  }) {
    super(params.message);
    this.name = 'DispatchDomainError';
    this.httpStatus = params.httpStatus;
    this.code = params.code;
    this.details = params.details;
    this.currentVersion = params.currentVersion;
    this.retryAfterSeconds = params.retryAfterSeconds;
  }
}
