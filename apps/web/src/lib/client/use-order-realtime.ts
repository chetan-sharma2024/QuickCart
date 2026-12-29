'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  applyRealtimeOrderEventToState,
  createOrderTrackingState,
  reconcileRestSnapshotWithBufferedEvents,
  type OrderRealtimeTrackingState,
  type OrderStatus,
  type OrderStatusUpdatedEventPayload,
} from '@quickcart/contracts';
import { useSocketContext } from '@/components/providers/SocketProvider';

export interface TrackedOrderTarget {
  orderId: string;
  status: OrderStatus;
  version: number;
  updatedAt: string;
}

export interface UseSingleOrderRealtimeRecoveryOptions {
  order: TrackedOrderTarget;
  fetchAuthoritativeSnapshot: () => Promise<TrackedOrderTarget | null>;
  onLiveOrderPatch: (patch: {
    status: OrderStatus;
    version: number;
    updatedAt: string;
    needsAllowedActionsRefresh: boolean;
  }) => void;
}

export interface UseSingleOrderRealtimeRecoveryResult {
  recovering: boolean;
  recoveryFailed: boolean;
  needsAllowedActionsRefresh: boolean;
  clearAllowedActionsWarning: () => void;
  triggerSnapshotRecovery: () => Promise<void>;
}

/**
 * Single-order recovery coordinator for C10 and M03.
 * Buffers Socket.io `order-status-updated` events while an authoritative REST fetch
 * is in flight, deduplicates by `eventId` and `version`, detects version gaps, and never
 * lets a stale REST response overwrite newer accepted client state.
 */
