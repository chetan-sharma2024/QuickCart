import type { ApiErrorCode, ApiErrorDetail } from '@quickcart/contracts';

export class OrderOperationsDomainError extends Error {
  public readonly httpStatus: number;
  public readonly code: ApiErrorCode;
  public readonly details?: ApiErrorDetail[];
  public readonly currentVersion?: number;

  public constructor(options: {
    httpStatus: number;
    code: ApiErrorCode;
    message: string;
    details?: ApiErrorDetail[];
    currentVersion?: number;
  }) {
    super(options.message);
    this.name = 'OrderOperationsDomainError';
    this.httpStatus = options.httpStatus;
    this.code = options.code;
    if (options.details !== undefined) {
      this.details = options.details;
    }
    if (options.currentVersion !== undefined) {
      this.currentVersion = options.currentVersion;
    }
  }
}
