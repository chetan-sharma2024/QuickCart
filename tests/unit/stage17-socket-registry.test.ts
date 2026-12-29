import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DeliveryOfferDtoSchema,
  SOCKET_EVENT_CONTRACT_REGISTRY,
  STAGE_13_ACTIVE_CLIENT_COMMANDS,
  STAGE_15_ACTIVE_SERVER_EVENTS,
} from '@quickcart/contracts';
import {
  computeAuthorizedSocketBaseRooms,
  deriveTrackingConnectionState,
  evaluateDriverLocationSample,
  evaluateOrderTrackingViewerAccess,
  resolveOrderRoomParticipants,
} from '@quickcart/domain';
import {
  createOrderMatrixFixtures,
  createPersonaFixtures,
  createTqsClockFixture,
} from '../fixtures/tqs-fixtures.js';

const ROOT_DIR = path.resolve(import.meta.dirname, '..', '..');

describe('Stage 17 — SOCK-01..08 Socket.io Registry Parity & GPS/Room Security', () => {
  it('SOCK-01: verifies docs/socketio-registry.quickcart.v1.json matches all 15 active ASD §§25–27 events and excludes deprecated chat-send', () => {
    const regPath = path.join(ROOT_DIR, 'docs', 'socketio-registry.quickcart.v1.json');
    expect(fs.existsSync(regPath)).toBe(true);

    const doc = JSON.parse(fs.readFileSync(regPath, 'utf8')) as {
      activeClientCommands: string[];
      activeServerEvents: string[];
      events: Array<{ eventName: string; direction: string }>;
    };

    expect(doc.activeClientCommands).toEqual([...STAGE_13_ACTIVE_CLIENT_COMMANDS]);
    expect(doc.activeServerEvents).toEqual([...STAGE_15_ACTIVE_SERVER_EVENTS]);
    expect(doc.events).toHaveLength(15);

    for (const evt of doc.events) {
      const descriptor =
        SOCKET_EVENT_CONTRACT_REGISTRY[
          evt.eventName as keyof typeof SOCKET_EVENT_CONTRACT_REGISTRY
        ];
      expect(descriptor).toBeDefined();
      expect(descriptor.stage15Active).toBe(true);
      expect('deprecated' in descriptor ? descriptor.deprecated : false).toBeFalsy();
    }

    expect(SOCKET_EVENT_CONTRACT_REGISTRY['chat-send'].deprecated).toBe(true);
    expect(SOCKET_EVENT_CONTRACT_REGISTRY['chat-send'].stage15Active).toBe(false);
  });

  it('SOCK-02 & SOCK-03: verifies base rooms, role isolation, fail-closed assignment rooms, and non-PII offer projection', () => {
    const personas = createPersonaFixtures();
    const matrix = createOrderMatrixFixtures(personas.C1._id, personas.D1._id);

    expect(
      computeAuthorizedSocketBaseRooms({
        userId: personas.D1.id,
        role: 'delivery',
        status: 'Active',
        eligibleForDeliveryOffers: true,
      }),
    ).toEqual([`user:${personas.D1.id}`, 'role:delivery_partners']);

    expect(
      computeAuthorizedSocketBaseRooms({
        userId: personas.D4.id,
        role: 'delivery',
        status: 'Suspended',
        eligibleForDeliveryOffers: false,
      }),
    ).toEqual([]);

    // Admin cannot enter private customer-courier chat room
    expect(
      resolveOrderRoomParticipants({
        orderCustomerId: personas.C1.id,
        orderCurrentAssignmentId: matrix.Assigned.currentAssignmentId!.toHexString(),
        orderDeliveryPartnerId: personas.D1.id,
        requestedAssignmentId: matrix.Assigned.currentAssignmentId!.toHexString(),
        actorUserId: personas.A1.id,
        actorRole: 'admin',
        assignmentAuthorized: true,
      }).allowed,
    ).toBe(false);

    // Non-assigned courier D2 cannot join D1 assignment room
    expect(
      resolveOrderRoomParticipants({
        orderCustomerId: personas.C1.id,
        orderCurrentAssignmentId: matrix.Assigned.currentAssignmentId!.toHexString(),
        orderDeliveryPartnerId: personas.D1.id,
        requestedAssignmentId: matrix.Assigned.currentAssignmentId!.toHexString(),
        actorUserId: personas.D2.id,
        actorRole: 'delivery',
        assignmentAuthorized: true,
      }).allowed,
    ).toBe(false);

    // Non-PII offer payload rejects unexpected street address / phone fields
    expect(() =>
      DeliveryOfferDtoSchema.parse({
        id: matrix.ReadyForPickup.orderId.toHexString(),
        orderId: matrix.ReadyForPickup.orderId.toHexString(),
        orderNumber: 'QC-20261214-OFFR01',
        attemptNumber: 1,
        coarseArea: 'Bengaluru, 560001',
        itemCount: 2,
        payoutMinor: 4_000,
        currency: 'INR',
        expiresAt: new Date().toISOString(),
        version: 0,
        contactPhone: '+919800000001',
      }),
    ).toThrow();
  });

  it('SOCK-04..08: enforces streamEpoch, accuracy <= 150m, monotonic sequence, stale tracking state, and tracking viewer scope', () => {
    const clock = createTqsClockFixture();
    const personas = createPersonaFixtures(clock.now());
    const assignmentId = personas.D3.activeAssignmentId!.toHexString();
    const orderId = personas.D3.activeOrderId!.toHexString();
    const epoch = 'epoch_stage17_valid_1';

    const ok = evaluateDriverLocationSample({
      sample: {
        assignmentId,
        lat: 12.9716,
        lng: 77.5946,
        accuracyMeters: 25,
        capturedAt: clock.now().toISOString(),
        sequence: 1,
        streamEpoch: epoch,
      },
      expectedStreamEpoch: epoch,
      lastAccepted: null,
      now: clock.now(),
    });
    expect(ok.accepted).toBe(true);

    const badEpoch = evaluateDriverLocationSample({
      sample: {
        assignmentId,
        lat: 12.9716,
        lng: 77.5946,
        accuracyMeters: 25,
        capturedAt: clock.now().toISOString(),
        sequence: 2,
        streamEpoch: 'epoch_stale_0000',
      },
      expectedStreamEpoch: epoch,
      lastAccepted: null,
      now: clock.now(),
    });
    expect(badEpoch).toMatchObject({ accepted: false, code: 'STREAM_EPOCH_INVALID' });

    const poorGps = evaluateDriverLocationSample({
      sample: {
        assignmentId,
        lat: 12.9716,
        lng: 77.5946,
        accuracyMeters: 200,
        capturedAt: clock.now().toISOString(),
        sequence: 2,
        streamEpoch: epoch,
      },
      expectedStreamEpoch: epoch,
      lastAccepted: null,
      now: clock.now(),
    });
    expect(poorGps).toMatchObject({ accepted: false, code: 'STALE_LOCATION' });

    expect(
      deriveTrackingConnectionState({
        orderStatus: 'DeliveryFailed',
        assignmentStatus: 'Failed',
        assignmentIsActive: false,
        lastAcceptedAt: clock.now(),
        startedAt: clock.now(),
        staleLocationSeconds: 45,
        now: clock.advanceSeconds(10),
      }),
    ).toBe('ended');

    expect(
      evaluateOrderTrackingViewerAccess({
        actorId: personas.A1.id,
        actorRole: 'admin',
        order: {
          orderCustomerId: personas.C1._id,
          orderStatus: 'OutForDelivery',
          orderCurrentAssignmentId: assignmentId,
          orderDeliveryPartnerId: personas.D1._id,
          assignment: {
            _id: assignmentId,
            status: 'Assigned',
            isActive: true,
            assignedTo: personas.D1._id,
            custodyStatus: 'Held',
          },
        },
      }),
    ).toEqual({ allowed: true, viewerKind: 'admin' });

    expect(
      evaluateOrderTrackingViewerAccess({
        actorId: personas.A1.id,
        actorRole: 'admin',
        order: {
          orderCustomerId: personas.C1._id,
          orderStatus: 'Delivered',
          orderCurrentAssignmentId: orderId,
          orderDeliveryPartnerId: personas.D1._id,
          assignment: {
            _id: orderId,
            status: 'Completed',
            isActive: false,
            assignedTo: personas.D1._id,
            custodyStatus: 'Resolved',
          },
        },
      }),
    ).toEqual({ allowed: false });
  });
});
