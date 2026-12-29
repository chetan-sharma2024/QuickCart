import type { UserRole, UserStatus } from '@quickcart/contracts';
import { ReportingDomainError } from './errors.js';

export interface ReportingActorSnapshot {
  role: UserRole;
  status: UserStatus;
}

export function assertActiveReportingActor(
  user: ReportingActorSnapshot | null,
  requiredRole: 'admin' | 'delivery',
): asserts user is ReportingActorSnapshot {
  if (!user) {
    throw new ReportingDomainError({
      httpStatus: 401,
      code: 'UNAUTHENTICATED',
      message: 'Authentication is required.',
    });
  }

  if (user.status === 'Suspended') {
    throw new ReportingDomainError({
      httpStatus: 403,
      code: 'ACCOUNT_SUSPENDED',
      message: 'Your account is suspended.',
    });
  }

  if (user.status !== 'Active') {
    throw new ReportingDomainError({
      httpStatus: 403,
      code: 'ACCOUNT_NOT_ACTIVE',
      message: 'Account activation must be completed before accessing reports.',
    });
  }

  if (user.role !== requiredRole) {
    throw new ReportingDomainError({
      httpStatus: 403,
      code: 'FORBIDDEN',
      message: `Reporting access requires the "${requiredRole}" role.`,
    });
  }
}

export function computeNetReceiptsMinor(input: {
  onlineReceiptsMinor: number;
  codCollectedMinor: number;
  refundsMinor: number;
}): number {
  return input.onlineReceiptsMinor + input.codCollectedMinor - input.refundsMinor;
}
