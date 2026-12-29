import type { ApiErrorCode, ApiErrorDetail } from '@quickcart/contracts';

export class CatalogDomainError extends Error {
  public readonly httpStatus: number;
  public readonly code: ApiErrorCode;
  public readonly currentVersion?: number;
  public readonly details?: ApiErrorDetail[];

  public constructor(options: {
    httpStatus: number;
    code: ApiErrorCode;
    message: string;
    currentVersion?: number;
    details?: ApiErrorDetail[];
  }) {
    super(options.message);
    this.name = 'CatalogDomainError';
    this.httpStatus = options.httpStatus;
    this.code = options.code;
    this.currentVersion = options.currentVersion;
    this.details = options.details;
  }
}
