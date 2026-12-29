import { StaffInviteView } from '@/components/admin/StaffInviteView';
import { AccessDeniedView } from '@/components/shell/AccessDeniedView';
import { requireVerifiedPageSession } from '@/lib/server/session';

export default async function AdminStaffInvitePage() {
  const result = await requireVerifiedPageSession({
    returnTo: '/admin/staff/invite',
    allowedRoles: ['admin'],
  });

  if (result.kind === 'forbidden') {
    return <AccessDeniedView />;
  }

  return <StaffInviteView />;
}
