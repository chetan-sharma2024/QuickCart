import type { ApiErrorCode, ApiErrorDetail } from '@quickcart/contracts';

export class ChatDomainError extends Error {
  public readonly httpStatus: 400 | 401 | 403 | 404 | 409 | 429 | 500;
  public readonly code: ApiErrorCode;
  public readonly details?: ApiErrorDetail[];
  public readonly retryAfterSeconds?: number;

  public constructor(params: {
    httpStatus: 400 | 401 | 403 | 404 | 409 | 429 | 500;
    code: ApiErrorCode;
    message: string;
    details?: ApiErrorDetail[];
    retryAfterSeconds?: number;
  }) {
    super(params.message);
    this.name = 'ChatDomainError';
    this.httpStatus = params.httpStatus;
    this.code = params.code;
    if (params.details !== undefined) {
      this.details = params.details;
    }
    if (params.retryAfterSeconds !== undefined) {
      this.retryAfterSeconds = params.retryAfterSeconds;
    }
  }
}
