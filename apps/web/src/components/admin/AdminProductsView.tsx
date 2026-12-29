'use client';

import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  PackagePlus,
  Pencil,
  RefreshCw,
  RotateCcw,
  Search,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import type {
  AdminCategoryDto,
  AdminProductDto,
  AdminProductSort,
  PaginationMeta,
} from '@quickcart/contracts';
import { ProductMediaImage } from '@/components/catalog/ProductMediaImage';
import { ConfirmActionDialog } from '@/components/identity/ConfirmActionDialog';
import { FormErrorSummary } from '@/components/identity/FormErrorSummary';
import { ApiRequestError, apiFetch, clearClientSensitiveState } from '@/lib/client/api';
import { formatMinorMoney } from '@/lib/client/store-format';

interface AdminProductsViewProps {
  initialItems: AdminProductDto[];
  initialMeta: PaginationMeta;
  categories: AdminCategoryDto[];
  currency: string;
  initialQuery: {
    q?: string;
    categoryId?: string;
    isActive?: boolean;
    isSellable?: boolean;
    lowStockOnly?: boolean;
    sort: AdminProductSort;
  };
}

export function AdminProductsView({
  initialItems,
  initialMeta,
  categories,
  currency,
  initialQuery,
}: AdminProductsViewProps) {
  const router = useRouter();
  const [items, setItems] = useState<AdminProductDto[]>(initialItems);
  const [meta, setMeta] = useState<PaginationMeta>(initialMeta);

  const [q, setQ] = useState(initialQuery.q ?? '');
  const [categoryId, setCategoryId] = useState(initialQuery.categoryId ?? '');
  const [activeFilter, setActiveFilter] = useState<'all' | 'active' | 'archived'>(
    initialQuery.isActive === true
      ? 'active'
      : initialQuery.isActive === false
        ? 'archived'
        : 'all',
  );
  const [sellableFilter, setSellableFilter] = useState<'all' | 'sellable' | 'paused'>(
    initialQuery.isSellable === true
      ? 'sellable'
      : initialQuery.isSellable === false
        ? 'paused'
        : 'all',
  );
  const [lowStockOnly, setLowStockOnly] = useState(Boolean(initialQuery.lowStockOnly));
  const [sort, setSort] = useState<AdminProductSort>(initialQuery.sort);

  const [loadingList, setLoadingList] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState<{
    product: AdminProductDto;
    targetIsActive: boolean;
  } | null>(null);
  const [archiving, setArchiving] = useState(false);
  const [feedbackMessage, setFeedbackMessage] = useState<string | null>(null);
  const [errorState, setErrorState] = useState<{
    message: string;
    correlationId?: string;
    conflict?: boolean;
  } | null>(null);

  const buildParams = (overrides: { cursor?: string } = {}): URLSearchParams => {
    const params = new URLSearchParams();
    params.set('limit', '20');
    params.set('sort', sort);
    if (q.trim()) {
      params.set('q', q.trim());
    }
    if (categoryId) {
      params.set('categoryId', categoryId);
    }
    if (activeFilter === 'active') {
      params.set('isActive', 'true');
    } else if (activeFilter === 'archived') {
      params.set('isActive', 'false');
    }
    if (sellableFilter === 'sellable') {
      params.set('isSellable', 'true');
    } else if (sellableFilter === 'paused') {
      params.set('isSellable', 'false');
    }
    if (lowStockOnly) {
      params.set('lowStockOnly', 'true');
    }
    if (overrides.cursor) {
      params.set('cursor', overrides.cursor);
    }
    return params;
  };

  const handleApiError = (error: unknown): void => {
    if (error instanceof ApiRequestError) {
      if (error.status === 401) {
        clearClientSensitiveState();
        router.push('/login?reason=session_expired');
        return;
      }
      setErrorState({
        message: error.message,
        conflict: error.code === 'VERSION_CONFLICT',
        ...(error.correlationId ? { correlationId: error.correlationId } : {}),
      });
      return;
    }
    setErrorState({ message: 'Unable to load catalog products right now.' });
  };

  const fetchProducts = async (): Promise<void> => {
    setLoadingList(true);
    setErrorState(null);
    try {
      const res = await apiFetch<AdminProductDto[]>(
        `/api/admin/products?${buildParams().toString()}`,
      );
      setItems(res.data);
      setMeta(res.meta ?? { nextCursor: null, limit: 20 });
    } catch (error: unknown) {
      handleApiError(error);
    } finally {
      setLoadingList(false);
    }
  };

  const handleApplyFilters = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    const urlParams = buildParams();
    urlParams.delete('limit');
    if (sort === 'created_desc') {
      urlParams.delete('sort');
    }
    const qs = urlParams.toString();
    router.replace(qs ? `/admin/products?${qs}` : '/admin/products');
    await fetchProducts();
  };

  const handleLoadMore = async (): Promise<void> => {
    if (!meta.nextCursor || loadingMore) {
      return;
    }
    setLoadingMore(true);
    setErrorState(null);
    try {
      const res = await apiFetch<AdminProductDto[]>(
        `/api/admin/products?${buildParams({ cursor: meta.nextCursor }).toString()}`,
      );
      setItems((prev) => [...prev, ...res.data]);
      setMeta(res.meta ?? { nextCursor: null, limit: 20 });
    } catch (error: unknown) {
      handleApiError(error);
    } finally {
      setLoadingMore(false);
    }
  };

  const handleConfirmArchive = async (): Promise<void> => {
    if (!confirmArchive || archiving) {
      return;
    }
    setArchiving(true);
    setErrorState(null);
    setFeedbackMessage(null);

    try {
      const res = await apiFetch<AdminProductDto>(
        `/api/admin/products/${confirmArchive.product.id}`,
        {
          method: 'PATCH',
          body: {
            isActive: confirmArchive.targetIsActive,
            expectedVersion: confirmArchive.product.version,
          },
        },
      );
      setConfirmArchive(null);
      setFeedbackMessage(
        res.data.isActive
          ? `Product "${res.data.name}" restored to catalog.`
          : `Product "${res.data.name}" archived and removed from storefront browsing. Historical order snapshots remain intact.`,
      );
      await fetchProducts();
      router.refresh();
    } catch (error: unknown) {
      setConfirmArchive(null);
      handleApiError(error);
    } finally {
      setArchiving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-xs font-medium text-[#3C5750]">Catalog administration (M05)</p>
          <h1 className="text-2xl font-semibold text-[#142B26]">Products</h1>
          <p className="mt-1 text-sm text-[#3C5750]">
            Inspect SKU pricing, sellability, active/archive state, and current whole-unit stock.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <Link
            href="/admin/categories"
            className="inline-flex min-h-[44px] items-center rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46]"
          >
            Categories
          </Link>
          <Link
            href="/admin/inventory"
            className="inline-flex min-h-[44px] items-center rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46]"
          >
            Inventory levels
          </Link>
          <Link
            href="/admin/products/new"
            className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936]"
          >
            <PackagePlus aria-hidden="true" className="h-4 w-4" />
            <span>Add product</span>
          </Link>
        </div>
      </div>

      {feedbackMessage ? (
        <div
          role="status"
          className="flex items-start gap-2.5 rounded-xl border border-[#B7E4C7] bg-[#ECFDF3] px-4 py-3 text-sm text-[#0E4E31]"
        >
          <CheckCircle2 aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-[#16794B]" />
          <span>{feedbackMessage}</span>
        </div>
      ) : null}

      {errorState ? (
        <div className="space-y-2">
          <FormErrorSummary message={errorState.message} correlationId={errorState.correlationId} />
          {errorState.conflict ? (
            <button
              type="button"
              onClick={() => void fetchProducts()}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#D8E4DE] bg-white px-3 text-xs font-semibold text-[#142B26] hover:border-[#075E46]"
            >
              <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" />
              <span>Reload latest products</span>
            </button>
          ) : null}
        </div>
      ) : null}

      <form
        onSubmit={(event) => void handleApplyFilters(event)}
        className="grid gap-3 rounded-xl border border-[#D8E4DE] bg-white p-4 sm:grid-cols-2 lg:grid-cols-6"
      >
        <div className="space-y-1 lg:col-span-2">
          <label htmlFor="prod-q" className="block text-xs font-medium text-[#3C5750]">
            Search name, SKU, or category
          </label>
          <div className="relative">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#3C5750]"
            />
            <input
              id="prod-q"
              type="search"
              value={q}
              onChange={(event) => setQ(event.target.value)}
              placeholder="Apples, QC-FRT-001..."
              className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] pl-9 pr-3 text-sm text-[#142B26] focus:border-[#075E46] focus:bg-white"
            />
          </div>
        </div>

        <div className="space-y-1">
          <label htmlFor="prod-cat" className="block text-xs font-medium text-[#3C5750]">
            Category
          </label>
          <select
            id="prod-cat"
            value={categoryId}
            onChange={(event) => setCategoryId(event.target.value)}
            className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26] focus:border-[#075E46]"
          >
            <option value="">All categories</option>
            {categories.map((cat) => (
              <option key={cat.id} value={cat.id}>
                {cat.name}
                {cat.isActive ? '' : ' (Archived)'}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1">
          <label htmlFor="prod-active" className="block text-xs font-medium text-[#3C5750]">
            Lifecycle
          </label>
          <select
            id="prod-active"
            value={activeFilter}
            onChange={(event) =>
              setActiveFilter(event.target.value as 'all' | 'active' | 'archived')
            }
            className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26] focus:border-[#075E46]"
          >
            <option value="all">All</option>
            <option value="active">Active</option>
            <option value="archived">Archived</option>
          </select>
        </div>

        <div className="space-y-1">
          <label htmlFor="prod-sellable" className="block text-xs font-medium text-[#3C5750]">
            Sellability
          </label>
          <select
            id="prod-sellable"
            value={sellableFilter}
            onChange={(event) =>
              setSellableFilter(event.target.value as 'all' | 'sellable' | 'paused')
            }
            className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26] focus:border-[#075E46]"
          >
            <option value="all">All</option>
            <option value="sellable">Sellable</option>
            <option value="paused">Paused</option>
          </select>
        </div>

        <div className="space-y-1">
          <label htmlFor="prod-sort" className="block text-xs font-medium text-[#3C5750]">
            Sort
          </label>
          <select
            id="prod-sort"
            value={sort}
            onChange={(event) => setSort(event.target.value as AdminProductSort)}
            className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26] focus:border-[#075E46]"
          >
            <option value="created_desc">Newest first</option>
            <option value="name_asc">Name (A–Z)</option>
            <option value="price_asc">Price (low–high)</option>
            <option value="price_desc">Price (high–low)</option>
            <option value="stock_asc">Lowest stock</option>
          </select>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 sm:col-span-2 lg:col-span-6">
          <label className="inline-flex min-h-[40px] cursor-pointer items-center gap-2 text-sm text-[#142B26]">
            <input
              type="checkbox"
              checked={lowStockOnly}
              onChange={(event) => setLowStockOnly(event.target.checked)}
              className="h-4 w-4 rounded border-[#D8E4DE] text-[#075E46]"
            />
            <span>Low-stock items only (available ≤ threshold)</span>
          </label>

          <button
            type="submit"
            disabled={loadingList}
            className="inline-flex min-h-[44px] items-center rounded-lg bg-[#075E46] px-5 text-sm font-semibold text-white hover:bg-[#054936] disabled:opacity-60"
          >
            {loadingList ? 'Applying...' : 'Apply filters'}
          </button>
        </div>
      </form>

      {items.length === 0 ? (
        <div className="rounded-xl border border-[#D8E4DE] bg-white p-8 text-center">
          <h2 className="text-base font-semibold text-[#142B26]">No grocery products match</h2>
          <p className="mt-1 text-sm text-[#3C5750]">
            Add a grocery SKU or reset active filters to inspect all products.
          </p>
          <div className="mt-4 flex justify-center gap-3">
            <Link
              href="/admin/products/new"
              className="inline-flex min-h-[44px] items-center rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936]"
            >
              Add product
            </Link>
            <Link
              href="/admin/products"
              className="inline-flex min-h-[44px] items-center rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26]"
            >
              Reset filters
            </Link>
          </div>
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-[#D8E4DE] bg-white">
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-[#D8E4DE] text-left text-sm">
              <thead className="bg-[#F7FAF8] text-xs font-semibold uppercase tracking-wide text-[#3C5750]">
                <tr>
                  <th scope="col" className="px-4 py-3">
                    Product
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Category
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Unit Price
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Stock (Avail / On Hand / Res)
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Status
                  </th>
                  <th scope="col" className="px-4 py-3 text-right">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#D8E4DE]">
                {items.map((product) => (
                  <tr key={product.id} className="hover:bg-[#F7FAF8]/70">
                    <td className="px-4 py-3.5 align-top">
                      <div className="flex items-start gap-3">
                        <div className="w-14 shrink-0">
                          <ProductMediaImage src={product.imageUrl} alt={product.name} />
                        </div>
                        <div className="min-w-0 space-y-0.5">
                          <p className="font-semibold text-[#142B26]">{product.name}</p>
                          <p className="qc-tabular font-mono text-xs text-[#3C5750]">
                            SKU {product.sku} · {product.unit}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3.5 align-top text-xs text-[#142B26]">
                      {product.categoryName}
                    </td>
                    <td className="qc-tabular px-4 py-3.5 align-top font-semibold text-[#142B26]">
                      {formatMinorMoney(product.priceMinor, currency)}
                      <span className="block text-xs font-normal text-[#3C5750]">
                        per {product.unit}
                      </span>
                    </td>
                    <td className="qc-tabular px-4 py-3.5 align-top text-xs">
                      <p className="font-semibold text-[#142B26]">
                        {product.available} avail · {product.onHand} on-hand · {product.reserved}{' '}
                        res
                      </p>
                      {product.isLowStock ? (
                        <p className="mt-1 inline-flex items-center gap-1 rounded border border-[#F6D3A8] bg-[#FEF6EE] px-1.5 py-0.5 text-[11px] font-semibold text-[#8A4A00]">
                          <AlertTriangle aria-hidden="true" className="h-3 w-3" />
                          <span>Low stock (≤ {product.lowStockThreshold})</span>
                        </p>
                      ) : (
                        <p className="mt-1 text-[#3C5750]">
                          Threshold: {product.lowStockThreshold}
                        </p>
                      )}
                    </td>
                    <td className="px-4 py-3.5 align-top text-xs">
                      <div className="flex flex-col items-start gap-1">
                        <span
                          className={`inline-flex rounded-md border px-2 py-0.5 font-semibold ${
                            product.isActive
                              ? 'border-[#B7E4C7] bg-[#ECFDF3] text-[#16794B]'
                              : 'border-[#D8E4DE] bg-[#F7FAF8] text-[#3C5750]'
                          }`}
                        >
                          {product.isActive ? 'Active' : 'Archived'}
                        </span>
                        <span
                          className={`inline-flex rounded-md border px-2 py-0.5 font-semibold ${
                            product.isSellable
                              ? 'border-[#D8E4DE] bg-white text-[#075E46]'
                              : 'border-[#F6D3A8] bg-[#FEF6EE] text-[#7C4100]'
                          }`}
                        >
                          {product.isSellable ? 'Sellable' : 'Sales Paused'}
                        </span>
                      </div>
                    </td>
                    <td className="px-4 py-3.5 text-right align-top">
                      <div className="inline-flex flex-wrap justify-end gap-2">
                        <Link
                          href={`/admin/products/${product.id}/edit`}
                          className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-[#D8E4DE] bg-white px-2.5 text-xs font-semibold text-[#142B26] hover:border-[#075E46]"
                        >
                          <Pencil aria-hidden="true" className="h-3.5 w-3.5" />
                          <span>Edit</span>
                        </Link>
                        <Link
                          href={`/admin/inventory/adjustments?productId=${encodeURIComponent(product.id)}`}
                          className="inline-flex min-h-[36px] items-center rounded-lg border border-[#D8E4DE] bg-white px-2.5 text-xs font-semibold text-[#075E46] hover:border-[#075E46]"
                        >
                          Adjust stock
                        </Link>
                        <button
                          type="button"
                          onClick={() =>
                            setConfirmArchive({
                              product,
                              targetIsActive: !product.isActive,
                            })
                          }
                          className={`inline-flex min-h-[36px] items-center gap-1 rounded-lg border px-2.5 text-xs font-semibold ${
                            product.isActive
                              ? 'border-[#F3C5C1] bg-[#FEF3F2] text-[#B42318] hover:border-[#B42318]'
                              : 'border-[#B7E4C7] bg-[#ECFDF3] text-[#16794B] hover:border-[#16794B]'
                          }`}
                        >
                          {product.isActive ? (
                            <Archive aria-hidden="true" className="h-3.5 w-3.5" />
                          ) : (
                            <RotateCcw aria-hidden="true" className="h-3.5 w-3.5" />
                          )}
                          <span>{product.isActive ? 'Archive' : 'Restore'}</span>
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {meta.nextCursor ? (
            <div className="border-t border-[#D8E4DE] p-4 text-center">
              <button
                type="button"
                onClick={() => void handleLoadMore()}
                disabled={loadingMore}
                className="inline-flex min-h-[44px] items-center rounded-lg border border-[#D8E4DE] bg-white px-5 text-sm font-semibold text-[#142B26] hover:border-[#075E46]"
              >
                {loadingMore ? 'Loading more...' : 'Load more products'}
              </button>
            </div>
          ) : null}
        </div>
      )}

      <ConfirmActionDialog
        open={Boolean(confirmArchive)}
        title={confirmArchive?.targetIsActive ? 'Restore product?' : 'Archive product?'}
        entityLabel={
          confirmArchive ? `${confirmArchive.product.name} (${confirmArchive.product.sku})` : ''
        }
        consequence={
          confirmArchive?.targetIsActive
            ? 'Restoring returns this SKU to the active catalog (if its category is active). Verify stock and sellability before making it public.'
            : 'Archiving removes this SKU from public storefront browsing without physically deleting records, preserving historical order snapshots and inventory movements.'
        }
        confirmLabel={confirmArchive?.targetIsActive ? 'Restore product' : 'Archive product'}
        destructive={confirmArchive ? !confirmArchive.targetIsActive : false}
        pending={archiving}
        onCancel={() => setConfirmArchive(null)}
        onConfirm={() => void handleConfirmArchive()}
      />
    </div>
  );
}
