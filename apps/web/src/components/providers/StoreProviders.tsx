'use client';

import { SessionProvider } from 'next-auth/react';
import { useState, type ReactNode } from 'react';
import { Provider } from 'react-redux';
import { makeStore, type AppStore } from '@/store';
import { NotificationProvider } from '@/components/notifications/NotificationProvider';
import { SocketProvider } from './SocketProvider';

export function StoreProviders({ children }: { children: ReactNode }) {
  const [store] = useState<AppStore>(() => makeStore());

  return (
    <SessionProvider>
      <SocketProvider>
        <NotificationProvider>
          <Provider store={store}>{children}</Provider>
        </NotificationProvider>
      </SocketProvider>
    </SessionProvider>
  );
}
