import { Types } from 'mongoose';
import { describe, expect, it } from 'vitest';
import {
  NOTIFICATION_EVENT_TYPES,
  NoticeDtoSchema,
  NotificationsListQuerySchema,
} from '@quickcart/contracts';
import {
  NotificationsDomainError,
  assertActiveNotificationActor,
  assertSafeNotificationText,
  computeNotificationsFilterDigest,
  decodeNotificationsCursor,
  encodeNotificationsCursor,
  hasForbiddenNotificationText,
  toNoticeDto,
} from '@quickcart/domain';
import type { NotificationRecord } from '@quickcart/persistence';

function makeObjectId(seed: number): Types.ObjectId {
  return new Types.ObjectId(seed.toString(16).padStart(24, '0'));
}

describe('Stage 15 Notifications DTO strictness, safety guards, actor validation & keyset cursors', () => {
  it('enforces strict NoticeDto schema without leaking internal persistence metadata', () => {
    const id = makeObjectId(5001);
    const orderId = makeObjectId(5002);
    const userId = makeObjectId(5003);
    const now = new Date('2026-12-13T08:00:00.000Z');

    const record: NotificationRecord = {
      _id: id,
      userId,
      type: 'orders.preparing',
      title: 'Order preparing',
      body: 'Your order QC-2026-0001 is now being prepared.',
      resourceType: 'Order',
      resourceId: orderId,
      eventId: 'order:123:status:Preparing',
      readAt: null,
      purgeAt: new Date(now.getTime() + 86_400_000),
      createdAt: now,
      updatedAt: now,
    };

    const dto = toNoticeDto(record);
    expect(dto).toEqual({
      id: id.toHexString(),
      type: 'orders.preparing',
      title: 'Order preparing',
      body: 'Your order QC-2026-0001 is now being prepared.',
      resourceType: 'Order',
      resourceId: orderId.toHexString(),
      createdAt: '2026-12-13T08:00:00.000Z',
      readAt: null,
    });

    // Reject internal or non-contract properties
    expect(
      NoticeDtoSchema.safeParse({
        ...dto,
        eventId: 'leak',
      }).success,
    ).toBe(false);
    expect(
      NoticeDtoSchema.safeParse({
        ...dto,
        userId: userId.toHexString(),
      }).success,
    ).toBe(false);

    // Omitting optional resource fields produces valid NoticeDto
    const minimalRecord: NotificationRecord = {
      _id: makeObjectId(5004),
      userId,
      type: 'orders.confirmed',
      title: 'Order confirmed',
      body: 'Order confirmed.',
      eventId: 'order:123:confirmed',
      readAt: now,
      purgeAt: null,
      createdAt: now,
      updatedAt: now,
    };
    const minimalDto = toNoticeDto(minimalRecord);
    expect(minimalDto.resourceType).toBeUndefined();
    expect(minimalDto.resourceId).toBeUndefined();
    expect(minimalDto.readAt).toBe('2026-12-13T08:00:00.000Z');
  });

  it('blocks OTP strings, secret tokens, DB URIs, and E.164 phone numbers from persisted notifications', () => {
    expect(hasForbiddenNotificationText('Your delivery OTP is 123456')).toBe(true);
    expect(hasForbiddenNotificationText('OTP: 048291')).toBe(true);
    expect(
      hasForbiddenNotificationText(['Use key ', 'sk_', 'test_', 'abcdefghijklmnop'].join('')),
    ).toBe(true);
    expect(hasForbiddenNotificationText(['Secret ', 'whsec_', '1234567890abcdef'].join(''))).toBe(
      true,
    );
    expect(hasForbiddenNotificationText('Call customer at +919876543210')).toBe(true);

    expect(() =>
      assertSafeNotificationText({
        title: 'Handover alert',
        body: 'Share handover OTP with courier only.',
      }),
    ).toThrow(NotificationsDomainError);

    expect(() =>
      assertSafeNotificationText({
        title: 'Order out for delivery',
        body: 'Your courier is on the way. Confirm delivery with your 6-digit passcode in Orders.',
      }),
    ).not.toThrow();
  });

  it('validates active actors and enforces NotificationsListQuerySchema bounds', () => {
    expect(() => assertActiveNotificationActor(null)).toThrowError(/Authentication/i);
    expect(() =>
      assertActiveNotificationActor({ role: 'customer', status: 'Suspended' }),
    ).toThrowError(/suspended/i);
    expect(() =>
      assertActiveNotificationActor({ role: 'delivery', status: 'PendingActivation' }),
    ).toThrowError(/activation/i);

    expect(() =>
      assertActiveNotificationActor({ role: 'customer', status: 'Active' }),
    ).not.toThrow();
    expect(() => assertActiveNotificationActor({ role: 'admin', status: 'Active' })).not.toThrow();
    expect(() =>
      assertActiveNotificationActor({ role: 'delivery', status: 'Active' }),
    ).not.toThrow();

    expect(NOTIFICATION_EVENT_TYPES).toContain('dispatch.delivery_completed');
    expect(
      NotificationsListQuerySchema.safeParse({
        unreadOnly: 'true',
        type: 'orders.preparing',
        limit: '25',
      }).success,
    ).toBe(true);
    expect(
      NotificationsListQuerySchema.safeParse({
        type: 'not.a.real.event',
      }).success,
    ).toBe(false);
  });

  it('binds keyset cursors to filter digests and rejects tampered or mismatched cursors', () => {
    const id = makeObjectId(5101);
    const createdAt = new Date('2026-12-13T09:15:30.000Z');
    const userId = makeObjectId(5100).toHexString();

    const digestAll = computeNotificationsFilterDigest({
      userId,
      sort: 'created_desc',
      unreadOnly: false,
      type: null,
      limit: 20,
    });
    const digestUnread = computeNotificationsFilterDigest({
      userId,
      sort: 'created_desc',
      unreadOnly: true,
      type: null,
      limit: 20,
    });

    const cursor = encodeNotificationsCursor({ createdAt, id }, digestAll);
    const decoded = decodeNotificationsCursor(cursor, digestAll);
    expect(decoded.createdAt.toISOString()).toBe(createdAt.toISOString());
    expect(decoded.id.toHexString()).toBe(id.toHexString());

    // Switching unreadOnly filter invalidates cursor
    expect(() => decodeNotificationsCursor(cursor, digestUnread)).toThrow(NotificationsDomainError);

    try {
      decodeNotificationsCursor('not-valid-base64!!!', digestAll);
      expect.fail('Expected CURSOR_INVALID');
    } catch (err) {
      expect(err).toBeInstanceOf(NotificationsDomainError);
      expect((err as NotificationsDomainError).httpStatus).toBe(400);
      expect((err as NotificationsDomainError).code).toBe('CURSOR_INVALID');
    }
  });
});
