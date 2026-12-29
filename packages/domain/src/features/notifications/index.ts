export { NotificationsDomainError } from './errors.js';

export {
  computeNotificationsFilterDigest,
  decodeNotificationsCursor,
  encodeNotificationsCursor,
} from './cursor.js';

export { toNoticeDto } from './dto.js';

export {
  assertActiveNotificationActor,
  assertSafeNotificationText,
  hasForbiddenNotificationText,
  type NotificationActorSnapshot,
} from './rules.js';

export {
  createPersistentNotificationWithOutbox,
  getUserUnreadNotificationCountService,
  listUserNotificationsService,
  markUserNotificationReadService,
  notifyActiveAdminsWithOutbox,
  type CreatePersistentNotificationInput,
} from './service.js';
