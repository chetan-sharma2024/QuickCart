import type { ApiErrorCode, ApiErrorDetail } from '@quickcart/contracts';

export class IdentityDomainError extends Error {
  public readonly httpStatus: number;
  public readonly code: ApiErrorCode;
  public readonly details?: ApiErrorDetail[];
  public readonly retryAfterSeconds?: number;

  public constructor(options: {
    httpStatus: number;
    code: ApiErrorCode;
    message: string;
    details?: ApiErrorDetail[];
    retryAfterSeconds?: number;
  }) {
    super(options.message);
    this.name = 'IdentityDomainError';
    this.httpStatus = options.httpStatus;
    this.code = options.code;
    if (options.details !== undefined) {
      this.details = options.details;
    }
    if (options.retryAfterSeconds !== undefined) {
      this.retryAfterSeconds = options.retryAfterSeconds;
    }
  }
}
