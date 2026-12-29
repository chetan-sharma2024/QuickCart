import type { ApiErrorDetail } from '@quickcart/contracts';

export class OffersDomainError extends Error {
  readonly httpStatus: number;
  readonly code: string;
  readonly details?: ApiErrorDetail[];
  readonly currentVersion?: number;

  constructor(options: {
    httpStatus: number;
    code: string;
    message: string;
    details?: ApiErrorDetail[];
    currentVersion?: number;
  }) {
    super(options.message);
    this.name = 'OffersDomainError';
    this.httpStatus = options.httpStatus;
    this.code = options.code;
    if (options.details) {
      this.details = options.details;
    }
    if (options.currentVersion !== undefined) {
      this.currentVersion = options.currentVersion;
    }
  }
}
