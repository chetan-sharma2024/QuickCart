import type { ReactNode } from 'react';
import { StorefrontShell } from '@/components/shell/StorefrontShell';
import { getOptionalVerifiedPageSession } from '@/lib/server/session';

export const dynamic = 'force-dynamic';

export default async function PublicLayout({ children }: { children: ReactNode }) {
  const sessionUser = await getOptionalVerifiedPageSession();
  return <StorefrontShell sessionUser={sessionUser}>{children}</StorefrontShell>;
}
