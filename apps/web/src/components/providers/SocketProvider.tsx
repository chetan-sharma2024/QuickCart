'use client';

import { useSession } from 'next-auth/react';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { io, type Socket } from 'socket.io-client';
import {
  AccessRevokedEventPayloadSchema,
  AssignmentRevokedEventPayloadSchema,
  AssignmentTakenEventPayloadSchema,
  ChatMessageDtoSchema,
  CourierLocationUpdatedEventPayloadSchema,
  DEFAULT_SOCKET_ACK_TIMEOUT_MS,
  DEFAULT_SOCKET_HEARTBEAT_INTERVAL_MS,
  DriverLocationUpdateAckDataSchema,
  JoinOrderRoomAckDataSchema,
  NewDeliveryRequestEventPayloadSchema,
  OrderStatusUpdatedEventPayloadSchema,
  SocketChatReadUpdatedPayloadSchema,
  SocketHeartbeatAckDataSchema,
  SocketNotificationCreatedPayloadSchema,
  TrackingStaleEventPayloadSchema,
  computeReconnectDelayMs,
  type AccessRevokedEventPayload,
  type AccessRevokedReason,
  type AssignmentRevokedEventPayload,
  type AssignmentTakenEventPayload,
  type ChatMessageDto,
  type CourierLocationUpdatedEventPayload,
  type DriverLocationUpdateAckData,
  type DriverLocationUpdatePayload,
  type JoinOrderRoomInput,
  type NewDeliveryRequestEventPayload,
  type OrderStatusUpdatedEventPayload,
  type OrderUiConnectionState,
  type SocketChatReadUpdatedPayload,
  type SocketChatSendPayload,
  type SocketHeartbeatAckData,
  type SocketNotificationCreatedPayload,
  type SocketTokenResponseDto,
  type SubscribeTrackingInput,
  type TrackingStaleEventPayload,
} from '@quickcart/contracts';
import { ApiRequestError, apiFetch } from '@/lib/client/api';

const MAX_RECONNECT_ATTEMPTS = 8;
const MAX_SEEN_NOTIFICATION_EVENT_IDS = 250;

type OrderEventListener = (event: OrderStatusUpdatedEventPayload) => void;
type DeliveryRequestListener = (event: NewDeliveryRequestEventPayload) => void;
type AssignmentTakenListener = (event: AssignmentTakenEventPayload) => void;
type AssignmentRevokedListener = (event: AssignmentRevokedEventPayload) => void;
type AssignmentAccessRevokedListener = (event: AccessRevokedEventPayload) => void;
type CourierLocationListener = (event: CourierLocationUpdatedEventPayload) => void;
type TrackingStaleListener = (event: TrackingStaleEventPayload) => void;
type ChatMessageListener = (message: ChatMessageDto) => void;
type ChatReadUpdatedListener = (event: SocketChatReadUpdatedPayload) => void;
type NotificationCreatedListener = (event: SocketNotificationCreatedPayload) => void;
type PrincipalResetListener = () => void;

export interface SocketContextValue {
  isRealtimeEligible: boolean;
  connectionState: OrderUiConnectionState;
  errorMessage: string | null;
  revocationReason: AccessRevokedReason | null;
  recoveryEpoch: number;
  reconnect: () => void;
  emitHeartbeat: () => Promise<SocketHeartbeatAckData | null>;
  joinOrderRoom: (input: JoinOrderRoomInput) => Promise<{
    ok: boolean;
    trackingEpoch?: string;
    orderVersion?: number;
    canSend?: boolean;
    errorMessage?: string;
  }>;
  subscribeTracking: (
    input: SubscribeTrackingInput,
  ) => Promise<{ ok: boolean; errorMessage?: string }>;
  emitDriverLocationUpdate: (payload: DriverLocationUpdatePayload) => Promise<{
    ok: boolean;
    data?: DriverLocationUpdateAckData;
    code?: string;
    errorMessage?: string;
  }>;
  sendChatMessage: (payload: SocketChatSendPayload) => Promise<{
    ok: boolean;
    data?: ChatMessageDto;
    code?: string;
    errorMessage?: string;
    timedOut?: boolean;
  }>;
  subscribeOrderEvents: (listener: OrderEventListener) => () => void;
  subscribeDeliveryRequests: (listener: DeliveryRequestListener) => () => void;
  subscribeAssignmentTaken: (listener: AssignmentTakenListener) => () => void;
  subscribeAssignmentRevoked: (listener: AssignmentRevokedListener) => () => void;
  subscribeAssignmentAccessRevoked: (listener: AssignmentAccessRevokedListener) => () => void;
  subscribeCourierLocationUpdated: (listener: CourierLocationListener) => () => void;
  subscribeTrackingStale: (listener: TrackingStaleListener) => () => void;
  subscribeChatMessages: (listener: ChatMessageListener) => () => void;
  subscribeChatReadUpdated: (listener: ChatReadUpdatedListener) => () => void;
  subscribeNotificationCreated: (listener: NotificationCreatedListener) => () => void;
  subscribePrincipalReset: (listener: PrincipalResetListener) => () => void;
}

const SocketContext = createContext<SocketContextValue | null>(null);

