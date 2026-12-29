import type { ApiErrorDetail } from '@quickcart/contracts';

export class RefundRequestDomainError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;
  public readonly details?: ApiErrorDetail[];

  public constructor(options: {
    httpStatus: number;
    code: string;
    message: string;
    details?: ApiErrorDetail[];
  }) {
    super(options.message);
    this.name = 'RefundRequestDomainError';
    this.httpStatus = options.httpStatus;
    this.code = options.code;
    if (options.details) {
      this.details = options.details;
    }
  }
}
