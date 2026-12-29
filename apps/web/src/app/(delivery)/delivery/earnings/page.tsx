import { CourierEarningsView } from '@/components/delivery/CourierEarningsView';
import { AccessDeniedView } from '@/components/shell/AccessDeniedView';
import { getTodayDateInTimeZone } from '@/lib/client/reporting-dates';
import { loadCourierEarningsPage } from '@/lib/server/reporting';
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

export default async function DeliveryEarningsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, SearchParamValue>>;
}) {
  const gate = await requireVerifiedPageSession({
    returnTo: '/delivery/earnings',
    allowedRoles: ['delivery'],
    allowPendingActivation: false,
  });

  if (gate.kind === 'forbidden') {
    return (
      <AccessDeniedView
        title="Complete phone verification to view courier earnings"
        message="Finish 6-digit SMS verification before viewing completed assignment earnings."
        primaryHref="/account/verify-phone"
        primaryLabel="Verify phone number"
      />
    );
  }

  const params = await searchParams;
  const fromParam = firstParam(params['from']);
  const toParam = firstParam(params['to']);

  const loaded = await loadCourierEarningsPage(gate.session.userId, {
    ...(fromParam ? { from: fromParam } : {}),
    ...(toParam ? { to: toParam } : {}),
  });

  const fallbackToday = getTodayDateInTimeZone(
    loaded.kind === 'ok' ? loaded.report.timeZone : 'Asia/Kolkata',
  );
  const resolvedFrom =
    fromParam ??
    (loaded.kind === 'ok' && loaded.report.daily.length > 0
      ? loaded.report.daily[0]!.date
      : fallbackToday);
  const resolvedTo =
    toParam ??
    (loaded.kind === 'ok' && loaded.report.daily.length > 0
      ? loaded.report.daily[loaded.report.daily.length - 1]!.date
      : fallbackToday);

  return (
    <CourierEarningsView
      initialReport={loaded.kind === 'ok' ? loaded.report : null}
      initialMeta={loaded.kind === 'ok' ? loaded.meta : { nextCursor: null, limit: 20 }}
      initialFromDate={resolvedFrom}
      initialToDate={resolvedTo}
      initialError={loaded.kind === 'error' ? loaded.message : null}
    />
  );
}
