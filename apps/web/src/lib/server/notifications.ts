import 'server-only';
import { resolveCorrelationId, type NoticeDto, type PaginationMeta } from '@quickcart/contracts';
import {
  NotificationsDomainError,
  getUserUnreadNotificationCountService,
  listUserNotificationsService,
} from '@quickcart/domain';
import { ensureIdentityDbAndContext } from './identity-context';

export type NotificationsPageLoadResult =
  | {
      kind: 'ok';
      items: NoticeDto[];
      meta: PaginationMeta;
      unreadCount: number;
    }
  | {
      kind: 'error';
      code: string;
      message: string;
    };

export async function loadNotificationsCenterPage(
  userId: string,
  query: Record<string, string | undefined>,
): Promise<NotificationsPageLoadResult> {
  try {
    await ensureIdentityDbAndContext(resolveCorrelationId(undefined));
    const filteredQuery: Record<string, string> = {};
    for (const [key, value] of Object.entries(query)) {
      if (typeof value === 'string' && value.trim().length > 0) {
        filteredQuery[key] = value.trim();
      }
    }

    const [listResult, countResult] = await Promise.all([
      listUserNotificationsService(userId, filteredQuery),
      getUserUnreadNotificationCountService(userId),
    ]);

    return {
      kind: 'ok',
      items: listResult.items,
      meta: listResult.meta,
      unreadCount: countResult.unreadCount,
    };
  } catch (error: unknown) {
    if (error instanceof NotificationsDomainError) {
      return {
        kind: 'error',
        code: error.code,
        message: error.message,
      };
    }
    return {
      kind: 'error',
      code: 'UNAVAILABLE',
      message: 'Unable to load notifications right now. Please try again in a moment.',
    };
  }
}
