'use client';

import { AlertTriangle, History, Search, SlidersHorizontal } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import type { AdminCategoryDto, AdminProductDto, PaginationMeta } from '@quickcart/contracts';
import { ProductMediaImage } from '@/components/catalog/ProductMediaImage';
import { FormErrorSummary } from '@/components/identity/FormErrorSummary';
import { ApiRequestError, apiFetch, clearClientSensitiveState } from '@/lib/client/api';

interface AdminInventoryViewProps {
  initialItems: AdminProductDto[];
  initialMeta: PaginationMeta;
  categories: AdminCategoryDto[];
  initialQuery: {
    q?: string;
    categoryId?: string;
    lowStockOnly?: boolean;
  };
}

export function AdminInventoryView({
  initialItems,
  initialMeta,
  categories,
  initialQuery,
}: AdminInventoryViewProps) {
  const router = useRouter();
  const [items, setItems] = useState<AdminProductDto[]>(initialItems);
  const [meta, setMeta] = useState<PaginationMeta>(initialMeta);

  const [q, setQ] = useState(initialQuery.q ?? '');
  const [categoryId, setCategoryId] = useState(initialQuery.categoryId ?? '');
  const [lowStockOnly, setLowStockOnly] = useState(Boolean(initialQuery.lowStockOnly));

  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [errorState, setErrorState] = useState<{
    message: string;
    correlationId?: string;
  } | null>(null);

  const buildParams = (overrides: { cursor?: string } = {}): URLSearchParams => {
    const params = new URLSearchParams();
    params.set('limit', '20');
    if (q.trim()) {
      params.set('q', q.trim());
    }
    if (categoryId) {
      params.set('categoryId', categoryId);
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
        ...(error.correlationId ? { correlationId: error.correlationId } : {}),
      });
      return;
    }
    setErrorState({ message: 'Unable to load inventory levels right now.' });
  };

  const handleApply = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    const urlParams = buildParams();
    urlParams.delete('limit');
    const qs = urlParams.toString();
    router.replace(qs ? `/admin/inventory?${qs}` : '/admin/inventory');

    setLoading(true);
    setErrorState(null);
    try {
      const res = await apiFetch<AdminProductDto[]>(
        `/api/admin/inventory?${buildParams().toString()}`,
      );
      setItems(res.data);
      setMeta(res.meta ?? { nextCursor: null, limit: 20 });
    } catch (error: unknown) {
      handleApiError(error);
    } finally {
      setLoading(false);
    }
  };

  const handleLoadMore = async (): Promise<void> => {
    if (!meta.nextCursor || loadingMore) {
      return;
    }
    setLoadingMore(true);
    setErrorState(null);
    try {
      const res = await apiFetch<AdminProductDto[]>(
        `/api/admin/inventory?${buildParams({ cursor: meta.nextCursor }).toString()}`,
      );
      setItems((prev) => [...prev, ...res.data]);
      setMeta(res.meta ?? { nextCursor: null, limit: 20 });
    } catch (error: unknown) {
      handleApiError(error);
    } finally {
      setLoadingMore(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-xs font-medium text-[#3C5750]">Inventory oversight (M07)</p>
          <h1 className="text-2xl font-semibold text-[#142B26]">Stock levels</h1>
          <p className="mt-1 text-sm text-[#3C5750]">
            Ordered lowest on-hand first. Enforces whole-unit invariant{' '}
            <code className="font-mono">0 ≤ reserved ≤ onHand</code>.
          </p>
        </div>

        <div className="flex flex-wrap gap-2.5">
          <Link
            href="/admin/inventory/adjustments"
            className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936]"
          >
            <SlidersHorizontal aria-hidden="true" className="h-4 w-4" />
            <span>Adjust stock</span>
          </Link>
          <Link
            href="/admin/inventory/history"
            className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46]"
          >
            <History aria-hidden="true" className="h-4 w-4" />
            <span>Movement ledger</span>
          </Link>
        </div>
      </div>

      {errorState ? (
        <FormErrorSummary message={errorState.message} correlationId={errorState.correlationId} />
      ) : null}

      <form
        onSubmit={(event) => void handleApply(event)}
        className="flex flex-wrap items-end gap-3 rounded-xl border border-[#D8E4DE] bg-white p-4"
      >
        <div className="min-w-[180px] flex-1 space-y-1">
          <label htmlFor="inv-q" className="block text-xs font-medium text-[#3C5750]">
            Search product or SKU
          </label>
          <div className="relative">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#3C5750]"
            />
            <input
              id="inv-q"
              type="search"
              value={q}
              onChange={(event) => setQ(event.target.value)}
              placeholder="Rice, QC-STP..."
              className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] pl-9 pr-3 text-sm text-[#142B26] focus:border-[#075E46] focus:bg-white"
            />
          </div>
        </div>

        <div className="w-52 space-y-1">
          <label htmlFor="inv-cat" className="block text-xs font-medium text-[#3C5750]">
            Category
          </label>
          <select
            id="inv-cat"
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

        <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] px-3 text-sm text-[#142B26]">
          <input
            type="checkbox"
            checked={lowStockOnly}
            onChange={(event) => setLowStockOnly(event.target.checked)}
            className="h-4 w-4 rounded border-[#D8E4DE] text-[#075E46]"
          />
          <span>Low stock only</span>
        </label>

        <button
          type="submit"
          disabled={loading}
          className="inline-flex min-h-[44px] items-center rounded-lg bg-[#075E46] px-5 text-sm font-semibold text-white hover:bg-[#054936] disabled:opacity-60"
        >
          {loading ? 'Filtering...' : 'Apply'}
        </button>
      </form>

      {items.length === 0 ? (
        <div className="rounded-xl border border-[#D8E4DE] bg-white p-8 text-center">
          <h2 className="text-base font-semibold text-[#142B26]">No inventory records match</h2>
          <p className="mt-1 text-sm text-[#3C5750]">
            Add catalog products or adjust filters to review inventory counts.
          </p>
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
                    On Hand
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Reserved
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Available
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Threshold &amp; State
                  </th>
                  <th scope="col" className="px-4 py-3 text-right">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#D8E4DE]">
                {items.map((item) => (
                  <tr key={item.id} className="hover:bg-[#F7FAF8]/70">
                    <td className="px-4 py-3.5 align-top">
                      <div className="flex items-start gap-3">
                        <div className="w-12 shrink-0">
                          <ProductMediaImage src={item.imageUrl} alt={item.name} />
                        </div>
                        <div className="space-y-0.5">
                          <p className="font-semibold text-[#142B26]">{item.name}</p>
                          <p className="qc-tabular font-mono text-xs text-[#3C5750]">
                            SKU {item.sku} · {item.unit}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="qc-tabular px-4 py-3.5 align-top font-semibold text-[#142B26]">
                      {item.onHand}
                    </td>
                    <td className="qc-tabular px-4 py-3.5 align-top text-[#3C5750]">
                      {item.reserved}
                    </td>
                    <td className="qc-tabular px-4 py-3.5 align-top font-semibold text-[#142B26]">
                      {item.available}
                    </td>
                    <td className="px-4 py-3.5 align-top text-xs">
                      <div className="flex flex-col items-start gap-1">
                        {item.isLowStock ? (
                          <span className="inline-flex items-center gap-1 rounded border border-[#F6D3A8] bg-[#FEF6EE] px-2 py-0.5 font-semibold text-[#8A4A00]">
                            <AlertTriangle aria-hidden="true" className="h-3 w-3" />
                            <span>Low (≤ {item.lowStockThreshold})</span>
                          </span>
                        ) : (
                          <span className="qc-tabular text-[#3C5750]">
                            Threshold: {item.lowStockThreshold}
                          </span>
                        )}
                        <span className="text-[11px] text-[#3C5750]">
                          {item.isActive ? 'Active' : 'Archived'} ·{' '}
                          {item.isSellable ? 'Sellable' : 'Paused'}
                        </span>
                      </div>
                    </td>
                    <td className="px-4 py-3.5 text-right align-top">
                      <div className="inline-flex flex-wrap justify-end gap-2">
                        <Link
                          href={`/admin/inventory/adjustments?productId=${encodeURIComponent(item.id)}`}
                          className="inline-flex min-h-[36px] items-center rounded-lg border border-[#075E46] bg-[#EBF5F0] px-2.5 text-xs font-semibold text-[#075E46] hover:bg-[#075E46] hover:text-white"
                        >
                          Adjust stock
                        </Link>
                        <Link
                          href={`/admin/inventory/history?productId=${encodeURIComponent(item.id)}`}
                          className="inline-flex min-h-[36px] items-center rounded-lg border border-[#D8E4DE] bg-white px-2.5 text-xs font-semibold text-[#142B26] hover:border-[#075E46]"
                        >
                          History
                        </Link>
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
                {loadingMore ? 'Loading more...' : 'Load more'}
              </button>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