export function useSingleOrderRealtimeRecovery(
  options: UseSingleOrderRealtimeRecoveryOptions,
): UseSingleOrderRealtimeRecoveryResult {
  const { recoveryEpoch, subscribeOrderEvents, subscribePrincipalReset } = useSocketContext();

  const trackingRef = useRef<OrderRealtimeTrackingState>(
    createOrderTrackingState({
      orderId: options.order.orderId,
      status: options.order.status,
      version: options.order.version,
      updatedAt: options.order.updatedAt,
    }),
  );
  const bufferedEventsRef = useRef<OrderStatusUpdatedEventPayload[]>([]);
  const recoveringRef = useRef<boolean>(false);

  const [recovering, setRecovering] = useState(false);
  const [recoveryFailed, setRecoveryFailed] = useState(false);
  const [needsAllowedActionsRefresh, setNeedsAllowedActionsRefresh] = useState(false);

  const fetchSnapshotRef = useRef(options.fetchAuthoritativeSnapshot);
  const onLivePatchRef = useRef(options.onLiveOrderPatch);

  useEffect(() => {
    fetchSnapshotRef.current = options.fetchAuthoritativeSnapshot;
    onLivePatchRef.current = options.onLiveOrderPatch;
  });

  useEffect(() => {
    const current = trackingRef.current;
    if (current.orderId !== options.order.orderId) {
      trackingRef.current = createOrderTrackingState(options.order);
      bufferedEventsRef.current = [];
      setNeedsAllowedActionsRefresh(false);
      setRecoveryFailed(false);
      return;
    }

    if (options.order.version > current.version) {
      trackingRef.current = {
        ...current,
        status: options.order.status,
        version: options.order.version,
        updatedAt: options.order.updatedAt,
        needsAllowedActionsRefresh: false,
        needsSnapshotRecovery: false,
      };
      setNeedsAllowedActionsRefresh(false);
    }
  }, [options.order]);

  const runRecoveryFetch = useCallback((initialDepth = 0): Promise<void> => {
    const execute = async (depth: number): Promise<void> => {
      if (recoveringRef.current) {
        return;
      }
      recoveringRef.current = true;
      setRecovering(true);
      setRecoveryFailed(false);

      try {
        const restSnapshot = await fetchSnapshotRef.current();
        if (!restSnapshot) {
          setRecoveryFailed(true);
          return;
        }

        const buffered = bufferedEventsRef.current.splice(0);
        const reconciled = reconcileRestSnapshotWithBufferedEvents({
          restSnapshot,
          currentState: trackingRef.current,
          bufferedEvents: buffered,
        });

        trackingRef.current = reconciled.state;
        setNeedsAllowedActionsRefresh(reconciled.state.needsAllowedActionsRefresh);
        onLivePatchRef.current({
          status: reconciled.state.status,
          version: reconciled.state.version,
          updatedAt: reconciled.state.updatedAt,
          needsAllowedActionsRefresh: reconciled.state.needsAllowedActionsRefresh,
        });

        if (reconciled.gapDetected && depth < 1) {
          recoveringRef.current = false;
          await execute(depth + 1);
        }
      } catch {
        setRecoveryFailed(true);
      } finally {
        recoveringRef.current = false;
        setRecovering(false);
      }
    };

    return execute(initialDepth);
  }, []);

  useEffect(() => {
    const unsubscribeEvents = subscribeOrderEvents((event) => {
      if (event.orderId !== trackingRef.current.orderId) {
        return;
      }

      if (recoveringRef.current) {
        bufferedEventsRef.current.push(event);
        return;
      }

      const applied = applyRealtimeOrderEventToState(trackingRef.current, event);
      trackingRef.current = applied.state;

      if (applied.applied) {
        setNeedsAllowedActionsRefresh(applied.state.needsAllowedActionsRefresh);
        onLivePatchRef.current({
          status: applied.state.status,
          version: applied.state.version,
          updatedAt: applied.state.updatedAt,
          needsAllowedActionsRefresh: applied.state.needsAllowedActionsRefresh,
        });
        if (applied.state.needsAllowedActionsRefresh) {
          void runRecoveryFetch(0);
        }
      } else if (applied.gapDetected) {
        void runRecoveryFetch(0);
      }
    });

    const unsubscribeReset = subscribePrincipalReset(() => {
      bufferedEventsRef.current = [];
      recoveringRef.current = false;
      setRecovering(false);
      setRecoveryFailed(false);
      setNeedsAllowedActionsRefresh(false);
    });

    return () => {
      unsubscribeEvents();
      unsubscribeReset();
    };
  }, [subscribeOrderEvents, subscribePrincipalReset, runRecoveryFetch]);

  useEffect(() => {
    if (recoveryEpoch > 0) {
      void runRecoveryFetch(0);
    }
  }, [recoveryEpoch, runRecoveryFetch]);

  return {
    recovering,
    recoveryFailed,
    needsAllowedActionsRefresh,
    clearAllowedActionsWarning: () => setNeedsAllowedActionsRefresh(false),
    triggerSnapshotRecovery: () => runRecoveryFetch(0),
  };
}

export interface UseOrderListRealtimeRecoveryOptions {
  trackedOrders: ReadonlyArray<TrackedOrderTarget>;
  fetchAuthoritativeList: () => Promise<TrackedOrderTarget[] | null>;
  onApplyLiveOrderPatch: (patch: {
    orderId: string;
    status: OrderStatus;
    version: number;
    updatedAt: string;
    needsAllowedActionsRefresh: boolean;
  }) => void;
}

