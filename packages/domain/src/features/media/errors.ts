import type { ApiErrorCode, ApiErrorDetail } from '@quickcart/contracts';

export class MediaDomainError extends Error {
  public readonly httpStatus: number;
  public readonly code: ApiErrorCode;
  public readonly details?: ApiErrorDetail[];

  public constructor(options: {
    httpStatus: number;
    code: ApiErrorCode;
    message: string;
    details?: ApiErrorDetail[];
  }) {
    super(options.message);
    this.name = 'MediaDomainError';
    this.httpStatus = options.httpStatus;
    this.code = options.code;
    this.details = options.details;
  }
}
