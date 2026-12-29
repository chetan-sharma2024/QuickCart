import Link from 'next/link';
import { AdminSettingsView } from '@/components/admin/AdminSettingsView';
import { AccessDeniedView } from '@/components/shell/AccessDeniedView';
import { requireVerifiedPageSession } from '@/lib/server/session';
import { loadAdminStoreSettingsPage } from '@/lib/server/store-settings';

export const dynamic = 'force-dynamic';

export default async function AdminSettingsPage() {
  const sessionResult = await requireVerifiedPageSession({
    returnTo: '/admin/settings',
    allowedRoles: ['admin'],
  });

  if (sessionResult.kind === 'forbidden') {
    return <AccessDeniedView />;
  }

  const loaded = await loadAdminStoreSettingsPage();

  if (loaded.kind !== 'ok') {
    return (
      <section className="space-y-4 rounded-xl border border-[#F3C5C1] bg-white p-6">
        <div className="space-y-1">
          <p className="text-xs font-medium text-[#3C5750]">Store configuration (M16)</p>
          <h1 className="text-2xl font-semibold text-[#142B26]">
            Store settings &amp; serviceability
          </h1>
        </div>
        <p
          role="alert"
          className="rounded-lg border border-[#F3C5C1] bg-[#FEF3F2] p-4 text-sm text-[#7A1B14]"
        >
          {loaded.message}
        </p>
        <div className="flex flex-wrap gap-3">
          <Link
            href="/admin"
            className="inline-flex min-h-[44px] items-center rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46]"
          >
            Back to overview
          </Link>
        </div>
      </section>
    );
  }

  return (
    <AdminSettingsView
      initialSettings={loaded.settings}
      stripeProviderReady={loaded.stripeProviderReady}
    />
  );
}
