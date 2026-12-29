import { CheckoutReviewView } from '@/components/checkout/CheckoutReviewView';
import { AccessDeniedView } from '@/components/shell/AccessDeniedView';
import { requireVerifiedPageSession } from '@/lib/server/session';
import { loadCheckoutPageContext } from '@/lib/server/store-settings';

export const dynamic = 'force-dynamic';

export default async function CheckoutReviewPage() {
  const sessionResult = await requireVerifiedPageSession({
    returnTo: '/checkout/review',
    allowedRoles: ['customer'],
    allowPendingActivation: true,
  });

  if (sessionResult.kind === 'forbidden') {
    return (
      <AccessDeniedView
        title="Customer checkout only"
        message="Store administrator and delivery partner accounts cannot review or place grocery orders. Sign in with a customer account to continue."
      />
    );
  }

  const context = await loadCheckoutPageContext(sessionResult.session.userId);

  return <CheckoutReviewView profile={context.profile} storeStatus={context.storeStatus} />;
}
