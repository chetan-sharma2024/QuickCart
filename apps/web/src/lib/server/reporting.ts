import 'server-only';
import {
  resolveCorrelationId,
  type AdminCourierEarningsRow,
  type AdminDashboardReportDto,
  type CourierEarningsReportDto,
  type PaginationMeta,
} from '@quickcart/contracts';
import {
  ReportingDomainError,
  getAdminDashboardReportService,
  getCourierEarningsReportService,
  listAdminCourierEarningsService,
} from '@quickcart/domain';
import { ensureIdentityDbAndContext } from './identity-context';

export type AdminDashboardLoadResult =
  | {
      kind: 'ok';
      dashboard: AdminDashboardReportDto;
      courierEarnings: AdminCourierEarningsRow[];
      courierMeta: PaginationMeta;
    }
  | {
      kind: 'error';
      code: string;
      message: string;
    };

export async function loadAdminDashboardPage(
  adminId: string,
  query: Record<string, string | undefined>,
): Promise<AdminDashboardLoadResult> {
  try {
    const { env } = await ensureIdentityDbAndContext(resolveCorrelationId(undefined));
    const filteredQuery: Record<string, string> = {};
    for (const [key, value] of Object.entries(query)) {
      if (typeof value === 'string' && value.trim().length > 0) {
        filteredQuery[key] = value.trim();
      }
    }

    const [dashboard, courierList] = await Promise.all([
      getAdminDashboardReportService(adminId, filteredQuery, {
        heartbeatCutoffSeconds: env.AUTH_HEARTBEAT_CUTOFF_SECONDS,
      }),
      listAdminCourierEarningsService(adminId, {
        ...(filteredQuery['from'] ? { from: filteredQuery['from'] } : {}),
        ...(filteredQuery['to'] ? { to: filteredQuery['to'] } : {}),
        sort: filteredQuery['sort'] ?? 'earned_desc',
      }),
    ]);

    return {
      kind: 'ok',
      dashboard,
      courierEarnings: courierList.items,
      courierMeta: courierList.meta,
    };
  } catch (error: unknown) {
    if (error instanceof ReportingDomainError) {
      return {
        kind: 'error',
        code: error.code,
        message: error.message,
      };
    }
    return {
      kind: 'error',
      code: 'UNAVAILABLE',
      message: 'Unable to load store analytics right now. Please try again shortly.',
    };
  }
}

export type CourierEarningsLoadResult =
  | {
      kind: 'ok';
      report: CourierEarningsReportDto;
      meta: PaginationMeta;
    }
  | {
      kind: 'error';
      code: string;
      message: string;
    };

export async function loadCourierEarningsPage(
  courierId: string,
  query: Record<string, string | undefined>,
): Promise<CourierEarningsLoadResult> {
  try {
    await ensureIdentityDbAndContext(resolveCorrelationId(undefined));
    const filteredQuery: Record<string, string> = {};
    for (const [key, value] of Object.entries(query)) {
      if (typeof value === 'string' && value.trim().length > 0) {
        filteredQuery[key] = value.trim();
      }
    }

    const result = await getCourierEarningsReportService(courierId, filteredQuery);
    return {
      kind: 'ok',
      report: result.report,
      meta: result.meta,
    };
  } catch (error: unknown) {
    if (error instanceof ReportingDomainError) {
      return {
        kind: 'error',
        code: error.code,
        message: error.message,
      };
    }
    return {
      kind: 'error',
      code: 'UNAVAILABLE',
      message: 'Unable to load delivery earnings right now. Please try again shortly.',
    };
  }
}