function resolveClientSocketUrl(): string | null {
  const configured = process.env.NEXT_PUBLIC_SOCKET_URL?.trim();
  if (configured && configured.length > 0) {
    return configured;
  }
  if (process.env.NODE_ENV !== 'production') {
    return 'http://localhost:4000';
  }
  if (typeof window !== 'undefined') {
    const host = window.location.hostname;
    if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]') {
      return 'http://localhost:4000';
    }
  }
  return null;
}

function isNonRecoverableTokenError(code: string): boolean {
  return (
    code === 'UNAUTHENTICATED' ||
    code === 'SESSION_REVOKED' ||
    code === 'ACCOUNT_SUSPENDED' ||
    code === 'ACCOUNT_NOT_ACTIVE' ||
    code === 'FORBIDDEN' ||
    code === 'CSRF_MISMATCH'
  );
}

export function SocketProvider({ children }: { children: ReactNode }) {
  const { data: session, status: sessionStatus } = useSession();

  const userId = session?.user?.id ?? '';
  const sessionId = session?.user?.sid ?? '';
  const sessionVersion = session?.user?.sessionVersion ?? 0;
  const userStatus = session?.user?.status ?? 'PendingActivation';
  const userRole = session?.user?.role ?? 'customer';

  const isRealtimeEligible = Boolean(
    sessionStatus === 'authenticated' && userId && sessionId && userStatus === 'Active',
  );
  const principalKey = isRealtimeEligible
    ? `${userId}:${sessionId}:${sessionVersion}:${userRole}`
    : '';

  const orderListenersRef = useRef<Set<OrderEventListener>>(new Set());
  const deliveryRequestListenersRef = useRef<Set<DeliveryRequestListener>>(new Set());
  const assignmentTakenListenersRef = useRef<Set<AssignmentTakenListener>>(new Set());
  const assignmentRevokedListenersRef = useRef<Set<AssignmentRevokedListener>>(new Set());
  const assignmentAccessRevokedListenersRef = useRef<Set<AssignmentAccessRevokedListener>>(
    new Set(),
  );
  const courierLocationListenersRef = useRef<Set<CourierLocationListener>>(new Set());
  const trackingStaleListenersRef = useRef<Set<TrackingStaleListener>>(new Set());
  const chatMessageListenersRef = useRef<Set<ChatMessageListener>>(new Set());
  const chatReadUpdatedListenersRef = useRef<Set<ChatReadUpdatedListener>>(new Set());
  const notificationCreatedListenersRef = useRef<Set<NotificationCreatedListener>>(new Set());
  const resetListenersRef = useRef<Set<PrincipalResetListener>>(new Set());

  const subscribeOrderEvents = useCallback((listener: OrderEventListener): (() => void) => {
    orderListenersRef.current.add(listener);
    return () => {
      orderListenersRef.current.delete(listener);
    };
  }, []);

  const subscribeDeliveryRequests = useCallback(
    (listener: DeliveryRequestListener): (() => void) => {
      deliveryRequestListenersRef.current.add(listener);
      return () => {
        deliveryRequestListenersRef.current.delete(listener);
      };
    },
    [],
  );

  const subscribeAssignmentTaken = useCallback(
    (listener: AssignmentTakenListener): (() => void) => {
      assignmentTakenListenersRef.current.add(listener);
      return () => {
        assignmentTakenListenersRef.current.delete(listener);
      };
    },
    [],
  );

  const subscribeAssignmentRevoked = useCallback(
    (listener: AssignmentRevokedListener): (() => void) => {
      assignmentRevokedListenersRef.current.add(listener);
      return () => {
        assignmentRevokedListenersRef.current.delete(listener);
      };
    },
    [],
  );

  const subscribeAssignmentAccessRevoked = useCallback(
    (listener: AssignmentAccessRevokedListener): (() => void) => {
      assignmentAccessRevokedListenersRef.current.add(listener);
      return () => {
        assignmentAccessRevokedListenersRef.current.delete(listener);
      };
    },
    [],
  );

  const subscribeCourierLocationUpdated = useCallback(
    (listener: CourierLocationListener): (() => void) => {
      courierLocationListenersRef.current.add(listener);
      return () => {
        courierLocationListenersRef.current.delete(listener);
      };
    },
    [],
  );

  const subscribeTrackingStale = useCallback((listener: TrackingStaleListener): (() => void) => {
    trackingStaleListenersRef.current.add(listener);
    return () => {
      trackingStaleListenersRef.current.delete(listener);
    };
  }, []);

  const subscribeChatMessages = useCallback((listener: ChatMessageListener): (() => void) => {
    chatMessageListenersRef.current.add(listener);
    return () => {
      chatMessageListenersRef.current.delete(listener);
    };
  }, []);

  const subscribeChatReadUpdated = useCallback(
    (listener: ChatReadUpdatedListener): (() => void) => {
      chatReadUpdatedListenersRef.current.add(listener);
      return () => {
        chatReadUpdatedListenersRef.current.delete(listener);
      };
    },
    [],
  );

  const subscribeNotificationCreated = useCallback(
    (listener: NotificationCreatedListener): (() => void) => {
      notificationCreatedListenersRef.current.add(listener);
      return () => {
        notificationCreatedListenersRef.current.delete(listener);
      };
    },
    [],
  );

  const subscribePrincipalReset = useCallback((listener: PrincipalResetListener): (() => void) => {
    resetListenersRef.current.add(listener);
    return () => {
      resetListenersRef.current.delete(listener);
    };
  }, []);

  const notifyPrincipalReset = useCallback((): void => {
    for (const listener of resetListenersRef.current) {
      try {
        listener();
      } catch {
        // Keep other listeners resilient across account switch teardown.
      }
    }
  }, []);

  const dispatchOrderEvent = useCallback((event: OrderStatusUpdatedEventPayload): void => {
    for (const listener of orderListenersRef.current) {
      listener(event);
    }
  }, []);

  const dispatchDeliveryRequestEvent = useCallback(
    (event: NewDeliveryRequestEventPayload): void => {
      for (const listener of deliveryRequestListenersRef.current) {
        listener(event);
      }
    },
    [],
  );

  const dispatchAssignmentTakenEvent = useCallback((event: AssignmentTakenEventPayload): void => {
    for (const listener of assignmentTakenListenersRef.current) {
      listener(event);
    }
  }, []);

  const dispatchAssignmentRevokedEvent = useCallback(
    (event: AssignmentRevokedEventPayload): void => {
      for (const listener of assignmentRevokedListenersRef.current) {
        listener(event);
      }
    },
    [],
  );

  const dispatchAssignmentAccessRevokedEvent = useCallback(
    (event: AccessRevokedEventPayload): void => {
      for (const listener of assignmentAccessRevokedListenersRef.current) {
        listener(event);
      }
    },
    [],
  );

  const dispatchCourierLocationUpdatedEvent = useCallback(
    (event: CourierLocationUpdatedEventPayload): void => {
      for (const listener of courierLocationListenersRef.current) {
        listener(event);
      }
    },
    [],
  );

  const dispatchTrackingStaleEvent = useCallback((event: TrackingStaleEventPayload): void => {
    for (const listener of trackingStaleListenersRef.current) {
      listener(event);
    }
  }, []);

  const dispatchChatMessageEvent = useCallback((message: ChatMessageDto): void => {
    for (const listener of chatMessageListenersRef.current) {
      listener(message);
    }
  }, []);

  const dispatchChatReadUpdatedEvent = useCallback((event: SocketChatReadUpdatedPayload): void => {
    for (const listener of chatReadUpdatedListenersRef.current) {
      listener(event);
    }
  }, []);

  const dispatchNotificationCreatedEvent = useCallback(
    (event: SocketNotificationCreatedPayload): void => {
      for (const listener of notificationCreatedListenersRef.current) {
        listener(event);
      }
    },
    [],
  );

  return (
    <PrincipalScopedSocketManager
      key={principalKey || 'signed-out'}
      isRealtimeEligible={isRealtimeEligible}
      subscribeOrderEvents={subscribeOrderEvents}
      subscribeDeliveryRequests={subscribeDeliveryRequests}
      subscribeAssignmentTaken={subscribeAssignmentTaken}
      subscribeAssignmentRevoked={subscribeAssignmentRevoked}
      subscribeAssignmentAccessRevoked={subscribeAssignmentAccessRevoked}
      subscribeCourierLocationUpdated={subscribeCourierLocationUpdated}
      subscribeTrackingStale={subscribeTrackingStale}
      subscribeChatMessages={subscribeChatMessages}
      subscribeChatReadUpdated={subscribeChatReadUpdated}
      subscribeNotificationCreated={subscribeNotificationCreated}
      subscribePrincipalReset={subscribePrincipalReset}
      notifyPrincipalReset={notifyPrincipalReset}
      dispatchOrderEvent={dispatchOrderEvent}
      dispatchDeliveryRequestEvent={dispatchDeliveryRequestEvent}
      dispatchAssignmentTakenEvent={dispatchAssignmentTakenEvent}
      dispatchAssignmentRevokedEvent={dispatchAssignmentRevokedEvent}
      dispatchAssignmentAccessRevokedEvent={dispatchAssignmentAccessRevokedEvent}
      dispatchCourierLocationUpdatedEvent={dispatchCourierLocationUpdatedEvent}
      dispatchTrackingStaleEvent={dispatchTrackingStaleEvent}
      dispatchChatMessageEvent={dispatchChatMessageEvent}
      dispatchChatReadUpdatedEvent={dispatchChatReadUpdatedEvent}
      dispatchNotificationCreatedEvent={dispatchNotificationCreatedEvent}
    >
      {children}
    </PrincipalScopedSocketManager>
  );
}

