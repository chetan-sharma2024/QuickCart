'use client';

import { RefreshCw, RotateCcw, Search } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type {
  PaginationMeta,
  PublicCategoryDto,
  PublicProductDto,
  PublicProductSort,
} from '@quickcart/contracts';
import { CartNoticeBanner } from '@/components/cart/CartNoticeBanner';
import { PublicProductCard } from '@/components/catalog/PublicProductCard';
import { FormErrorSummary } from '@/components/identity/FormErrorSummary';
import { ApiRequestError, apiFetch, isAbortError } from '@/lib/client/api';

interface PublicCatalogBrowserProps {
  categories: PublicCategoryDto[];
  initialItems: PublicProductDto[];
  initialMeta: PaginationMeta;
  initialUnavailable?: boolean;
  currency: string;
  initialQuery: {
    q?: string;
    categorySlug?: string;
    sort: PublicProductSort;
    inStockOnly?: boolean;
  };
}

interface CatalogFilterQuery {
  q: string;
  categorySlug: string;
  sort: PublicProductSort;
  inStockOnly: boolean;
}

function normalizeSortValue(raw: string | null | undefined): PublicProductSort {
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

function parseQueryFromUrlParams(
  params: { get(name: string): string | null },
  categories: readonly PublicCategoryDto[],
): CatalogFilterQuery {
  const q = params.get('q')?.trim() ?? '';
  const rawCategory = params.get('categoryId')?.trim() ?? params.get('category')?.trim() ?? '';
  let categorySlug = '';
  if (rawCategory && rawCategory !== 'all') {
    const matched = categories.find((cat) => cat.id === rawCategory || cat.slug === rawCategory);
    categorySlug = matched?.slug ?? rawCategory;
  }
  const sort = normalizeSortValue(params.get('sort'));
  const inStockParam = params.get('inStock')?.trim() ?? params.get('inStockOnly')?.trim() ?? '';
  const inStockOnly = inStockParam === 'true' || inStockParam === '1';

  return {
    q,
    categorySlug,
    sort,
    inStockOnly,
  };
}

function serializeCatalogQueryKey(filter: CatalogFilterQuery): string {
  const params = new URLSearchParams();
  if (filter.q.trim()) {
    params.set('q', filter.q.trim());
  }
  if (filter.categorySlug && filter.categorySlug !== 'all') {
    params.set('category', filter.categorySlug);
  }
  if (filter.sort !== 'newest') {
    params.set('sort', filter.sort);
  }
  if (filter.inStockOnly) {
    params.set('inStock', 'true');
  }
  return params.toString();
}

export function PublicCatalogBrowser({
  categories,
  initialItems,
  initialMeta,
  initialUnavailable = false,
  currency,
  initialQuery,
}: PublicCatalogBrowserProps) {
  const router = useRouter();
  const searchParams = useSearchParams();

  const [items, setItems] = useState<PublicProductDto[]>(initialItems);
  const [meta, setMeta] = useState<PaginationMeta>(initialMeta);

  const [searchInput, setSearchInput] = useState(initialQuery.q ?? '');
  const [selectedCategorySlug, setSelectedCategorySlug] = useState(initialQuery.categorySlug ?? '');
  const [sort, setSort] = useState<PublicProductSort>(initialQuery.sort);
  const [inStockOnly, setInStockOnly] = useState(Boolean(initialQuery.inStockOnly));

  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [failedAction, setFailedAction] = useState<'browse' | 'more' | null>(
    initialUnavailable ? 'browse' : null,
  );
  const [errorState, setErrorState] = useState<{
    message: string;
    correlationId?: string;
  } | null>(
    initialUnavailable
      ? { message: 'Live catalog could not be loaded right now. Try refreshing in a moment.' }
      : null,
  );

  const activeAbortRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef(0);
  const lastCommittedQueryKeyRef = useRef<string>(
    serializeCatalogQueryKey({
      q: initialQuery.q ?? '',
      categorySlug: initialQuery.categorySlug ?? '',
      sort: initialQuery.sort,
      inStockOnly: Boolean(initialQuery.inStockOnly),
    }),
  );

  useEffect(() => {
    return () => {
      activeAbortRef.current?.abort();
    };
  }, []);

  const buildApiParams = (filter: CatalogFilterQuery, cursor?: string): URLSearchParams => {
    const params = new URLSearchParams();
    params.set('limit', '20');
    params.set('sort', filter.sort);
    if (filter.q.trim()) {
      params.set('q', filter.q.trim());
    }
    if (filter.categorySlug && filter.categorySlug !== 'all') {
      const matched = categories.find(
        (cat) => cat.slug === filter.categorySlug || cat.id === filter.categorySlug,
      );
      if (matched) {
        params.set('categoryId', matched.id);
      } else {
        params.set('category', filter.categorySlug);
      }
    }
    if (filter.inStockOnly) {
      params.set('inStock', 'true');
    }
    if (cursor) {
      params.set('cursor', cursor);
    }
    return params;
  };

  const executeBrowseQuery = async (
    nextFilter: CatalogFilterQuery,
    options: { pushUrl: boolean },
  ): Promise<void> => {
    activeAbortRef.current?.abort();
    const controller = new AbortController();
    activeAbortRef.current = controller;
    requestSeqRef.current += 1;
    const seq = requestSeqRef.current;

    const queryKey = serializeCatalogQueryKey(nextFilter);
    lastCommittedQueryKeyRef.current = queryKey;
    if (options.pushUrl) {
      router.push(queryKey ? `/products?${queryKey}` : '/products', { scroll: false });
    }

    setLoading(true);
    setLoadingMore(false);
    setErrorState(null);
    setFailedAction(null);

    try {
      const res = await apiFetch<PublicProductDto[]>(
        `/api/products?${buildApiParams(nextFilter).toString()}`,
        { signal: controller.signal },
      );
      if (seq !== requestSeqRef.current) {
        return;
      }
      setItems(res.data);
      setMeta(res.meta ?? { nextCursor: null, limit: 20 });
    } catch (error: unknown) {
      if (isAbortError(error) || seq !== requestSeqRef.current) {
        return;
      }
      setFailedAction('browse');
      if (error instanceof ApiRequestError) {
        setErrorState({
          message: error.message,
          ...(error.correlationId ? { correlationId: error.correlationId } : {}),
        });
      } else {
        setErrorState({ message: 'Unable to load groceries right now.' });
      }
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  };

  // Sync browser Back/Forward (`popstate`) and external Link navigations cleanly without duplicate fetches.
  useEffect(() => {
    const fromSearchParams = parseQueryFromUrlParams(searchParams, categories);
    const externalKey = serializeCatalogQueryKey(fromSearchParams);
    if (externalKey === lastCommittedQueryKeyRef.current) {
      return;
    }

    setSearchInput(fromSearchParams.q);
    setSelectedCategorySlug(fromSearchParams.categorySlug);
    setSort(fromSearchParams.sort);
    setInStockOnly(fromSearchParams.inStockOnly);
    void executeBrowseQuery(fromSearchParams, { pushUrl: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);

  useEffect(() => {
    const handlePopState = (): void => {
      const params = new URLSearchParams(window.location.search);
      const fromHistory = parseQueryFromUrlParams(params, categories);
      const historyKey = serializeCatalogQueryKey(fromHistory);
      if (historyKey === lastCommittedQueryKeyRef.current) {
        return;
      }

      setSearchInput(fromHistory.q);
      setSelectedCategorySlug(fromHistory.categorySlug);
      setSort(fromHistory.sort);
      setInStockOnly(fromHistory.inStockOnly);
      void executeBrowseQuery(fromHistory, { pushUrl: false });
    };

    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('popstate', handlePopState);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [categories]);

  const currentFilterState = (): CatalogFilterQuery => ({
    q: searchInput,
    categorySlug: selectedCategorySlug,
    sort,
    inStockOnly,
  });

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    await executeBrowseQuery(currentFilterState(), { pushUrl: true });
  };

  const handleSelectCategory = async (slug: string): Promise<void> => {
    setSelectedCategorySlug(slug);
    await executeBrowseQuery({ ...currentFilterState(), categorySlug: slug }, { pushUrl: true });
  };

  const handleChangeSort = async (nextSort: PublicProductSort): Promise<void> => {
    setSort(nextSort);
    await executeBrowseQuery({ ...currentFilterState(), sort: nextSort }, { pushUrl: true });
  };

  const handleToggleInStock = async (checked: boolean): Promise<void> => {
    setInStockOnly(checked);
    await executeBrowseQuery({ ...currentFilterState(), inStockOnly: checked }, { pushUrl: true });
  };

  const handleReset = async (): Promise<void> => {
    const resetFilter: CatalogFilterQuery = {
      q: '',
      categorySlug: '',
      sort: 'newest',
      inStockOnly: false,
    };
    setSearchInput('');
    setSelectedCategorySlug('');
    setSort('newest');
    setInStockOnly(false);
    await executeBrowseQuery(resetFilter, { pushUrl: true });
  };

  const handleLoadMore = async (): Promise<void> => {
    if (!meta.nextCursor || loadingMore || loading) {
      return;
    }
    const seqAtStart = requestSeqRef.current;
    const controller = new AbortController();
    activeAbortRef.current = controller;

    setLoadingMore(true);
    setErrorState(null);
    setFailedAction(null);

    try {
      const res = await apiFetch<PublicProductDto[]>(
        `/api/products?${buildApiParams(currentFilterState(), meta.nextCursor).toString()}`,
        { signal: controller.signal },
      );
      if (seqAtStart !== requestSeqRef.current) {
        return;
      }
      setItems((prev) => {
        const seenIds = new Set(prev.map((item) => item.id));
        const appended = res.data.filter((item) => !seenIds.has(item.id));
        return [...prev, ...appended];
      });
      setMeta(res.meta ?? { nextCursor: null, limit: 20 });
    } catch (error: unknown) {
      if (isAbortError(error) || seqAtStart !== requestSeqRef.current) {
        return;
      }
      setFailedAction('more');
      if (error instanceof ApiRequestError) {
        setErrorState({
          message: error.message,
          ...(error.correlationId ? { correlationId: error.correlationId } : {}),
        });
      } else {
        setErrorState({ message: 'Unable to load more groceries right now.' });
      }
    } finally {
      if (seqAtStart === requestSeqRef.current) {
        setLoadingMore(false);
      }
    }
  };

  const handleRetry = (): void => {
    if (failedAction === 'more' && meta.nextCursor) {
      void handleLoadMore();
      return;
    }
    void executeBrowseQuery(currentFilterState(), { pushUrl: false });
  };

  const hasActiveFilters =
    searchInput.trim() !== '' ||
    (selectedCategorySlug !== '' && selectedCategorySlug !== 'all') ||
    sort !== 'newest' ||
    inStockOnly;

  return (
    <div className="space-y-6">
      <CartNoticeBanner />

      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-[#142B26] sm:text-[28px] sm:leading-[36px]">
            Browse groceries
          </h1>
          <p className="qc-tabular text-sm text-[#3C5750]">
            Showing {items.length} item{items.length === 1 ? '' : 's'}
            {searchInput.trim() ? ` for "${searchInput.trim()}"` : ''}
          </p>
        </div>

        {hasActiveFilters ? (
          <button
            type="button"
            onClick={() => void handleReset()}
            disabled={loading}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46]"
          >
            <RotateCcw aria-hidden="true" className="h-4 w-4" />
            <span>Clear filters</span>
          </button>
        ) : null}
      </div>

      {errorState ? (
        <div className="space-y-3">
          <FormErrorSummary message={errorState.message} correlationId={errorState.correlationId} />
          <div>
            <button
              type="button"
              onClick={handleRetry}
              disabled={loading || loadingMore}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46]"
            >
              <RefreshCw aria-hidden="true" className="h-4 w-4" />
              <span>Retry catalog load</span>
            </button>
          </div>
        </div>
      ) : null}

      <form
        onSubmit={(event) => void handleSubmit(event)}
        className="grid gap-3 rounded-xl border border-[#D8E4DE] bg-white p-4 sm:grid-cols-2 lg:grid-cols-4"
      >
        <div className="space-y-1 lg:col-span-2">
          <label
            htmlFor="catalog-search-input"
            className="block text-xs font-medium text-[#3C5750]"
          >
            Search groceries by name, SKU, or category
          </label>
          <div className="flex gap-2">
            <div className="relative flex-1">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#3C5750]"
              />
              <input
                id="catalog-search-input"
                type="search"
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
                placeholder="Apples, milk, rice..."
                className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] pl-9 pr-3 text-sm text-[#142B26] focus:border-[#075E46] focus:bg-white"
              />
            </div>
            <button
              type="submit"
              disabled={loading}
              className="inline-flex min-h-[44px] items-center rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936] disabled:opacity-60"
            >
              {loading ? 'Searching...' : 'Search'}
            </button>
          </div>
        </div>

        <div className="space-y-1">
          <label htmlFor="catalog-sort" className="block text-xs font-medium text-[#3C5750]">
            Sort products
          </label>
          <select
            id="catalog-sort"
            value={sort}
            onChange={(event) => void handleChangeSort(event.target.value as PublicProductSort)}
            disabled={loading}
            className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26] focus:border-[#075E46]"
          >
            <option value="newest">Newest arrivals</option>
            <option value="name">Name (A–Z)</option>
            <option value="priceAsc">Price: Low to high</option>
            <option value="priceDesc">Price: High to low</option>
          </select>
        </div>

        <div className="flex items-end">
          <label className="inline-flex min-h-[44px] w-full cursor-pointer items-center gap-2 rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] px-3 text-sm text-[#142B26]">
            <input
              type="checkbox"
              checked={inStockOnly}
              onChange={(event) => void handleToggleInStock(event.target.checked)}
              disabled={loading}
              className="h-4 w-4 rounded border-[#D8E4DE] text-[#075E46]"
            />
            <span>In-stock items only</span>
          </label>
        </div>
      </form>

      {categories.length > 0 ? (
        <div className="flex flex-wrap gap-2" role="navigation" aria-label="Category filter">
          <button
            type="button"
            onClick={() => void handleSelectCategory('')}
            aria-current={selectedCategorySlug === '' ? 'true' : undefined}
            className={`inline-flex min-h-[44px] items-center rounded-lg border px-3.5 text-sm font-medium ${
              selectedCategorySlug === ''
                ? 'border-[#075E46] bg-[#075E46] font-semibold text-white'
                : 'border-[#D8E4DE] bg-white text-[#142B26] hover:border-[#075E46]'
            }`}
          >
            All categories
          </button>
          {categories.map((cat) => {
            const isActive = selectedCategorySlug === cat.slug || selectedCategorySlug === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => void handleSelectCategory(cat.slug)}
                aria-current={isActive ? 'true' : undefined}
                className={`inline-flex min-h-[44px] items-center rounded-lg border px-3.5 text-sm font-medium ${
                  isActive
                    ? 'border-[#075E46] bg-[#075E46] font-semibold text-white'
                    : 'border-[#D8E4DE] bg-white text-[#142B26] hover:border-[#075E46]'
                }`}
              >
                {cat.name}
              </button>
            );
          })}
        </div>
      ) : null}

      {items.length === 0 && !errorState ? (
        <div className="rounded-xl border border-[#D8E4DE] bg-white p-8 text-center">
          <h2 className="text-lg font-semibold text-[#142B26]">No groceries match these filters</h2>
          <p className="mt-1 text-sm text-[#3C5750]">
            {hasActiveFilters
              ? 'Reset your search or category filter to browse all available items.'
              : 'The store catalog currently has no published sellable items.'}
          </p>
          {hasActiveFilters ? (
            <div className="mt-4">
              <button
                type="button"
                onClick={() => void handleReset()}
                className="inline-flex min-h-[44px] items-center rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936]"
              >
                Reset filters
              </button>
            </div>
          ) : null}
        </div>
      ) : items.length > 0 ? (
        <>
          <div className="grid grid-cols-1 gap-4 min-[360px]:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
            {items.map((product) => (
              <PublicProductCard
                key={product.id}
                product={product}
                currency={currency}
                headingLevel="h2"
              />
            ))}
          </div>

          {meta.nextCursor ? (
            <div className="text-center">
              <button
                type="button"
                onClick={() => void handleLoadMore()}
                disabled={loadingMore}
                className="inline-flex min-h-[44px] items-center rounded-lg border border-[#D8E4DE] bg-white px-6 text-sm font-semibold text-[#142B26] hover:border-[#075E46]"
              >
                {loadingMore ? 'Loading more...' : 'Load more groceries'}
              </button>
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
