'use client';

import { ArrowLeft, SlidersHorizontal } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import {
  INVENTORY_MOVEMENT_TYPES,
  type AdminProductDto,
  type InventoryMovementDto,
  type InventoryMovementType,
  type PaginationMeta,
} from '@quickcart/contracts';
import { FormErrorSummary } from '@/components/identity/FormErrorSummary';
import { ApiRequestError, apiFetch, clearClientSensitiveState } from '@/lib/client/api';

interface AdminInventoryHistoryViewProps {
  initialItems: InventoryMovementDto[];
  initialMeta: PaginationMeta;
  products: AdminProductDto[];
  storeTimeZone: string;
  initialQuery: {
    productId?: string;
    type?: InventoryMovementType;
    from?: string;
    to?: string;
  };
}

function formatDateInTimeZone(iso: string, timeZone: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  try {
    return new Intl.DateTimeFormat('en-IN', {
      dateStyle: 'medium',
      timeStyle: 'medium',
      timeZone,
    }).format(date);
  } catch {
    return date.toISOString();
  }
}

export function AdminInventoryHistoryView({
  initialItems,
  initialMeta,
  products,
  storeTimeZone,
  initialQuery,
}: AdminInventoryHistoryViewProps) {
  const router = useRouter();
  const [items, setItems] = useState<InventoryMovementDto[]>(initialItems);
  const [meta, setMeta] = useState<PaginationMeta>(initialMeta);

  const [productId, setProductId] = useState(initialQuery.productId ?? '');
  const [movementType, setMovementType] = useState<string>(initialQuery.type ?? '');
  const [fromDate, setFromDate] = useState(initialQuery.from ?? '');
  const [toDate, setToDate] = useState(initialQuery.to ?? '');

  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [errorState, setErrorState] = useState<{
    message: string;
    correlationId?: string;
  } | null>(null);

  const buildParams = (overrides: { cursor?: string } = {}): URLSearchParams => {
    const params = new URLSearchParams();
    params.set('limit', '20');
    if (productId) {
      params.set('productId', productId);
    }
    if (movementType) {
      params.set('type', movementType);
    }
    if (fromDate) {
      params.set('from', fromDate);
    }
    if (toDate) {
      params.set('to', toDate);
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
    setErrorState({ message: 'Unable to load inventory movement history right now.' });
  };

  const handleApplyFilters = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    const urlParams = buildParams();
    urlParams.delete('limit');
    const qs = urlParams.toString();
    router.replace(qs ? `/admin/inventory/history?${qs}` : '/admin/inventory/history');

    setLoading(true);
    setErrorState(null);
    try {
      const res = await apiFetch<InventoryMovementDto[]>(
        `/api/admin/inventory/history?${buildParams().toString()}`,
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
      const res = await apiFetch<InventoryMovementDto[]>(
        `/api/admin/inventory/history?${buildParams({ cursor: meta.nextCursor }).toString()}`,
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
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <Link
            href="/admin/inventory"
            className="inline-flex min-h-[36px] items-center gap-1.5 text-sm font-semibold text-[#075E46] hover:underline"
          >
            <ArrowLeft aria-hidden="true" className="h-4 w-4" />
            <span>Back to inventory levels</span>
          </Link>
          <p className="text-xs font-medium text-[#3C5750]">
            Immutable movement ledger (M09) · Store timezone: {storeTimeZone}
          </p>
          <h1 className="text-2xl font-semibold text-[#142B26]">Inventory movement history</h1>
        </div>

        <Link
          href={
            productId
              ? `/admin/inventory/adjustments?productId=${encodeURIComponent(productId)}`
              : '/admin/inventory/adjustments'
          }
          className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936]"
        >
          <SlidersHorizontal aria-hidden="true" className="h-4 w-4" />
          <span>New adjustment</span>
        </Link>
      </div>

      {errorState ? (
        <FormErrorSummary message={errorState.message} correlationId={errorState.correlationId} />
      ) : null}

      <form
        onSubmit={(event) => void handleApplyFilters(event)}
        className="grid gap-3 rounded-xl border border-[#D8E4DE] bg-white p-4 sm:grid-cols-2 lg:grid-cols-5"
      >
        <div className="space-y-1 lg:col-span-2">
          <label htmlFor="hist-prod" className="block text-xs font-medium text-[#3C5750]">
            Product
          </label>
          <select
            id="hist-prod"
            value={productId}
            onChange={(event) => setProductId(event.target.value)}
            className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26] focus:border-[#075E46]"
          >
            <option value="">All products</option>
            {products.map((prod) => (
              <option key={prod.id} value={prod.id}>
                {prod.name} ({prod.sku})
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1">
          <label htmlFor="hist-type" className="block text-xs font-medium text-[#3C5750]">
            Movement type
          </label>
          <select
            id="hist-type"
            value={movementType}
            onChange={(event) => setMovementType(event.target.value)}
            className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26] focus:border-[#075E46]"
          >
            <option value="">All types</option>
            {INVENTORY_MOVEMENT_TYPES.map((typeOption) => (
              <option key={typeOption} value={typeOption}>
                {typeOption}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1">
          <label htmlFor="hist-from" className="block text-xs font-medium text-[#3C5750]">
            From ({storeTimeZone})
          </label>
          <input
            id="hist-from"
            type="date"
            value={fromDate}
            onChange={(event) => setFromDate(event.target.value)}
            className="qc-tabular min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26] focus:border-[#075E46]"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="hist-to" className="block text-xs font-medium text-[#3C5750]">
            To ({storeTimeZone})
          </label>
          <input
            id="hist-to"
            type="date"
            value={toDate}
            onChange={(event) => setToDate(event.target.value)}
            className="qc-tabular min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26] focus:border-[#075E46]"
          />
        </div>

        <div className="flex justify-end gap-2 sm:col-span-2 lg:col-span-5">
          <Link
            href="/admin/inventory/history"
            className="inline-flex min-h-[44px] items-center rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26]"
          >
            Reset
          </Link>
          <button
            type="submit"
            disabled={loading}
            className="inline-flex min-h-[44px] items-center rounded-lg bg-[#075E46] px-5 text-sm font-semibold text-white hover:bg-[#054936] disabled:opacity-60"
          >
            {loading ? 'Filtering...' : 'Filter ledger'}
          </button>
        </div>
      </form>

      {items.length === 0 ? (
        <div className="rounded-xl border border-[#D8E4DE] bg-white p-8 text-center">
          <h2 className="text-base font-semibold text-[#142B26]">No movement records match</h2>
          <p className="mt-1 text-sm text-[#3C5750]">
            Create a product with opening stock or record an inventory adjustment to view immutable
            ledger entries.
          </p>
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-[#D8E4DE] bg-white">
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-[#D8E4DE] text-left text-sm">
              <thead className="bg-[#F7FAF8] text-xs font-semibold uppercase tracking-wide text-[#3C5750]">
                <tr>
                  <th scope="col" className="px-4 py-3">
                    Timestamp ({storeTimeZone})
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Product
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Type &amp; Delta
                  </th>
                  <th scope="col" className="px-4 py-3">
                    After Update
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Actor &amp; Reason
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Reference
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#D8E4DE]">
                {items.map((entry) => (
                  <tr key={entry.id} className="hover:bg-[#F7FAF8]/70">
                    <td className="qc-tabular px-4 py-3.5 align-top text-xs">
                      <p className="font-medium text-[#142B26]">
                        {formatDateInTimeZone(entry.occurredAt, storeTimeZone)}
                      </p>
                      <p className="font-mono text-[11px] text-[#3C5750]">{entry.occurredAt}</p>
                    </td>
                    <td className="px-4 py-3.5 align-top text-xs">
                      <p className="font-semibold text-[#142B26]">
                        {entry.productName ?? entry.productId}
                      </p>
                      {entry.productSku ? (
                        <p className="font-mono text-[#3C5750]">{entry.productSku}</p>
                      ) : null}
                    </td>
                    <td className="qc-tabular px-4 py-3.5 align-top text-xs">
                      <span className="inline-flex rounded-md border border-[#D8E4DE] bg-[#F7FAF8] px-2 py-0.5 font-semibold text-[#142B26]">
                        {entry.type}
                      </span>
                      <p
                        className={`mt-1 font-semibold ${
                          entry.onHandDelta > 0
                            ? 'text-[#16794B]'
                            : entry.onHandDelta < 0
                              ? 'text-[#B42318]'
                              : 'text-[#3C5750]'
                        }`}
                      >
                        On-hand:{' '}
                        {entry.onHandDelta > 0 ? `+${entry.onHandDelta}` : entry.onHandDelta}
                        {entry.reservedDelta !== 0
                          ? ` · Reserved: ${entry.reservedDelta > 0 ? `+${entry.reservedDelta}` : entry.reservedDelta}`
                          : ''}
                      </p>
                    </td>
                    <td className="qc-tabular px-4 py-3.5 align-top text-xs">
                      <p className="font-semibold text-[#142B26]">On-hand: {entry.onHandAfter}</p>
                      <p className="text-[#3C5750]">Reserved: {entry.reservedAfter}</p>
                    </td>
                    <td className="px-4 py-3.5 align-top text-xs">
                      <p className="font-medium text-[#142B26]">{entry.reason}</p>
                      <p className="mt-0.5 text-[#3C5750]">
                        {entry.actorName
                          ? `${entry.actorName} (${entry.actorType})`
                          : entry.actorType}
                      </p>
                    </td>
                    <td className="px-4 py-3.5 align-top font-mono text-[11px] text-[#3C5750]">
                      {entry.operationKey}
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
                {loadingMore ? 'Loading more...' : 'Load more entries'}
              </button>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
