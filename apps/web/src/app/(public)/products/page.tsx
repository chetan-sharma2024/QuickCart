import { Suspense } from 'react';
import type { PublicProductSort } from '@quickcart/contracts';
import { ActiveCampaignBanner } from '@/components/catalog/ActiveCampaignBanner';
import { PublicCatalogBrowser } from '@/components/catalog/PublicCatalogBrowser';
import { loadPublicCatalogBrowseData } from '@/lib/server/catalog-loaders';

export const dynamic = 'force-dynamic';

type SearchParamValue = string | string[] | undefined;

function firstParam(value: SearchParamValue): string | undefined {
  if (typeof value === 'string') {
    return value;
  }
  if (Array.isArray(value) && typeof value[0] === 'string') {
    return value[0];
  }
  return undefined;
}

function normalizeClientSort(raw?: string): PublicProductSort {
  if (raw === 'name' || raw === 'name_asc') {
    return 'name';
  }
  if (raw === 'priceAsc' || raw === 'price_asc') {
    return 'priceAsc';
  }
  if (raw === 'priceDesc' || raw === 'price_desc') {
    return 'priceDesc';
  }
  return 'newest';
}

export default async function ProductsSearchPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, SearchParamValue>>;
}) {
  const params = await searchParams;
  const q = firstParam(params['q'])?.trim();
  const category = firstParam(params['category'])?.trim();
  const categoryId = firstParam(params['categoryId'])?.trim();
  const sortRaw = firstParam(params['sort'])?.trim();
  const inStockRaw = firstParam(params['inStock'])?.trim();
  const inStockOnlyRaw = firstParam(params['inStockOnly'])?.trim();
  const cursor = firstParam(params['cursor'])?.trim();

  const loaded = await loadPublicCatalogBrowseData({
    ...(q ? { q } : {}),
    ...(category ? { category } : {}),
    ...(categoryId ? { categoryId } : {}),
    ...(sortRaw ? { sort: sortRaw } : {}),
    ...(inStockRaw ? { inStock: inStockRaw } : {}),
    ...(inStockOnlyRaw ? { inStockOnly: inStockOnlyRaw } : {}),
    ...(cursor ? { cursor } : {}),
  });

  const normalizedSort = normalizeClientSort(sortRaw);
  const effectiveInStock =
    inStockRaw === 'true' ||
    inStockRaw === '1' ||
    inStockOnlyRaw === 'true' ||
    inStockOnlyRaw === '1';

  return (
    <div className="space-y-6">
      <ActiveCampaignBanner />
      <Suspense
        fallback={
          <div className="rounded-xl border border-[#D8E4DE] bg-white p-8 text-sm text-[#3C5750]">
            Loading grocery catalog...
          </div>
        }
      >
        <PublicCatalogBrowser
          categories={loaded.categories}
          initialItems={loaded.products}
          initialMeta={loaded.kind === 'ok' ? loaded.meta : { nextCursor: null, limit: 20 }}
          initialUnavailable={loaded.kind === 'unavailable'}
          currency={loaded.currency}
          initialQuery={{
            ...(q ? { q } : {}),
            ...(loaded.resolvedCategorySlug ? { categorySlug: loaded.resolvedCategorySlug } : {}),
            sort: normalizedSort,
            inStockOnly: effectiveInStock,
          }}
        />
      </Suspense>
    </div>
  );
}
