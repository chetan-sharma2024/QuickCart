import type { ApiErrorCode, ApiErrorDetail } from '@quickcart/contracts';

export class RealtimeDomainError extends Error {
  public readonly httpStatus: number;
  public readonly code: ApiErrorCode;
  public readonly details?: ApiErrorDetail[];
  public readonly retryAfterSeconds?: number;

  public constructor(params: {
    httpStatus: number;
    code: ApiErrorCode;
    message: string;
    details?: ApiErrorDetail[];
    retryAfterSeconds?: number;
  }) {
    super(params.message);
    this.name = 'RealtimeDomainError';
    this.httpStatus = params.httpStatus;
    this.code = params.code;
    this.details = params.details;
    this.retryAfterSeconds = params.retryAfterSeconds;
  }
}
