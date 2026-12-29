import { NoticeDtoSchema, type NoticeDto } from '@quickcart/contracts';
import type { NotificationDocument, NotificationRecord } from '@quickcart/persistence';

export function toNoticeDto(doc: NotificationRecord | NotificationDocument): NoticeDto {
  const resourceType = doc.resourceType;
  const resourceId = doc.resourceId ? doc.resourceId.toHexString() : undefined;

  return NoticeDtoSchema.parse({
    id: doc._id.toHexString(),
    type: doc.type,
    title: doc.title,
    body: doc.body,
    ...(resourceType !== undefined && resourceId !== undefined ? { resourceType, resourceId } : {}),
    createdAt: (doc.createdAt ?? new Date()).toISOString(),
    readAt: doc.readAt ? doc.readAt.toISOString() : null,
  });
}
