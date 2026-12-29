import { NOTIFICATION_EVENT_TYPES, type NotificationEventType } from '@quickcart/contracts';
import { NotificationsCenterView } from '@/components/notifications/NotificationsCenterView';
import { AccessDeniedView } from '@/components/shell/AccessDeniedView';
import { AdminShell } from '@/components/shell/AdminShell';
import { CourierShell } from '@/components/shell/CourierShell';
import { StorefrontShell } from '@/components/shell/StorefrontShell';
import { loadNotificationsCenterPage } from '@/lib/server/notifications';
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

export default async function NotificationsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, SearchParamValue>>;
}) {
  const sessionResult = await requireVerifiedPageSession({
    returnTo: '/notifications',
    allowedRoles: ['customer', 'delivery', 'admin'],
    allowPendingActivation: false,
  });

  if (sessionResult.kind === 'forbidden') {
    const isPending = sessionResult.status === 'PendingActivation';
    return (
      <StorefrontShell>
        <AccessDeniedView
          title={
            isPending ? 'Verify your phone to open notifications' : 'Notifications are unavailable'
          }
          message={
            isPending
              ? 'Complete 6-digit SMS phone verification before accessing account alerts.'
              : 'Your account is currently not active for notification access.'
          }
          primaryHref={isPending ? '/account/verify-phone' : '/'}
          primaryLabel={isPending ? 'Verify phone number' : 'Return to storefront'}
        />
      </StorefrontShell>
    );
  }

  const params = await searchParams;
  const unreadRaw = firstParam(params['unreadOnly']);
  const unreadOnly = unreadRaw === 'true';
  const rawType = firstParam(params['type']);
  const typeFilter: NotificationEventType | '' =
    rawType && (NOTIFICATION_EVENT_TYPES as readonly string[]).includes(rawType)
      ? (rawType as NotificationEventType)
      : '';
  const cursor = firstParam(params['cursor']);

  const loaded = await loadNotificationsCenterPage(sessionResult.session.userId, {
    ...(unreadOnly ? { unreadOnly: 'true' } : {}),
    ...(typeFilter ? { type: typeFilter } : {}),
    ...(cursor ? { cursor } : {}),
  });

  const view = (
    <NotificationsCenterView
      role={sessionResult.session.role}
      initialItems={loaded.kind === 'ok' ? loaded.items : []}
      initialMeta={loaded.kind === 'ok' ? loaded.meta : { nextCursor: null, limit: 20 }}
      initialUnreadCount={loaded.kind === 'ok' ? loaded.unreadCount : 0}
      initialUnreadOnly={unreadOnly}
      initialTypeFilter={typeFilter}
      initialError={loaded.kind === 'error' ? loaded.message : null}
    />
  );

  if (sessionResult.session.role === 'admin') {
    return <AdminShell sessionUser={sessionResult.session}>{view}</AdminShell>;
  }
  if (sessionResult.session.role === 'delivery') {
    return <CourierShell sessionUser={sessionResult.session}>{view}</CourierShell>;
  }
  return <StorefrontShell sessionUser={sessionResult.session}>{view}</StorefrontShell>;
}
