'use client';

import type { NotificationsUnreadCountDto } from '@quickcart/contracts';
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
import { useSocketContext } from '@/components/providers/SocketProvider';
import { apiFetch, isAbortError } from '@/lib/client/api';

const NOTIFICATIONS_SYNC_STORAGE_KEY = 'quickcart:notifications:sync';

export interface NotificationContextValue {
  isActiveUser: boolean;
  unreadCount: number;
  loading: boolean;
  signalVersion: number;
  refreshUnreadCount: () => Promise<number | null>;
  broadcastSync: () => void;
}

const NotificationContext = createContext<NotificationContextValue>({
  isActiveUser: false,
  unreadCount: 0,
  loading: false,
  signalVersion: 0,
  refreshUnreadCount: async () => null,
  broadcastSync: () => undefined,
});

export function NotificationProvider({ children }: { children: ReactNode }) {
  const { data: session, status: sessionStatus } = useSession();

  const userId = session?.user?.id ?? '';
  const sessionId = session?.user?.sid ?? '';
  const userStatus = session?.user?.status ?? 'PendingActivation';
  const userRole = session?.user?.role ?? 'customer';

  const isActiveUser = Boolean(
    sessionStatus === 'authenticated' && userId && sessionId && userStatus === 'Active',
  );
  const principalKey = isActiveUser ? `${userId}:${sessionId}:${userRole}` : 'guest';

  return (
    <PrincipalScopedNotificationManager key={principalKey} isActiveUser={isActiveUser}>
      {children}
    </PrincipalScopedNotificationManager>
  );
}

function PrincipalScopedNotificationManager({
  isActiveUser,
  children,
}: {
  isActiveUser: boolean;
  children: ReactNode;
}) {
  const { recoveryEpoch, subscribeNotificationCreated } = useSocketContext();
  const [unreadCount, setUnreadCount] = useState<number>(0);
  const [loading, setLoading] = useState<boolean>(false);
  const [signalVersion, setSignalVersion] = useState<number>(0);

  const inFlightControllerRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef<number>(0);
  const lastAppliedRecoveryEpochRef = useRef<number>(recoveryEpoch);

  const refreshUnreadCount = useCallback(async (): Promise<number | null> => {
    if (!isActiveUser) {
      return null;
    }

    inFlightControllerRef.current?.abort();
    const controller = new AbortController();
    inFlightControllerRef.current = controller;
    const seq = requestSeqRef.current + 1;
    requestSeqRef.current = seq;

    try {
      await Promise.resolve();
      if (controller.signal.aborted || requestSeqRef.current !== seq) {
        return null;
      }
      setLoading(true);
      const response = await apiFetch<NotificationsUnreadCountDto>(
        '/api/notifications/unread-count',
        { signal: controller.signal },
      );
      if (requestSeqRef.current === seq) {
        setUnreadCount(response.data.unreadCount);
      }
      return response.data.unreadCount;
    } catch (error: unknown) {
      if (isAbortError(error) || controller.signal.aborted) {
        return null;
      }
      return null;
    } finally {
      if (requestSeqRef.current === seq) {
        setLoading(false);
      }
    }
  }, [isActiveUser]);

  const broadcastSync = useCallback((): void => {
    if (typeof window === 'undefined' || !isActiveUser) {
      return;
    }
    try {
      window.localStorage.setItem(NOTIFICATIONS_SYNC_STORAGE_KEY, String(Date.now()));
    } catch {
      // Ignore storage access failures in private/restricted browser contexts.
    }
  }, [isActiveUser]);

  useEffect(() => {
    if (!isActiveUser) {
      inFlightControllerRef.current?.abort();
      return;
    }

    const timerId = setTimeout(() => {
      void refreshUnreadCount();
    }, 0);

    return () => {
      clearTimeout(timerId);
      inFlightControllerRef.current?.abort();
    };
  }, [isActiveUser, refreshUnreadCount]);

  useEffect(() => {
    if (!isActiveUser) {
      return;
    }

    const unsubscribe = subscribeNotificationCreated(() => {
      setSignalVersion((prev) => prev + 1);
      void refreshUnreadCount();
    });

    return unsubscribe;
  }, [isActiveUser, refreshUnreadCount, subscribeNotificationCreated]);

  useEffect(() => {
    if (!isActiveUser) {
      lastAppliedRecoveryEpochRef.current = recoveryEpoch;
      return;
    }
    if (recoveryEpoch > lastAppliedRecoveryEpochRef.current) {
      lastAppliedRecoveryEpochRef.current = recoveryEpoch;
      const timerId = setTimeout(() => {
        setSignalVersion((prev) => prev + 1);
        void refreshUnreadCount();
      }, 0);
      return () => {
        clearTimeout(timerId);
      };
    }
    return undefined;
  }, [isActiveUser, recoveryEpoch, refreshUnreadCount]);

  useEffect(() => {
    if (!isActiveUser || typeof window === 'undefined') {
      return;
    }

    const handleVisibilityOrFocus = (): void => {
      if (document.visibilityState === 'visible') {
        void refreshUnreadCount();
      }
    };

    const handleStorage = (event: StorageEvent): void => {
      if (event.key === NOTIFICATIONS_SYNC_STORAGE_KEY) {
        setSignalVersion((prev) => prev + 1);
        void refreshUnreadCount();
      }
    };

    window.addEventListener('focus', handleVisibilityOrFocus);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    window.addEventListener('storage', handleStorage);

    return () => {
      window.removeEventListener('focus', handleVisibilityOrFocus);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      window.removeEventListener('storage', handleStorage);
    };
  }, [isActiveUser, refreshUnreadCount]);

  const contextValue = useMemo<NotificationContextValue>(
    () => ({
      isActiveUser,
      unreadCount,
      loading,
      signalVersion,
      refreshUnreadCount,
      broadcastSync,
    }),
    [isActiveUser, unreadCount, loading, signalVersion, refreshUnreadCount, broadcastSync],
  );

  return (
    <NotificationContext.Provider value={contextValue}>{children}</NotificationContext.Provider>
  );
}

export function useNotificationsContext(): NotificationContextValue {
  return useContext(NotificationContext);
}
