import { CheckoutServiceabilityView } from '@/components/checkout/CheckoutServiceabilityView';
import { AccessDeniedView } from '@/components/shell/AccessDeniedView';
import { requireVerifiedPageSession } from '@/lib/server/session';
import { loadCheckoutPageContext } from '@/lib/server/store-settings';

export const dynamic = 'force-dynamic';

export default async function CheckoutPage() {
  const sessionResult = await requireVerifiedPageSession({
    returnTo: '/checkout',
    allowedRoles: ['customer'],
    allowPendingActivation: true,
  });

  if (sessionResult.kind === 'forbidden') {
    return (
      <AccessDeniedView
        title="Customer checkout only"
        message="Store administrator and delivery partner accounts cannot place grocery orders. Sign in with a customer account to continue to checkout."
      />
    );
  }

  const context = await loadCheckoutPageContext(sessionResult.session.userId);

  return (
    <CheckoutServiceabilityView
      profile={context.profile}
      storeStatus={context.storeStatus}
      stripeProviderReady={context.stripeProviderReady}
    />
  );
}