interface PrincipalScopedSocketManagerProps {
  isRealtimeEligible: boolean;
  subscribeOrderEvents: (listener: OrderEventListener) => () => void;
  subscribeDeliveryRequests: (listener: DeliveryRequestListener) => () => void;
  subscribeAssignmentTaken: (listener: AssignmentTakenListener) => () => void;
  subscribeAssignmentRevoked: (listener: AssignmentRevokedListener) => () => void;
  subscribeAssignmentAccessRevoked: (listener: AssignmentAccessRevokedListener) => () => void;
  subscribeCourierLocationUpdated: (listener: CourierLocationListener) => () => void;
  subscribeTrackingStale: (listener: TrackingStaleListener) => () => void;
  subscribeChatMessages: (listener: ChatMessageListener) => () => void;
  subscribeChatReadUpdated: (listener: ChatReadUpdatedListener) => () => void;
  subscribeNotificationCreated: (listener: NotificationCreatedListener) => () => void;
  subscribePrincipalReset: (listener: PrincipalResetListener) => () => void;
  notifyPrincipalReset: () => void;
  dispatchOrderEvent: (event: OrderStatusUpdatedEventPayload) => void;
  dispatchDeliveryRequestEvent: (event: NewDeliveryRequestEventPayload) => void;
  dispatchAssignmentTakenEvent: (event: AssignmentTakenEventPayload) => void;
  dispatchAssignmentRevokedEvent: (event: AssignmentRevokedEventPayload) => void;
  dispatchAssignmentAccessRevokedEvent: (event: AccessRevokedEventPayload) => void;
  dispatchCourierLocationUpdatedEvent: (event: CourierLocationUpdatedEventPayload) => void;
  dispatchTrackingStaleEvent: (event: TrackingStaleEventPayload) => void;
  dispatchChatMessageEvent: (message: ChatMessageDto) => void;
  dispatchChatReadUpdatedEvent: (event: SocketChatReadUpdatedPayload) => void;
  dispatchNotificationCreatedEvent: (event: SocketNotificationCreatedPayload) => void;
  children: ReactNode;
}

