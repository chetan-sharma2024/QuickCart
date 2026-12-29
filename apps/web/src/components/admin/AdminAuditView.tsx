'use client';

import { ChevronDown, ChevronUp, Eye, RefreshCw, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import {
  AGGREGATE_TYPES,
  type AuditEntryDto,
  type AuditSort,
  type PaginationMeta,
} from '@quickcart/contracts';
import { FormErrorSummary } from '@/components/identity/FormErrorSummary';
import { ApiRequestError, apiFetch } from '@/lib/client/api';
import { formatOrderTimestamp } from '@/lib/client/store-format';

export interface AdminAuditFilterState {
  actorId: string;
  entityType: string;
  entityId: string;
  action: string;
  from: string;
  to: string;
  sort: AuditSort;
}

interface AdminAuditViewProps {
  initialItems: AuditEntryDto[];
  initialMeta: PaginationMeta;
  initialFilters: AdminAuditFilterState;
  initialError?: string | null;
}

function buildAuditQueryString(filters: AdminAuditFilterState, cursor?: string | null): string {
  const params = new URLSearchParams();
  params.set('limit', '20');
  params.set('sort', filters.sort);
  if (filters.actorId.trim()) params.set('actorId', filters.actorId.trim());
  if (filters.entityType) params.set('entityType', filters.entityType);
  if (filters.entityId.trim()) params.set('entityId', filters.entityId.trim());
  if (filters.action.trim()) params.set('action', filters.action.trim());
  if (filters.from) params.set('from', filters.from);
  if (filters.to) params.set('to', filters.to);
  if (cursor) params.set('cursor', cursor);
  return params.toString();
}

function computeChangedKeys(
  before?: Record<string, unknown>,
  after?: Record<string, unknown>,
): string[] {
  const keys = new Set<string>([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  const changed: string[] = [];
  for (const key of keys) {
    const bVal = before ? JSON.stringify(before[key]) : undefined;
    const aVal = after ? JSON.stringify(after[key]) : undefined;
    if (bVal !== aVal) {
      changed.push(key);
    }
  }
  return changed.sort();
}

export function AdminAuditView({
  initialItems,
  initialMeta,
  initialFilters,
  initialError = null,
}: AdminAuditViewProps) {
  const [items, setItems] = useState<AuditEntryDto[]>(initialItems);
  const [meta, setMeta] = useState<PaginationMeta>(initialMeta);
  const [filters, setFilters] = useState<AdminAuditFilterState>(initialFilters);
  const [activeFilters, setActiveFilters] = useState<AdminAuditFilterState>(initialFilters);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [listError, setListError] = useState<{
    message: string;
    correlationId?: string;
  } | null>(initialError ? { message: initialError } : null);
  const [selectedEntry, setSelectedEntry] = useState<AuditEntryDto | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const loadAuditEntries = async (
    nextFilters: AdminAuditFilterState,
    cursor?: string | null,
    append = false,
  ): Promise<void> => {
    if (append) {
      setLoadingMore(true);
    } else {
      setLoading(true);
    }
    setListError(null);

    try {
      const qs = buildAuditQueryString(nextFilters, cursor);
      const response = await apiFetch<AuditEntryDto[]>(`/api/admin/audit?${qs}`);
      setItems((prev) => (append ? [...prev, ...response.data] : response.data));
      setMeta(response.meta ?? { nextCursor: null, limit: 20 });
      setActiveFilters(nextFilters);
    } catch (error: unknown) {
      if (error instanceof ApiRequestError) {
        setListError({
          message: error.message,
          ...(error.correlationId ? { correlationId: error.correlationId } : {}),
        });
      } else {
        setListError({ message: 'Unable to load audit log records right now.' });
      }
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  };

  const handleApplyFilters = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void loadAuditEntries(filters, null, false);
  };

  const handleResetFilters = (): void => {
    const empty: AdminAuditFilterState = {
      actorId: '',
      entityType: '',
      entityId: '',
      action: '',
      from: '',
      to: '',
      sort: 'newest',
    };
    setFilters(empty);
    void loadAuditEntries(empty, null, false);
  };

  const selectedChangedKeys = selectedEntry
    ? computeChangedKeys(selectedEntry.before, selectedEntry.after)
    : [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <p className="text-xs font-medium text-[#3C5750]">
            Governance &amp; Compliance · M17 · Read-only Ledger
          </p>
          <h1 className="text-2xl font-semibold tracking-tight text-[#142B26]">
            Privileged audit log
          </h1>
          <p className="text-sm text-[#3C5750]">
            Inspect append-only operational mutations with allowlisted state diffs and request
            correlation IDs. Secrets, tokens, coordinates, and street addresses remain redacted.
          </p>
        </div>

        <button
          type="button"
          disabled={loading}
          onClick={() => void loadAuditEntries(activeFilters, null, false)}
          className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-[#075E46] bg-white px-4 text-sm font-semibold text-[#075E46] hover:bg-[#EBF5F0] disabled:opacity-60"
        >
          <RefreshCw aria-hidden="true" className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          <span>{loading ? 'Refreshing...' : 'Refresh'}</span>
        </button>
      </div>

      <form
        onSubmit={handleApplyFilters}
        className="grid gap-3 rounded-xl border border-[#D8E4DE] bg-white p-4 sm:grid-cols-2 lg:grid-cols-4"
      >
        <div className="space-y-1">
          <label htmlFor="audit-entity-type" className="block text-xs font-medium text-[#3C5750]">
            Entity type
          </label>
          <select
            id="audit-entity-type"
            value={filters.entityType}
            onChange={(event) =>
              setFilters((prev) => ({ ...prev, entityType: event.target.value }))
            }
            className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26]"
          >
            <option value="">All entity types</option>
            {AGGREGATE_TYPES.map((type) => (
              <option key={type} value={type}>
                {type}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1">
          <label htmlFor="audit-action" className="block text-xs font-medium text-[#3C5750]">
            Action
          </label>
          <input
            id="audit-action"
            type="text"
            value={filters.action}
            onChange={(event) => setFilters((prev) => ({ ...prev, action: event.target.value }))}
            placeholder="e.g. recovery.work_retried"
            className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26]"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="audit-actor-id" className="block text-xs font-medium text-[#3C5750]">
            Actor ID
          </label>
          <input
            id="audit-actor-id"
            type="text"
            value={filters.actorId}
            onChange={(event) => setFilters((prev) => ({ ...prev, actorId: event.target.value }))}
            placeholder="24-char ObjectId"
            className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 font-mono text-xs text-[#142B26]"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="audit-entity-id" className="block text-xs font-medium text-[#3C5750]">
            Entity ID
          </label>
          <input
            id="audit-entity-id"
            type="text"
            value={filters.entityId}
            onChange={(event) => setFilters((prev) => ({ ...prev, entityId: event.target.value }))}
            placeholder="24-char ObjectId"
            className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 font-mono text-xs text-[#142B26]"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="audit-from" className="block text-xs font-medium text-[#3C5750]">
            From date
          </label>
          <input
            id="audit-from"
            type="date"
            value={filters.from}
            onChange={(event) => setFilters((prev) => ({ ...prev, from: event.target.value }))}
            className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26]"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="audit-to" className="block text-xs font-medium text-[#3C5750]">
            To date
          </label>
          <input
            id="audit-to"
            type="date"
            value={filters.to}
            onChange={(event) => setFilters((prev) => ({ ...prev, to: event.target.value }))}
            className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26]"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="audit-sort" className="block text-xs font-medium text-[#3C5750]">
            Order
          </label>
          <select
            id="audit-sort"
            value={filters.sort}
            onChange={(event) =>
              setFilters((prev) => ({
                ...prev,
                sort: event.target.value === 'oldest' ? 'oldest' : 'newest',
              }))
            }
            className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26]"
          >
            <option value="newest">Newest first</option>
            <option value="oldest">Oldest first</option>
          </select>
        </div>

        <div className="flex items-end gap-2">
          <button
            type="submit"
            disabled={loading}
            className="inline-flex min-h-[44px] flex-1 items-center justify-center rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936] disabled:opacity-60"
          >
            Apply
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={handleResetFilters}
            className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm font-medium text-[#142B26] hover:border-[#075E46]"
          >
            Reset
          </button>
        </div>
      </form>

      {listError ? (
        <div className="space-y-3">
          <FormErrorSummary
            title="Could not load audit log"
            message={listError.message}
            {...(listError.correlationId ? { correlationId: listError.correlationId } : {})}
          />
          <button
            type="button"
            onClick={() => void loadAuditEntries(activeFilters, null, false)}
            className="inline-flex min-h-[44px] items-center rounded-lg border border-[#075E46] bg-white px-4 text-sm font-semibold text-[#075E46] hover:bg-[#EBF5F0]"
          >
            Try again
          </button>
        </div>
      ) : null}

      {loading && items.length === 0 ? (
        <div className="space-y-3" aria-busy="true" aria-label="Loading audit entries">
          {[1, 2, 3].map((row) => (
            <div
              key={row}
              className="h-20 animate-pulse rounded-xl border border-[#D8E4DE] bg-white"
            />
          ))}
        </div>
      ) : null}

      {!loading && items.length === 0 && !listError ? (
        <div className="rounded-xl border border-[#D8E4DE] bg-white p-8 text-center">
          <p className="text-base font-semibold text-[#142B26]">No audit entries match</p>
          <p className="mt-1 text-sm text-[#3C5750]">
            Adjust the actor, entity, action, or store date range filters to inspect historical
            changes.
          </p>
        </div>
      ) : null}

      {items.length > 0 ? (
        <>
          <div className="hidden overflow-hidden rounded-xl border border-[#D8E4DE] bg-white lg:block">
            <table className="w-full border-collapse text-left text-sm">
              <thead className="border-b border-[#D8E4DE] bg-[#F7FAF8] text-xs font-semibold uppercase tracking-wide text-[#3C5750]">
                <tr>
                  <th className="px-4 py-3">Timestamp</th>
                  <th className="px-4 py-3">Actor</th>
                  <th className="px-4 py-3">Action &amp; Target</th>
                  <th className="px-4 py-3">Reason &amp; Correlation</th>
                  <th className="px-4 py-3 text-right">State Diff</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E4ECE8]">
                {items.map((entry) => {
                  const hasSnapshot = Boolean(entry.before || entry.after);
                  const changedCount = computeChangedKeys(entry.before, entry.after).length;
                  const isExpanded = expandedId === entry.id;
                  return (
                    <tr key={entry.id} className="align-top hover:bg-[#FAFDFB]">
                      <td className="qc-tabular whitespace-nowrap px-4 py-3.5 text-xs text-[#3C5750]">
                        {formatOrderTimestamp(entry.occurredAt)}
                      </td>
                      <td className="px-4 py-3.5">
                        <p className="font-medium text-[#142B26]">
                          {entry.actorName ?? entry.actorType}
                        </p>
                        <p className="mt-0.5 font-mono text-xs text-[#3C5750]">
                          {entry.actorType} · {entry.actorId ?? 'system'}
                        </p>
                      </td>
                      <td className="px-4 py-3.5">
                        <p className="font-mono text-xs font-semibold text-[#075E46]">
                          {entry.action}
                        </p>
                        <p className="mt-0.5 text-xs text-[#3C5750]">
                          {entry.entityType} · <span className="font-mono">{entry.entityId}</span>
                        </p>
                        {isExpanded && hasSnapshot ? (
                          <div className="mt-3 grid gap-2 rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] p-3 text-xs lg:grid-cols-2">
                            <div>
                              <p className="font-semibold text-[#3C5750]">Before (redacted)</p>
                              <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-all font-mono text-[11px] text-[#142B26]">
                                {entry.before ? JSON.stringify(entry.before, null, 2) : '—'}
                              </pre>
                            </div>
                            <div>
                              <p className="font-semibold text-[#3C5750]">After (redacted)</p>
                              <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-all font-mono text-[11px] text-[#142B26]">
                                {entry.after ? JSON.stringify(entry.after, null, 2) : '—'}
                              </pre>
                            </div>
                          </div>
                        ) : null}
                      </td>
                      <td className="px-4 py-3.5">
                        <p className="text-xs text-[#142B26]">
                          {entry.reason ?? 'No operator note recorded'}
                        </p>
                        <p className="mt-0.5 font-mono text-xs text-[#3C5750]">
                          CID: {entry.correlationId}
                        </p>
                      </td>
                      <td className="px-4 py-3.5 text-right">
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setExpandedId(isExpanded ? null : entry.id)}
                            disabled={!hasSnapshot}
                            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#D8E4DE] bg-white px-2.5 text-xs font-medium text-[#142B26] hover:border-[#075E46] disabled:opacity-50"
                          >
                            {isExpanded ? (
                              <ChevronUp aria-hidden="true" className="h-3.5 w-3.5" />
                            ) : (
                              <ChevronDown aria-hidden="true" className="h-3.5 w-3.5" />
                            )}
                            <span>{changedCount} fields</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setSelectedEntry(entry)}
                            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#075E46] bg-white px-3 text-xs font-semibold text-[#075E46] hover:bg-[#EBF5F0]"
                          >
                            <Eye aria-hidden="true" className="h-3.5 w-3.5" />
                            <span>Inspect</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="space-y-3 lg:hidden">
            {items.map((entry) => (
              <article
                key={entry.id}
                className="space-y-2 rounded-xl border border-[#D8E4DE] bg-white p-4"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="font-mono text-xs font-semibold text-[#075E46]">{entry.action}</p>
                    <p className="qc-tabular mt-0.5 text-xs text-[#3C5750]">
                      {formatOrderTimestamp(entry.occurredAt)}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelectedEntry(entry)}
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-[#075E46] bg-white px-3 text-xs font-semibold text-[#075E46]"
                  >
                    <Eye aria-hidden="true" className="h-3.5 w-3.5" />
                    <span>Diff</span>
                  </button>
                </div>
                <p className="text-xs text-[#142B26]">
                  {entry.actorName ?? entry.actorType} · {entry.entityType}{' '}
                  <span className="font-mono">{entry.entityId}</span>
                </p>
                {entry.reason ? <p className="text-xs text-[#3C5750]">{entry.reason}</p> : null}
                <p className="truncate font-mono text-[11px] text-[#3C5750]">
                  CID: {entry.correlationId}
                </p>
              </article>
            ))}
          </div>

          {meta.nextCursor ? (
            <div className="flex justify-center">
              <button
                type="button"
                disabled={loadingMore}
                onClick={() => void loadAuditEntries(activeFilters, meta.nextCursor, true)}
                className="inline-flex min-h-[44px] items-center rounded-lg border border-[#075E46] bg-white px-5 text-sm font-semibold text-[#075E46] hover:bg-[#EBF5F0] disabled:opacity-60"
              >
                {loadingMore ? 'Loading more...' : 'Load more entries'}
              </button>
            </div>
          ) : null}
        </>
      ) : null}

      {selectedEntry ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="audit-snapshot-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
        >
          <div
            className="fixed inset-0 bg-[#142B26]/50 backdrop-blur-xs"
            onClick={() => setSelectedEntry(null)}
          />
          <div className="relative z-10 max-h-[85vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-[#D8E4DE] bg-white p-6 shadow-xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="font-mono text-xs font-semibold text-[#075E46]">
                  {selectedEntry.action}
                </p>
                <h2 id="audit-snapshot-title" className="mt-1 text-lg font-semibold text-[#142B26]">
                  Redacted state snapshot
                </h2>
                <p className="mt-0.5 text-xs text-[#3C5750]">
                  {selectedEntry.entityType} ·{' '}
                  <span className="font-mono">{selectedEntry.entityId}</span> ·{' '}
                  {formatOrderTimestamp(selectedEntry.occurredAt)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedEntry(null)}
                aria-label="Close snapshot modal"
                className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-[#D8E4DE] text-[#3C5750] hover:bg-[#F7FAF8]"
              >
                <X aria-hidden="true" className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-2 rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] p-3 text-xs text-[#142B26]">
              <p>
                <span className="font-semibold text-[#3C5750]">Actor:</span>{' '}
                {selectedEntry.actorName ?? selectedEntry.actorType} (
                <span className="font-mono">{selectedEntry.actorId ?? 'system'}</span>)
              </p>
              <p>
                <span className="font-semibold text-[#3C5750]">Correlation ID:</span>{' '}
                <span className="font-mono">{selectedEntry.correlationId}</span>
              </p>
              {selectedEntry.reason ? (
                <p>
                  <span className="font-semibold text-[#3C5750]">Reason:</span>{' '}
                  {selectedEntry.reason}
                </p>
              ) : null}
              <p>
                <span className="font-semibold text-[#3C5750]">Changed allowlisted keys:</span>{' '}
                {selectedChangedKeys.length > 0 ? selectedChangedKeys.join(', ') : 'None'}
              </p>
            </div>

            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <div className="rounded-lg border border-[#D8E4DE] p-3">
                <p className="text-xs font-semibold text-[#3C5750]">Before</p>
                <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-all font-mono text-xs text-[#142B26]">
                  {selectedEntry.before
                    ? JSON.stringify(selectedEntry.before, null, 2)
                    : 'No prior state recorded'}
                </pre>
              </div>
              <div className="rounded-lg border border-[#D8E4DE] p-3">
                <p className="text-xs font-semibold text-[#3C5750]">After</p>
                <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-all font-mono text-xs text-[#142B26]">
                  {selectedEntry.after
                    ? JSON.stringify(selectedEntry.after, null, 2)
                    : 'No post-mutation snapshot recorded'}
                </pre>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
