import type { OrderStatus } from './enums.js';
import type { OrderStatusUpdatedEventPayload } from './realtime.js';

export const MAX_RETAINED_SOCKET_EVENT_IDS = 64;

export interface OrderRealtimeTrackingState {
  orderId: string;
  status: OrderStatus;
  version: number;
  updatedAt: string;
  seenEventIds: string[];
  needsAllowedActionsRefresh: boolean;
  needsSnapshotRecovery: boolean;
}

export type RealtimeEventApplyReason =
  | 'applied'
  | 'order_mismatch'
  | 'duplicate_event_id'
  | 'stale_or_duplicate_version'
  | 'version_gap';

export interface ApplyRealtimeEventResult {
  state: OrderRealtimeTrackingState;
  applied: boolean;
  gapDetected: boolean;
  reason: RealtimeEventApplyReason;
}

export function appendBoundedEventId(seenEventIds: readonly string[], eventId: string): string[] {
  if (seenEventIds.includes(eventId)) {
    return [...seenEventIds];
  }
  const next = [...seenEventIds, eventId];
  if (next.length > MAX_RETAINED_SOCKET_EVENT_IDS) {
    return next.slice(next.length - MAX_RETAINED_SOCKET_EVENT_IDS);
  }
  return next;
}

export function createOrderTrackingState(snapshot: {
  orderId: string;
  status: OrderStatus;
  version: number;
  updatedAt: string;
  seenEventIds?: readonly string[];
}): OrderRealtimeTrackingState {
  return {
    orderId: snapshot.orderId,
    status: snapshot.status,
    version: snapshot.version,
    updatedAt: snapshot.updatedAt,
    seenEventIds: snapshot.seenEventIds ? [...snapshot.seenEventIds] : [],
    needsAllowedActionsRefresh: false,
    needsSnapshotRecovery: false,
  };
}

export function applyRealtimeOrderEventToState(
  state: OrderRealtimeTrackingState,
  event: OrderStatusUpdatedEventPayload,
): ApplyRealtimeEventResult {
  if (event.orderId !== state.orderId) {
    return {
      state,
      applied: false,
      gapDetected: false,
      reason: 'order_mismatch',
    };
  }

  if (state.seenEventIds.includes(event.eventId)) {
    return {
      state,
      applied: false,
      gapDetected: false,
      reason: 'duplicate_event_id',
    };
  }

  if (event.version <= state.version) {
    return {
      state: {
        ...state,
        seenEventIds: appendBoundedEventId(state.seenEventIds, event.eventId),
      },
      applied: false,
      gapDetected: false,
      reason: 'stale_or_duplicate_version',
    };
  }

  if (event.version > state.version + 1) {
    return {
      state: {
        ...state,
        seenEventIds: appendBoundedEventId(state.seenEventIds, event.eventId),
        needsSnapshotRecovery: true,
      },
      applied: false,
      gapDetected: true,
      reason: 'version_gap',
    };
  }

  const statusChanged = event.status !== state.status;
  return {
    state: {
      orderId: state.orderId,
      status: event.status,
      version: event.version,
      updatedAt: event.updatedAt,
      seenEventIds: appendBoundedEventId(state.seenEventIds, event.eventId),
      needsAllowedActionsRefresh: state.needsAllowedActionsRefresh || statusChanged,
      needsSnapshotRecovery: false,
    },
    applied: true,
    gapDetected: false,
    reason: 'applied',
  };
}

export function reconcileRestSnapshotWithBufferedEvents(input: {
  restSnapshot: {
    orderId: string;
    status: OrderStatus;
    version: number;
    updatedAt: string;
  };
  currentState?: OrderRealtimeTrackingState | null;
  bufferedEvents?: readonly OrderStatusUpdatedEventPayload[];
}): {
  state: OrderRealtimeTrackingState;
  acceptedRestSnapshot: boolean;
  replayedCount: number;
  gapDetected: boolean;
} {
  const { restSnapshot, currentState, bufferedEvents = [] } = input;
  const mergedSeenIds = currentState ? [...currentState.seenEventIds] : [];

  let baseState: OrderRealtimeTrackingState;
  let acceptedRestSnapshot = true;

  if (
    currentState &&
    currentState.orderId === restSnapshot.orderId &&
    currentState.version > restSnapshot.version
  ) {
    // Never overwrite newer accepted client state with an older REST response.
    baseState = {
      ...currentState,
      seenEventIds: mergedSeenIds,
    };
    acceptedRestSnapshot = false;
  } else {
    baseState = {
      orderId: restSnapshot.orderId,
      status: restSnapshot.status,
      version: restSnapshot.version,
      updatedAt: restSnapshot.updatedAt,
      seenEventIds: mergedSeenIds,
      needsAllowedActionsRefresh: false,
      needsSnapshotRecovery: false,
    };
  }

  const orderedEvents = bufferedEvents
    .filter((event) => event.orderId === restSnapshot.orderId)
    .slice()
    .sort((left, right) => {
      if (left.version !== right.version) {
        return left.version - right.version;
      }
      return left.eventId.localeCompare(right.eventId);
    });

  let state = baseState;
  let replayedCount = 0;
  let gapDetected = false;

  for (const event of orderedEvents) {
    const outcome = applyRealtimeOrderEventToState(state, event);
    state = outcome.state;
    if (outcome.applied) {
      replayedCount += 1;
    }
    if (outcome.gapDetected) {
      gapDetected = true;
    }
  }

  return {
    state,
    acceptedRestSnapshot,
    replayedCount,
    gapDetected,
  };
}

export function computeReconnectDelayMs(
  attempt: number,
  options: {
    baseDelayMs?: number;
    maxDelayMs?: number;
    jitterRatio?: number;
    randomFn?: () => number;
  } = {},
): number {
  const boundedAttempt = Math.max(0, Math.min(10, Math.floor(attempt)));
  const baseDelayMs = options.baseDelayMs ?? 750;
  const maxDelayMs = options.maxDelayMs ?? 15_000;
  const jitterRatio = options.jitterRatio ?? 0.2;
  const randomFn = options.randomFn ?? Math.random;

  const exponential = Math.min(maxDelayMs, baseDelayMs * 2 ** boundedAttempt);
  const jitterSpan = exponential * jitterRatio;
  const offset = (randomFn() * 2 - 1) * jitterSpan;
  return Math.max(250, Math.min(maxDelayMs, Math.round(exponential + offset)));
}
