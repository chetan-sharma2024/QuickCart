import { resolveCorrelationId } from '@quickcart/contracts';
import {
  listAdminCoupons,
  listAdminGlobalCampaigns,
  listAdminProducts,
  resolveStoreDisplayConfig,
} from '@quickcart/domain';
import { ensureIdentityDbAndContext } from '@/lib/server/identity-context';

export async function loadAdminOffersPageData(adminUserId: string) {
  await ensureIdentityDbAndContext(resolveCorrelationId(undefined));
  const [coupons, campaigns, productsPage, display] = await Promise.all([
    listAdminCoupons(adminUserId),
    listAdminGlobalCampaigns(adminUserId, new Date()),
    listAdminProducts(adminUserId, { limit: 100 }),
    resolveStoreDisplayConfig(),
  ]);

  return {
    coupons,
    campaigns,
    products: productsPage.items,
    currency: display.currency,
  };
}
