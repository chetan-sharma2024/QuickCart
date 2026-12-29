import { Types } from 'mongoose';
import { io as createSocketClient, type Socket } from 'socket.io-client';
import { afterEach, describe, expect, it } from 'vitest';
import {
  UpdateMeInputSchema,
  UserSelfSchema,
  parseRealtimeEnv,
  type AccessRevokedEventPayload,
} from '@quickcart/contracts';
import {
  assertOtpCryptoKeysConfigured,
  evaluateAdminResolveFailureRule,
  generateEd25519SocketKeyPair,
  mintSocketToken,
  toUserSelfDto,
  type RealtimeAuthStores,
  type SocketIdentitySnapshot,
  type SocketSessionSnapshot,
} from '@quickcart/domain';
import type { UserRecord } from '@quickcart/persistence';
import { createRealtimeServer, type RealtimeServerHandle } from '../../apps/realtime/src/server.js';

function makeObjectId(seed: number): Types.ObjectId {
  return new Types.ObjectId(seed.toString(16).padStart(24, '0'));
}

describe('E2E bugfix regressions (custody hold, realtime revalidation/CORS, saved address)', () => {
  const handles: RealtimeServerHandle[] = [];
  const sockets: Socket[] = [];

  afterEach(async () => {
    while (sockets.length > 0) {
      sockets.pop()?.disconnect();
    }
    while (handles.length > 0) {
      await handles.pop()?.shutdown('TEST_TEARDOWN');
    }
  });

  it('allows admin custody override on held-custody PickedUp and OutForDelivery orders while blocking non-held states', () => {
    const orderId = makeObjectId(1);
    const assignmentId = makeObjectId(2);
    const courierId = makeObjectId(3);
    const pickedUpAt = new Date('2026-12-28T08:00:00.000Z');

    const baseAssignment = {
      _id: assignmentId,
      orderId,
      status: 'Assigned' as const,
      isActive: true,
      assignedTo: courierId,
      custodyStatus: 'Held' as const,
      expiresAt: new Date('2026-12-28T09:00:00.000Z'),
      pickedUpAt,
    };

    expect(
      evaluateAdminResolveFailureRule({
        order: { _id: orderId, orderStatus: 'PickedUp', currentAssignmentId: assignmentId },
        assignment: baseAssignment,
      }),
    ).toEqual({ allowed: true });

    expect(
      evaluateAdminResolveFailureRule({
        order: { _id: orderId, orderStatus: 'OutForDelivery', currentAssignmentId: assignmentId },
        assignment: baseAssignment,
      }),
    ).toEqual({ allowed: true });

    expect(
      evaluateAdminResolveFailureRule({
        order: { _id: orderId, orderStatus: 'Assigned', currentAssignmentId: assignmentId },
        assignment: { ...baseAssignment, custodyStatus: 'None', pickedUpAt: null },
      }),
    ).toMatchObject({ allowed: false, code: 'INVALID_TRANSITION', httpStatus: 409 });

    expect(
      evaluateAdminResolveFailureRule({
        order: { _id: orderId, orderStatus: 'PickedUp', currentAssignmentId: assignmentId },
        assignment: { ...baseAssignment, custodyStatus: 'None' },
      }),
    ).toMatchObject({ allowed: false, code: 'CUSTODY_MISMATCH', httpStatus: 409 });
  });

  it('keeps assertOtpCryptoKeysConfigured fail-closed when keys are missing or too short', () => {
    expect(() => assertOtpCryptoKeysConfigured({})).toThrow();
    expect(() =>
      assertOtpCryptoKeysConfigured({
        otpEncryptionKey: 'short',
        otpHmacKey: 'also-short',
      }),
    ).toThrow();
  });

  it('expands loopback aliases (localhost <-> 127.0.0.1) in SOCKET_ALLOWED_ORIGINS for local/test environments only', () => {
    const localEnv = parseRealtimeEnv({
      ENVIRONMENT: 'local',
      NODE_ENV: 'development',
      PORT: '4000',
      APP_ORIGIN: 'http://localhost:3000',
      SOCKET_ALLOWED_ORIGINS: 'http://localhost:3000',
    });

    expect(localEnv.SOCKET_ALLOWED_ORIGINS).toContain('http://localhost:3000');
    expect(localEnv.SOCKET_ALLOWED_ORIGINS).toContain('http://127.0.0.1:3000');

    const prodEnv = parseRealtimeEnv({
      ENVIRONMENT: 'production',
      NODE_ENV: 'production',
      PORT: '4000',
      MONGODB_URI: 'mongodb+srv://user:pass@cluster.example.net/quickcart',
      APP_ORIGIN: 'https://shop.quickcart.example',
      SOCKET_ALLOWED_ORIGINS: 'https://shop.quickcart.example',
      SOCKET_TOKEN_VERIFY_KEY: 'prod-public-key-placeholder-at-least-32-chars',
      OTP_ENCRYPTION_KEY: 'prod-otp-enc-key-at-least-32-chars-long',
      OTP_HMAC_KEY: 'prod-otp-hmac-key-at-least-32-chars-long',
      ACCOUNT_TOKEN_HMAC_KEY: 'prod-acct-hmac-key-at-least-32-chars-long',
      ACCOUNT_MESSAGE_ENCRYPTION_KEY: 'prod-acct-enc-key-at-least-32-chars-long',
    });

    expect(prodEnv.SOCKET_ALLOWED_ORIGINS).toEqual(['https://shop.quickcart.example']);
  });

  it('does not falsely evict connected sockets as session_revoked when revalidation hits a transient DB error', async () => {
    const keys = generateEd25519SocketKeyPair();
    const userId = new Types.ObjectId().toHexString();
    const sessionId = 'sess_transient_err_001';
    let failLookup = false;

    const userSnapshot: SocketIdentitySnapshot = {
      userId,
      role: 'customer',
      status: 'Active',
      isAvailable: false,
      activeOrderId: null,
      activeAssignmentId: null,
      sessionVersion: 1,
    };
    const sessionSnapshot: SocketSessionSnapshot = {
      sessionId,
      userId,
      sessionVersion: 1,
      revokedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
    };

    const authStores: RealtimeAuthStores = {
      findUserById: (id) => {
        if (failLookup) {
          return Promise.reject(new Error('Transient MongoDB timeout'));
        }
        return Promise.resolve(id === userId ? userSnapshot : null);
      },
      findSessionById: (sid) => Promise.resolve(sid === sessionId ? sessionSnapshot : null),
      touchUserLastSeen: () => Promise.resolve(true),
      touchSessionLastSeen: () => Promise.resolve(true),
      findOrderById: () => Promise.resolve(null),
      findAssignmentById: () => Promise.resolve(null),
    };

    const server = createRealtimeServer({
      listenPort: 0,
      enableDurableWorker: false,
      enableWebhookWorker: false,
      requireOriginHeader: true,
      authStores,
      rawEnv: {
        ENVIRONMENT: 'test',
        NODE_ENV: 'test',
        PORT: '4000',
        SOCKET_ALLOWED_ORIGINS: 'http://localhost:3000',
        SOCKET_TOKEN_VERIFY_KEY: keys.publicKeyPem,
        SOCKET_SESSION_CHECK_INTERVAL_MS: '60000',
      },
    });
    handles.push(server);
    const { port } = await server.start();

    const token = mintSocketToken({
      userId,
      sessionId,
      sessionVersion: 1,
      role: 'customer',
      signingKey: keys.privateKeyPem,
      now: new Date(),
      ttlSeconds: 300,
    }).token;

    const client = createSocketClient(`http://127.0.0.1:${port}`, {
      path: '/socket.io',
      transports: ['websocket'],
      autoConnect: false,
      reconnection: false,
      auth: { token },
      extraHeaders: { Origin: 'http://127.0.0.1:3000' },
    });
    sockets.push(client);

    const revokedEvents: AccessRevokedEventPayload[] = [];
    client.on('access-revoked', (payload: AccessRevokedEventPayload) => {
      revokedEvents.push(payload);
    });

    await new Promise<void>((resolve, reject) => {
      client.once('connect', () => resolve());
      client.once('connect_error', reject);
      client.connect();
    });

    failLookup = true;
    const evictedOnTransientError = await server.socketRuntime.revalidateConnectedSockets();
    expect(evictedOnTransientError).toBe(0);
    expect(revokedEvents).toHaveLength(0);
    expect(client.connected).toBe(true);
  });

  it('supports optional saved defaultDeliveryAddress and defaultDeliveryLocation on profile contracts and DTO', () => {
    const parsedInput = UpdateMeInputSchema.safeParse({
      defaultDeliveryAddress: {
        line1: '42 MG Road',
        city: 'Bengaluru',
        state: 'Karnataka',
        postalCode: '560001',
      },
      defaultDeliveryLocation: { type: 'Point', coordinates: [77.5946, 12.9716] },
      expectedVersion: 1,
    });
    expect(parsedInput.success).toBe(true);

    const now = new Date('2026-12-28T08:00:00.000Z');
    const baseUser: UserRecord = {
      _id: makeObjectId(9),
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      normalizedEmail: 'ada@example.com',
      role: 'customer',
      status: 'Active',
      emailVerifiedAt: now,
      phone: '+919876543210',
      phoneVerifiedAt: now,
      sessionVersion: 0,
      version: 2,
      lastLoginAt: now,
      lastSeenAt: now,
      isAvailable: false,
      activeOrderId: null,
      activeAssignmentId: null,
      createdBy: null,
      suspendedBy: null,
      suspendedAt: null,
      suspensionReason: null,
      activatedAt: now,
      createdAt: now,
      updatedAt: now,
      defaultDeliveryAddress: {
        line1: '42 MG Road',
        city: 'Bengaluru',
        state: 'Karnataka',
        postalCode: '560001',
      },
      defaultDeliveryLocation: {
        type: 'Point',
        coordinates: [77.5946, 12.9716],
      },
    };

    const dto = toUserSelfDto(baseUser, { googleLinked: false, hasPassword: true });
    expect(UserSelfSchema.parse(dto)).toMatchObject({
      defaultDeliveryAddress: {
        line1: '42 MG Road',
        city: 'Bengaluru',
        state: 'Karnataka',
        postalCode: '560001',
      },
      defaultDeliveryLocation: { type: 'Point', coordinates: [77.5946, 12.9716] },
    });

    const withoutAddress = toUserSelfDto(
      { ...baseUser, defaultDeliveryAddress: null, defaultDeliveryLocation: null },
      { googleLinked: false, hasPassword: true },
    );
    expect(UserSelfSchema.parse(withoutAddress).defaultDeliveryAddress).toBeUndefined();
    expect(UserSelfSchema.parse(withoutAddress).defaultDeliveryLocation).toBeUndefined();
  });
});
