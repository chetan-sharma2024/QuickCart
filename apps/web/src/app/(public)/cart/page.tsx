import { CartPageView } from '@/components/cart/CartPageView';
import { getOptionalVerifiedPageSession } from '@/lib/server/session';

export const dynamic = 'force-dynamic';

export default async function CartPage() {
  const sessionUser = await getOptionalVerifiedPageSession();
  return <CartPageView isAuthenticated={Boolean(sessionUser)} />;
}
