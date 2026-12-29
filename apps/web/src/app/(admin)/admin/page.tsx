import { ADMIN_COURIER_EARNINGS_SORTS, type AdminCourierEarningsSort } from '@quickcart/contracts';
import { AdminDashboardView } from '@/components/admin/AdminDashboardView';
import { AccessDeniedView } from '@/components/shell/AccessDeniedView';
import { getTodayDateInTimeZone } from '@/lib/client/reporting-dates';
import { loadAdminDashboardPage } from '@/lib/server/reporting';
import { requireVerifiedPageSession } from '@/lib/server/session';

export const dynamic = 'force-dynamic';

type SearchParamValue = string | string[] | undefined;

function firstParam(value: SearchParamValue): string | undefined {
  if (typeof value === 'string') {
    return value;
  }
  if (Array.isArray(value) && typeof value[0] === 'string') {
    return value[0];
  }
  return undefined;
}

export default async function AdminOverviewPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, SearchParamValue>>;
}) {
  const sessionResult = await requireVerifiedPageSession({
    returnTo: '/admin',
    allowedRoles: ['admin'],
    allowPendingActivation: false,
  });

  if (sessionResult.kind === 'forbidden') {
    return (
      <AccessDeniedView
        title="Store Admin access required"
        message="Your account must be an active administrator to view store analytics."
        primaryHref="/"
        primaryLabel="Return to storefront"
      />
    );
  }

  const params = await searchParams;
  const fromParam = firstParam(params['from']);
  const toParam = firstParam(params['to']);
  const rawSort = firstParam(params['sort']);
  const initialSort: AdminCourierEarningsSort =
    rawSort && (ADMIN_COURIER_EARNINGS_SORTS as readonly string[]).includes(rawSort)
      ? (rawSort as AdminCourierEarningsSort)
      : 'earned_desc';

  const loaded = await loadAdminDashboardPage(sessionResult.session.userId, {
    ...(fromParam ? { from: fromParam } : {}),
    ...(toParam ? { to: toParam } : {}),
    sort: initialSort,
  });

  const fallbackToday = getTodayDateInTimeZone(
    loaded.kind === 'ok' ? loaded.dashboard.timeZone : 'Asia/Kolkata',
  );
  const resolvedFrom =
    fromParam ??
    (loaded.kind === 'ok' && loaded.dashboard.daily.length > 0
      ? loaded.dashboard.daily[0]!.date
      : fallbackToday);
  const resolvedTo =
    toParam ??
    (loaded.kind === 'ok' && loaded.dashboard.daily.length > 0
      ? loaded.dashboard.daily[loaded.dashboard.daily.length - 1]!.date
      : fallbackToday);

  return (
    <AdminDashboardView
      initialDashboard={loaded.kind === 'ok' ? loaded.dashboard : null}
      initialCourierEarnings={loaded.kind === 'ok' ? loaded.courierEarnings : []}
      initialCourierMeta={
        loaded.kind === 'ok' ? loaded.courierMeta : { nextCursor: null, limit: 20 }
      }
      initialFromDate={resolvedFrom}
      initialToDate={resolvedTo}
      initialSort={initialSort}
      initialError={loaded.kind === 'error' ? loaded.message : null}
    />
  );
}