export function useOrderListRealtimeRecovery(options: UseOrderListRealtimeRecoveryOptions): {
  recovering: boolean;
  recoveryFailed: boolean;
  triggerListRecovery: () => Promise<void>;
} {
  const { recoveryEpoch, subscribeOrderEvents, subscribePrincipalReset } = useSocketContext();

  const stateMapRef = useRef<Map<string, OrderRealtimeTrackingState>>(new Map());
  const bufferedEventsRef = useRef<OrderStatusUpdatedEventPayload[]>([]);
  const recoveringRef = useRef<boolean>(false);

  const [recovering, setRecovering] = useState(false);
  const [recoveryFailed, setRecoveryFailed] = useState(false);

  const fetchListRef = useRef(options.fetchAuthoritativeList);
  const onPatchRef = useRef(options.onApplyLiveOrderPatch);

  useEffect(() => {
    fetchListRef.current = options.fetchAuthoritativeList;
    onPatchRef.current = options.onApplyLiveOrderPatch;
  });

  useEffect(() => {
    const nextMap = new Map<string, OrderRealtimeTrackingState>();
    for (const row of options.trackedOrders) {
      const existing = stateMapRef.current.get(row.orderId);
      if (existing && existing.version > row.version) {
        nextMap.set(row.orderId, existing);
      } else {
        nextMap.set(
          row.orderId,
          createOrderTrackingState({
            orderId: row.orderId,
            status: row.status,
            version: row.version,
            updatedAt: row.updatedAt,
            seenEventIds: existing?.seenEventIds,
          }),
        );
      }
    }
    stateMapRef.current = nextMap;
  }, [options.trackedOrders]);

  const runListRecovery = useCallback((initialDepth = 0): Promise<void> => {
    const execute = async (depth: number): Promise<void> => {
      if (recoveringRef.current) {
        return;
      }
      recoveringRef.current = true;
      setRecovering(true);
      setRecoveryFailed(false);

      try {
        const rows = await fetchListRef.current();
        if (!rows) {
          setRecoveryFailed(true);
          return;
        }

        const buffered = bufferedEventsRef.current.splice(0);
        let anyGap = false;

        for (const row of rows) {
          const reconciled = reconcileRestSnapshotWithBufferedEvents({
            restSnapshot: row,
            currentState: stateMapRef.current.get(row.orderId),
            bufferedEvents: buffered,
          });
          stateMapRef.current.set(row.orderId, reconciled.state);
          if (reconciled.replayedCount > 0 || !reconciled.acceptedRestSnapshot) {
            onPatchRef.current({
              orderId: row.orderId,
              status: reconciled.state.status,
              version: reconciled.state.version,
              updatedAt: reconciled.state.updatedAt,
              needsAllowedActionsRefresh: reconciled.state.needsAllowedActionsRefresh,
            });
          }
          if (reconciled.gapDetected) {
            anyGap = true;
          }
        }

        if (anyGap && depth < 1) {
          recoveringRef.current = false;
          await execute(depth + 1);
        }
      } catch {
        setRecoveryFailed(true);
      } finally {
        recoveringRef.current = false;
        setRecovering(false);
      }
    };

    return execute(initialDepth);
  }, []);

  useEffect(() => {
    const unsubscribeEvents = subscribeOrderEvents((event) => {
      if (recoveringRef.current) {
        bufferedEventsRef.current.push(event);
        return;
      }

      const existing = stateMapRef.current.get(event.orderId);
      if (!existing) {
        // Order not currently visible in the current filtered list: trigger background list sync if needed.
        void runListRecovery(0);
        return;
      }

      const applied = applyRealtimeOrderEventToState(existing, event);
      stateMapRef.current.set(event.orderId, applied.state);

      if (applied.applied) {
        onPatchRef.current({
          orderId: event.orderId,
          status: applied.state.status,
          version: applied.state.version,
          updatedAt: applied.state.updatedAt,
          needsAllowedActionsRefresh: applied.state.needsAllowedActionsRefresh,
        });
        if (applied.state.needsAllowedActionsRefresh) {
          void runListRecovery(0);
        }
      } else if (applied.gapDetected) {
        void runListRecovery(0);
      }
    });

    const unsubscribeReset = subscribePrincipalReset(() => {
      stateMapRef.current.clear();
      bufferedEventsRef.current = [];
      recoveringRef.current = false;
      setRecovering(false);
      setRecoveryFailed(false);
    });

    return () => {
      unsubscribeEvents();
      unsubscribeReset();
    };
  }, [subscribeOrderEvents, subscribePrincipalReset, runListRecovery]);

  useEffect(() => {
    if (recoveryEpoch > 0) {
      void runListRecovery(0);
    }
  }, [recoveryEpoch, runListRecovery]);

  return {
    recovering,
    recoveryFailed,
    triggerListRecovery: () => runListRecovery(0),
  };
}