function PrincipalScopedSocketManager({
  isRealtimeEligible,
  subscribeOrderEvents,
  subscribeDeliveryRequests,
  subscribeAssignmentTaken,
  subscribeAssignmentRevoked,
  subscribeAssignmentAccessRevoked,
  subscribeCourierLocationUpdated,
  subscribeTrackingStale,
  subscribeChatMessages,
  subscribeChatReadUpdated,
  subscribeNotificationCreated,
  subscribePrincipalReset,
  notifyPrincipalReset,
  dispatchOrderEvent,
  dispatchDeliveryRequestEvent,
  dispatchAssignmentTakenEvent,
  dispatchAssignmentRevokedEvent,
  dispatchAssignmentAccessRevokedEvent,
  dispatchCourierLocationUpdatedEvent,
  dispatchTrackingStaleEvent,
  dispatchChatMessageEvent,
  dispatchChatReadUpdatedEvent,
  dispatchNotificationCreatedEvent,
  children,
}: PrincipalScopedSocketManagerProps) {
  const [connectionState, setConnectionState] = useState<OrderUiConnectionState>(() =>
    isRealtimeEligible ? 'connecting' : 'disconnected',
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [revocationReason, setRevocationReason] = useState<AccessRevokedReason | null>(null);
  const [recoveryEpoch, setRecoveryEpoch] = useState<number>(0);

  const socketRef = useRef<Socket | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const heartbeatTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const attemptRef = useRef<number>(0);
  const hasConnectedOnceRef = useRef<boolean>(false);
  const needsRecoveryOnNextConnectRef = useRef<boolean>(false);
  const activeGenerationRef = useRef<number>(0);
  const revokedLockRef = useRef<boolean>(false);
  const seenNotificationEventIdsRef = useRef<Set<string>>(new Set());
  const connectFnRef = useRef<(generation: number) => void>(() => undefined);

  const clearTimers = useCallback((): void => {
    if (reconnectTimerRef.current !== null) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (heartbeatTimerRef.current !== null) {
      clearInterval(heartbeatTimerRef.current);
      heartbeatTimerRef.current = null;
    }
  }, []);

  const teardownSocket = useCallback((): void => {
    clearTimers();
    const existing = socketRef.current;
    if (existing) {
      existing.off('connect');
      existing.off('disconnect');
      existing.off('connect_error');
      existing.off('order-status-updated');
      existing.off('new-delivery-request');
      existing.off('assignment-taken');
      existing.off('assignment-revoked');
      existing.off('courier-location-updated');
      existing.off('tracking-stale');
      existing.off('receive-chat-message');
      existing.off('chat-read-updated');
      existing.off('notification-created');
      existing.off('access-revoked');
      existing.disconnect();
      socketRef.current = null;
    }
  }, [clearTimers]);

  const startHeartbeatLoop = useCallback((socket: Socket, generation: number): void => {
    if (heartbeatTimerRef.current !== null) {
      clearInterval(heartbeatTimerRef.current);
      heartbeatTimerRef.current = null;
    }

    const sendHeartbeat = (): void => {
      if (activeGenerationRef.current !== generation || !socket.connected) {
        return;
      }
      socket.timeout(DEFAULT_SOCKET_ACK_TIMEOUT_MS).emit('heartbeat', {}, () => {
        // Ack validated server-side; periodic session revocation triggers access-revoked if invalid.
      });
    };

    heartbeatTimerRef.current = setInterval(sendHeartbeat, DEFAULT_SOCKET_HEARTBEAT_INTERVAL_MS);
  }, []);

  const scheduleReconnect = useCallback((generation: number): void => {
    if (activeGenerationRef.current !== generation || revokedLockRef.current) {
      return;
    }
    if (attemptRef.current >= MAX_RECONNECT_ATTEMPTS) {
      setConnectionState('recovery_failed');
      setErrorMessage('Live connection retry limit reached. Use Retry or Refresh.');
      return;
    }

    const delayMs = computeReconnectDelayMs(attemptRef.current);
    attemptRef.current += 1;
    setConnectionState('disconnected');

    reconnectTimerRef.current = setTimeout(() => {
      if (activeGenerationRef.current !== generation || revokedLockRef.current) {
        return;
      }
      connectFnRef.current(generation);
    }, delayMs);
  }, []);

  const connectWithFreshToken = useCallback(
    (generation: number): void => {
      if (
        activeGenerationRef.current !== generation ||
        !isRealtimeEligible ||
        revokedLockRef.current
      ) {
        return;
      }

      teardownSocket();

      void apiFetch<SocketTokenResponseDto>('/api/auth/socket-token', {
        method: 'POST',
        body: {},
      })
        .then((res) => {
          if (activeGenerationRef.current !== generation || revokedLockRef.current) {
            return;
          }

          let transientToken: string | undefined = res.data.token;
          const socketUrl = resolveClientSocketUrl();
          if (!socketUrl) {
            setConnectionState('recovery_failed');
            setErrorMessage(
              'Live updates are unavailable because the realtime server URL is not configured.',
            );
            return;
          }
          const socket = io(socketUrl, {
            path: '/socket.io',
            transports: ['websocket', 'polling'],
            autoConnect: false,
            reconnection: false,
            timeout: 10_000,
            auth: (cb) => {
              const tokenToSend = transientToken;
              transientToken = undefined;
              cb({ token: tokenToSend });
            },
          });

          socketRef.current = socket;

          socket.on('connect', () => {
            if (activeGenerationRef.current !== generation) {
              socket.disconnect();
              return;
            }
            attemptRef.current = 0;
            setConnectionState('connected');
            setErrorMessage(null);
            setRevocationReason(null);
            startHeartbeatLoop(socket, generation);

            if (hasConnectedOnceRef.current && needsRecoveryOnNextConnectRef.current) {
              needsRecoveryOnNextConnectRef.current = false;
              setRecoveryEpoch((prev) => prev + 1);
            } else {
              hasConnectedOnceRef.current = true;
            }
          });

          socket.on('order-status-updated', (rawPayload: unknown) => {
            if (activeGenerationRef.current !== generation || revokedLockRef.current) {
              return;
            }
            const parsed = OrderStatusUpdatedEventPayloadSchema.safeParse(rawPayload);
            if (!parsed.success) {
              return;
            }
            dispatchOrderEvent(parsed.data);
          });

          socket.on('new-delivery-request', (rawPayload: unknown) => {
            if (activeGenerationRef.current !== generation || revokedLockRef.current) {
              return;
            }
            const parsed = NewDeliveryRequestEventPayloadSchema.safeParse(rawPayload);
            if (!parsed.success) {
              return;
            }
            dispatchDeliveryRequestEvent(parsed.data);
          });

          socket.on('assignment-taken', (rawPayload: unknown) => {
            if (activeGenerationRef.current !== generation || revokedLockRef.current) {
              return;
            }
            const parsed = AssignmentTakenEventPayloadSchema.safeParse(rawPayload);
            if (!parsed.success) {
              return;
            }
            dispatchAssignmentTakenEvent(parsed.data);
          });

          socket.on('assignment-revoked', (rawPayload: unknown) => {
            if (activeGenerationRef.current !== generation || revokedLockRef.current) {
              return;
            }
            const parsed = AssignmentRevokedEventPayloadSchema.safeParse(rawPayload);
            if (!parsed.success) {
              return;
            }
            dispatchAssignmentRevokedEvent(parsed.data);
          });

          socket.on('courier-location-updated', (rawPayload: unknown) => {
            if (activeGenerationRef.current !== generation || revokedLockRef.current) {
              return;
            }
            const parsed = CourierLocationUpdatedEventPayloadSchema.safeParse(rawPayload);
            if (!parsed.success) {
              return;
            }
            dispatchCourierLocationUpdatedEvent(parsed.data);
          });

          socket.on('tracking-stale', (rawPayload: unknown) => {
            if (activeGenerationRef.current !== generation || revokedLockRef.current) {
              return;
            }
            const parsed = TrackingStaleEventPayloadSchema.safeParse(rawPayload);
            if (!parsed.success) {
              return;
            }
            dispatchTrackingStaleEvent(parsed.data);
          });

          socket.on('receive-chat-message', (rawPayload: unknown) => {
            if (activeGenerationRef.current !== generation || revokedLockRef.current) {
              return;
            }
            const parsed = ChatMessageDtoSchema.safeParse(rawPayload);
            if (!parsed.success) {
              return;
            }
            dispatchChatMessageEvent(parsed.data);
          });

          socket.on('chat-read-updated', (rawPayload: unknown) => {
            if (activeGenerationRef.current !== generation || revokedLockRef.current) {
              return;
            }
            const parsed = SocketChatReadUpdatedPayloadSchema.safeParse(rawPayload);
            if (!parsed.success) {
              return;
            }
            dispatchChatReadUpdatedEvent(parsed.data);
          });

          socket.on('notification-created', (rawPayload: unknown) => {
            if (activeGenerationRef.current !== generation || revokedLockRef.current) {
              return;
            }
            const parsed = SocketNotificationCreatedPayloadSchema.safeParse(rawPayload);
            if (!parsed.success) {
              return;
            }
            const seen = seenNotificationEventIdsRef.current;
            if (seen.has(parsed.data.eventId)) {
              return;
            }
            if (seen.size >= MAX_SEEN_NOTIFICATION_EVENT_IDS) {
              seen.clear();
            }
            seen.add(parsed.data.eventId);
            dispatchNotificationCreatedEvent(parsed.data);
          });

          socket.on('access-revoked', (rawPayload: unknown) => {
            if (activeGenerationRef.current !== generation) {
              return;
            }
            const parsed = AccessRevokedEventPayloadSchema.safeParse(rawPayload);
            const reason: AccessRevokedReason = parsed.success
              ? parsed.data.reason
              : 'session_revoked';

            if (parsed.success && parsed.data.scope === 'assignment') {
              dispatchAssignmentAccessRevokedEvent(parsed.data);
              return;
            }

            revokedLockRef.current = true;
            setRevocationReason(reason);
            setConnectionState('recovery_failed');
            setErrorMessage(
              'Your session access was revoked. Sign in again to resume live updates.',
            );
            teardownSocket();
            notifyPrincipalReset();
          });

          socket.on('disconnect', () => {
            if (activeGenerationRef.current !== generation || revokedLockRef.current) {
              return;
            }
            clearTimers();
            needsRecoveryOnNextConnectRef.current = true;
            scheduleReconnect(generation);
          });

          socket.on('connect_error', (err: Error) => {
            if (activeGenerationRef.current !== generation || revokedLockRef.current) {
              return;
            }
            teardownSocket();
            const messageCode = err.message || 'CONNECT_ERROR';
            if (messageCode === 'SESSION_REVOKED' || messageCode === 'ACCOUNT_SUSPENDED') {
              revokedLockRef.current = true;
              setRevocationReason(
                messageCode === 'ACCOUNT_SUSPENDED' ? 'account_suspended' : 'session_revoked',
              );
              setConnectionState('recovery_failed');
              setErrorMessage(
                'Session authorization failed. Sign in again to restore live updates.',
              );
              return;
            }
            needsRecoveryOnNextConnectRef.current = true;
            setErrorMessage(
              `Unable to reach live updates server (${socketUrl}). Retrying automatically...`,
            );
            scheduleReconnect(generation);
          });

          socket.connect();
        })
        .catch((error: unknown) => {
          if (activeGenerationRef.current !== generation || revokedLockRef.current) {
            return;
          }
          if (error instanceof ApiRequestError && isNonRecoverableTokenError(error.code)) {
            revokedLockRef.current = true;
            setConnectionState('recovery_failed');
            setErrorMessage(error.message);
            if (error.code === 'SESSION_REVOKED') {
              setRevocationReason('session_revoked');
            } else if (error.code === 'ACCOUNT_SUSPENDED') {
              setRevocationReason('account_suspended');
            } else if (error.code === 'ACCOUNT_NOT_ACTIVE') {
              setRevocationReason('account_not_active');
            }
            return;
          }
          needsRecoveryOnNextConnectRef.current = true;
          setErrorMessage('Unable to fetch a live session token right now.');
          scheduleReconnect(generation);
        });
    },
    [
      clearTimers,
      dispatchAssignmentAccessRevokedEvent,
      dispatchAssignmentRevokedEvent,
      dispatchAssignmentTakenEvent,
      dispatchChatMessageEvent,
      dispatchChatReadUpdatedEvent,
      dispatchCourierLocationUpdatedEvent,
      dispatchDeliveryRequestEvent,
      dispatchNotificationCreatedEvent,
      dispatchOrderEvent,
      dispatchTrackingStaleEvent,
      isRealtimeEligible,
      notifyPrincipalReset,
      scheduleReconnect,
      startHeartbeatLoop,
      teardownSocket,
    ],
  );

  useEffect(() => {
    connectFnRef.current = connectWithFreshToken;
  }, [connectWithFreshToken]);

  useEffect(() => {
    notifyPrincipalReset();

    if (!isRealtimeEligible) {
      teardownSocket();
      return () => {
        notifyPrincipalReset();
      };
    }

    const generation = activeGenerationRef.current + 1;
    activeGenerationRef.current = generation;
    connectFnRef.current(generation);

    return () => {
      activeGenerationRef.current += 1;
      teardownSocket();
      notifyPrincipalReset();
    };
  }, [isRealtimeEligible, notifyPrincipalReset, teardownSocket]);

  const reconnect = useCallback((): void => {
    if (!isRealtimeEligible || revokedLockRef.current) {
      return;
    }
    attemptRef.current = 0;
    needsRecoveryOnNextConnectRef.current = true;
    setConnectionState('connecting');
    setErrorMessage(null);
    const generation = activeGenerationRef.current + 1;
    activeGenerationRef.current = generation;
    connectWithFreshToken(generation);
  }, [isRealtimeEligible, connectWithFreshToken]);

  useEffect(() => {
    if (!isRealtimeEligible) {
      return;
    }
    const handleOnline = (): void => {
      if (!revokedLockRef.current && (!socketRef.current || !socketRef.current.connected)) {
        needsRecoveryOnNextConnectRef.current = true;
        attemptRef.current = 0;
        setConnectionState('connecting');
        setErrorMessage(null);
        const generation = activeGenerationRef.current + 1;
        activeGenerationRef.current = generation;
        connectFnRef.current(generation);
      }
    };
    window.addEventListener('online', handleOnline);
    return () => {
      window.removeEventListener('online', handleOnline);
    };
  }, [isRealtimeEligible]);

  const emitHeartbeat = useCallback((): Promise<SocketHeartbeatAckData | null> => {
    const socket = socketRef.current;
    if (!socket || !socket.connected || revokedLockRef.current) {
      return Promise.resolve(null);
    }
    return new Promise((resolve) => {
      socket
        .timeout(DEFAULT_SOCKET_ACK_TIMEOUT_MS)
        .emit('heartbeat', {}, (err: unknown, ack: unknown) => {
          if (err || !ack || typeof ack !== 'object') {
            resolve(null);
            return;
          }
          const ackObj = ack as { success?: unknown; data?: unknown };
          if (ackObj.success !== true) {
            resolve(null);
            return;
          }
          const parsed = SocketHeartbeatAckDataSchema.safeParse(ackObj.data);
          resolve(parsed.success ? parsed.data : null);
        });
    });
  }, []);

  const joinOrderRoom = useCallback(
    (
      input: JoinOrderRoomInput,
    ): Promise<{
      ok: boolean;
      trackingEpoch?: string;
      orderVersion?: number;
      canSend?: boolean;
      errorMessage?: string;
    }> => {
      const socket = socketRef.current;
      if (!socket || !socket.connected || revokedLockRef.current) {
        return Promise.resolve({
          ok: false,
          errorMessage: 'Live connection is currently offline.',
        });
      }
      return new Promise((resolve) => {
        socket
          .timeout(DEFAULT_SOCKET_ACK_TIMEOUT_MS)
          .emit('join-order-room', input, (err: unknown, ack: unknown) => {
            if (err) {
              resolve({ ok: false, errorMessage: 'Timed out joining live trip room.' });
              return;
            }
            if (!ack || typeof ack !== 'object') {
              resolve({ ok: false, errorMessage: 'Unexpected response while joining trip room.' });
              return;
            }
            const ackObj = ack as {
              success?: unknown;
              data?: unknown;
              error?: { message?: unknown };
            };
            if (ackObj.success === true) {
              const parsedData = JoinOrderRoomAckDataSchema.safeParse(ackObj.data);
              resolve({
                ok: true,
                ...(parsedData.success && parsedData.data.trackingEpoch
                  ? { trackingEpoch: parsedData.data.trackingEpoch }
                  : {}),
                ...(parsedData.success && parsedData.data.orderVersion !== undefined
                  ? { orderVersion: parsedData.data.orderVersion }
                  : {}),
                ...(parsedData.success && parsedData.data.canSend !== undefined
                  ? { canSend: parsedData.data.canSend }
                  : {}),
              });
              return;
            }
            const errMsg =
              typeof ackObj.error?.message === 'string'
                ? ackObj.error.message
                : 'Access to this assignment room was denied.';
            resolve({ ok: false, errorMessage: errMsg });
          });
      });
    },
    [],
  );

  const subscribeTracking = useCallback(
    (input: SubscribeTrackingInput): Promise<{ ok: boolean; errorMessage?: string }> => {
      const socket = socketRef.current;
      if (!socket || !socket.connected || revokedLockRef.current) {
        return Promise.resolve({
          ok: false,
          errorMessage: 'Live connection is currently offline.',
        });
      }
      return new Promise((resolve) => {
        socket
          .timeout(DEFAULT_SOCKET_ACK_TIMEOUT_MS)
          .emit('subscribe-tracking', input, (err: unknown, ack: unknown) => {
            if (err) {
              resolve({ ok: false, errorMessage: 'Timed out subscribing to live GPS tracking.' });
              return;
            }
            if (!ack || typeof ack !== 'object') {
              resolve({ ok: false, errorMessage: 'Unexpected tracking subscription response.' });
              return;
            }
            const ackObj = ack as {
              success?: unknown;
              error?: { message?: unknown };
            };
            if (ackObj.success === true) {
              resolve({ ok: true });
              return;
            }
            const errMsg =
              typeof ackObj.error?.message === 'string'
                ? ackObj.error.message
                : 'Access to live GPS tracking was denied.';
            resolve({ ok: false, errorMessage: errMsg });
          });
      });
    },
    [],
  );

  const emitDriverLocationUpdate = useCallback(
    (
      payload: DriverLocationUpdatePayload,
    ): Promise<{
      ok: boolean;
      data?: DriverLocationUpdateAckData;
      code?: string;
      errorMessage?: string;
    }> => {
      const socket = socketRef.current;
      if (!socket || !socket.connected || revokedLockRef.current) {
        return Promise.resolve({
          ok: false,
          code: 'UNAVAILABLE',
          errorMessage: 'Live connection is currently offline.',
        });
      }
      return new Promise((resolve) => {
        socket
          .timeout(DEFAULT_SOCKET_ACK_TIMEOUT_MS)
          .emit('driver-location-update', payload, (err: unknown, ack: unknown) => {
            if (err) {
              resolve({
                ok: false,
                code: 'TIMEOUT',
                errorMessage: 'GPS sample acknowledgment timed out.',
              });
              return;
            }
            if (!ack || typeof ack !== 'object') {
              resolve({
                ok: false,
                code: 'INTERNAL_ERROR',
                errorMessage: 'Unexpected response for GPS update.',
              });
              return;
            }
            const ackObj = ack as {
              success?: unknown;
              data?: unknown;
              error?: { code?: unknown; message?: unknown };
            };
            if (ackObj.success === true) {
              const parsed = DriverLocationUpdateAckDataSchema.safeParse(ackObj.data);
              resolve({
                ok: true,
                ...(parsed.success ? { data: parsed.data } : {}),
              });
              return;
            }
            resolve({
              ok: false,
              code: typeof ackObj.error?.code === 'string' ? ackObj.error.code : 'FORBIDDEN',
              errorMessage:
                typeof ackObj.error?.message === 'string'
                  ? ackObj.error.message
                  : 'GPS update rejected by server.',
            });
          });
      });
    },
    [],
  );

  const sendChatMessage = useCallback(
    (
      payload: SocketChatSendPayload,
    ): Promise<{
      ok: boolean;
      data?: ChatMessageDto;
      code?: string;
      errorMessage?: string;
      timedOut?: boolean;
    }> => {
      const socket = socketRef.current;
      if (!socket || !socket.connected || revokedLockRef.current) {
        return Promise.resolve({
          ok: false,
          code: 'UNAVAILABLE',
          timedOut: true,
          errorMessage: 'Live chat connection is currently offline.',
        });
      }
      return new Promise((resolve) => {
        socket
          .timeout(DEFAULT_SOCKET_ACK_TIMEOUT_MS)
          .emit('send-chat-message', payload, (err: unknown, ack: unknown) => {
            if (err) {
              resolve({
                ok: false,
                code: 'TIMEOUT',
                timedOut: true,
                errorMessage: 'Chat message acknowledgment timed out.',
              });
              return;
            }
            if (!ack || typeof ack !== 'object') {
              resolve({
                ok: false,
                code: 'INTERNAL_ERROR',
                errorMessage: 'Unexpected response for chat message send.',
              });
              return;
            }
            const ackObj = ack as {
              success?: unknown;
              data?: unknown;
              error?: { code?: unknown; message?: unknown };
            };
            if (ackObj.success === true) {
              const parsed = ChatMessageDtoSchema.safeParse(ackObj.data);
              if (!parsed.success) {
                resolve({
                  ok: false,
                  code: 'INTERNAL_ERROR',
                  errorMessage: 'Invalid chat message acknowledgment received.',
                });
                return;
              }
              resolve({
                ok: true,
                data: parsed.data,
              });
              return;
            }
            resolve({
              ok: false,
              code: typeof ackObj.error?.code === 'string' ? ackObj.error.code : 'FORBIDDEN',
              errorMessage:
                typeof ackObj.error?.message === 'string'
                  ? ackObj.error.message
                  : 'Chat message was rejected by the server.',
            });
          });
      });
    },
    [],
  );

  const contextValue = useMemo<SocketContextValue>(
    () => ({
      isRealtimeEligible,
      connectionState,
      errorMessage,
      revocationReason,
      recoveryEpoch,
      reconnect,
      emitHeartbeat,
      joinOrderRoom,
      subscribeTracking,
      emitDriverLocationUpdate,
      sendChatMessage,
      subscribeOrderEvents,
      subscribeDeliveryRequests,
      subscribeAssignmentTaken,
      subscribeAssignmentRevoked,
      subscribeAssignmentAccessRevoked,
      subscribeCourierLocationUpdated,
      subscribeTrackingStale,
      subscribeChatMessages,
      subscribeChatReadUpdated,
      subscribeNotificationCreated,
      subscribePrincipalReset,
    }),
    [
      isRealtimeEligible,
      connectionState,
      errorMessage,
      revocationReason,
      recoveryEpoch,
      reconnect,
      emitHeartbeat,
      joinOrderRoom,
      subscribeTracking,
      emitDriverLocationUpdate,
      sendChatMessage,
      subscribeOrderEvents,
      subscribeDeliveryRequests,
      subscribeAssignmentTaken,
      subscribeAssignmentRevoked,
      subscribeAssignmentAccessRevoked,
      subscribeCourierLocationUpdated,
      subscribeTrackingStale,
      subscribeChatMessages,
      subscribeChatReadUpdated,
      subscribeNotificationCreated,
      subscribePrincipalReset,
    ],
  );

  return <SocketContext.Provider value={contextValue}>{children}</SocketContext.Provider>;
}

export function useSocketContext(): SocketContextValue {
  const ctx = useContext(SocketContext);
  if (!ctx) {
    throw new Error('useSocketContext must be used inside SocketProvider.');
  }
  return ctx;
}
