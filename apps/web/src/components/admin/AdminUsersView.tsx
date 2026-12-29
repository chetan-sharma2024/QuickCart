'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Lock,
  Mail,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  UserPlus,
  UserX,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  type AdminUserDetail,
  type PaginationMeta,
  type ResendStaffInviteResponse,
  type UserAdmin,
  type UserRole,
  type UserStatus,
} from '@quickcart/contracts';
import {
  ApiRequestError,
  apiFetch,
  clearClientSensitiveState,
  formatUtcDateTime,
} from '@/lib/client/api';
import { ConfirmActionDialog } from '@/components/identity/ConfirmActionDialog';
import { FormErrorSummary } from '@/components/identity/FormErrorSummary';

interface AdminUsersViewProps {
  initialItems: UserAdmin[];
  initialMeta: PaginationMeta;
  initialQuery?: {
    q?: string;
    role?: UserRole;
    status?: UserStatus;
  };
  currentAdminId: string;
}

const ROLE_LABELS: Record<UserRole, string> = {
  customer: 'Customer',
  admin: 'Store Admin',
  delivery: 'Delivery Partner',
};

function renderStatusBadge(status: UserStatus) {
  switch (status) {
    case 'Active':
      return (
        <span className="inline-flex items-center gap-1 rounded-md border border-[#B7E4C7] bg-[#ECFDF3] px-2 py-0.5 text-xs font-semibold text-[#16794B]">
          <CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5" />
          <span>Active</span>
        </span>
      );
    case 'PendingActivation':
      return (
        <span className="inline-flex items-center gap-1 rounded-md border border-[#F6D3A8] bg-[#FEF6EE] px-2 py-0.5 text-xs font-semibold text-[#8A4A00]">
          <Clock aria-hidden="true" className="h-3.5 w-3.5" />
          <span>Pending activation</span>
        </span>
      );
    case 'Suspended':
      return (
        <span className="inline-flex items-center gap-1 rounded-md border border-[#F3C5C1] bg-[#FEF3F2] px-2 py-0.5 text-xs font-semibold text-[#B42318]">
          <ShieldAlert aria-hidden="true" className="h-3.5 w-3.5" />
          <span>Suspended</span>
        </span>
      );
  }
}

export function AdminUsersView({
  initialItems,
  initialMeta,
  initialQuery,
  currentAdminId,
}: AdminUsersViewProps) {
  const router = useRouter();
  const drawerCloseRef = useRef<HTMLButtonElement | null>(null);
  const lastDrawerTriggerRef = useRef<HTMLButtonElement | null>(null);

  const [items, setItems] = useState<UserAdmin[]>(initialItems);
  const [meta, setMeta] = useState<PaginationMeta>(initialMeta);
  const [searchInput, setSearchInput] = useState(initialQuery?.q ?? '');
  const [roleFilter, setRoleFilter] = useState<string>(initialQuery?.role ?? 'all');
  const [statusFilter, setStatusFilter] = useState<string>(initialQuery?.status ?? 'all');
  const [appliedFilter, setAppliedFilter] = useState<{
    q: string;
    role: string;
    status: string;
  }>({
    q: initialQuery?.q ?? '',
    role: initialQuery?.role ?? 'all',
    status: initialQuery?.status ?? 'all',
  });

  const [loadingList, setLoadingList] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [listError, setListError] = useState<{
    message: string;
    correlationId?: string;
  } | null>(null);

  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const [drawerDetail, setDrawerDetail] = useState<AdminUserDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState<{
    message: string;
    correlationId?: string;
  } | null>(null);
  const [detailNotice, setDetailNotice] = useState<string | null>(null);
  const [resendingInvite, setResendingInvite] = useState(false);

  const [confirmTarget, setConfirmTarget] = useState<{
    mode: 'Suspend' | 'Reactivate';
    user: UserAdmin;
  } | null>(null);
  const [confirmPending, setConfirmPending] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);

  const buildQueryString = useCallback(
    (filters: { q: string; role: string; status: string }, cursor?: string | null): string => {
      const params = new URLSearchParams();
      params.set('limit', String(meta.limit || 20));
      if (filters.q.trim()) {
        params.set('q', filters.q.trim());
      }
      if (filters.role !== 'all') {
        params.set('role', filters.role);
      }
      if (filters.status !== 'all') {
        params.set('status', filters.status);
      }
      if (cursor) {
        params.set('cursor', cursor);
      }
      return params.toString();
    },
    [meta.limit],
  );

  const fetchUsers = useCallback(
    async (
      filters: { q: string; role: string; status: string },
      options: { cursor?: string | null; append?: boolean } = {},
    ): Promise<void> => {
      const append = Boolean(options.append);
      if (append) {
        setLoadingMore(true);
      } else {
        setLoadingList(true);
      }
      setListError(null);

      try {
        const qs = buildQueryString(filters, options.cursor);
        const res = await apiFetch<UserAdmin[]>(`/api/admin/users?${qs}`);
        setItems((prev) => (append ? [...prev, ...res.data] : res.data));
        if (res.meta) {
          setMeta(res.meta);
        } else {
          setMeta({ nextCursor: null, limit: 20 });
        }
      } catch (error: unknown) {
        if (error instanceof ApiRequestError) {
          if (error.status === 401) {
            clearClientSensitiveState();
            router.push('/login?reason=session_expired');
            return;
          }
          setListError({
            message: error.message,
            ...(error.correlationId ? { correlationId: error.correlationId } : {}),
          });
        } else {
          setListError({ message: 'Unable to load user directory right now.' });
        }
      } finally {
        setLoadingList(false);
        setLoadingMore(false);
      }
    },
    [buildQueryString, router],
  );

  const loadDetail = useCallback(
    async (userId: string): Promise<void> => {
      setLoadingDetail(true);
      setDetailError(null);
      try {
        const res = await apiFetch<AdminUserDetail>(
          `/api/admin/users/${encodeURIComponent(userId)}`,
        );
        setDrawerDetail(res.data);
        setItems((prev) =>
          prev.map((item) => (item.id === res.data.user.id ? res.data.user : item)),
        );
      } catch (error: unknown) {
        if (error instanceof ApiRequestError) {
          if (error.status === 401) {
            clearClientSensitiveState();
            router.push('/login?reason=session_expired');
            return;
          }
          setDetailError({
            message: error.message,
            ...(error.correlationId ? { correlationId: error.correlationId } : {}),
          });
        } else {
          setDetailError({ message: 'Could not load user detail.' });
        }
      } finally {
        setLoadingDetail(false);
      }
    },
    [router],
  );

  const closeDrawer = useCallback((): void => {
    setSelectedUserId(null);
    setDrawerDetail(null);
    setDetailError(null);
    setDetailNotice(null);
    lastDrawerTriggerRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!selectedUserId) {
      return;
    }
    drawerCloseRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !confirmTarget) {
        event.preventDefault();
        closeDrawer();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [selectedUserId, confirmTarget, closeDrawer]);

  const handleOpenDetail = (userId: string, triggerButton: HTMLButtonElement): void => {
    lastDrawerTriggerRef.current = triggerButton;
    setSelectedUserId(userId);
    setDrawerDetail(null);
    setDetailNotice(null);
    void loadDetail(userId);
  };

  const handleFilterSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const nextFilters = {
      q: searchInput.trim(),
      role: roleFilter,
      status: statusFilter,
    };
    setAppliedFilter(nextFilters);
    void fetchUsers(nextFilters);
  };

  const handleResetFilters = (): void => {
    setSearchInput('');
    setRoleFilter('all');
    setStatusFilter('all');
    const resetFilters = { q: '', role: 'all', status: 'all' };
    setAppliedFilter(resetFilters);
    void fetchUsers(resetFilters);
  };

  const handleResendInvite = async (user: UserAdmin): Promise<void> => {
    if (resendingInvite) {
      return;
    }
    setResendingInvite(true);
    setDetailError(null);
    setDetailNotice(null);

    try {
      const res = await apiFetch<ResendStaffInviteResponse>(
        `/api/admin/staff/${encodeURIComponent(user.id)}/resend-invite`,
        {
          method: 'POST',
          body: { expectedVersion: user.version },
        },
      );
      setDetailNotice(
        `Fresh staff invitation dispatched. Expires ${formatUtcDateTime(res.data.inviteExpiresAt)}.`,
      );
      await loadDetail(user.id);
    } catch (error: unknown) {
      if (error instanceof ApiRequestError) {
        if (error.status === 401) {
          clearClientSensitiveState();
          router.push('/login?reason=session_expired');
          return;
        }
        if (error.code === 'VERSION_CONFLICT') {
          await loadDetail(user.id);
        }
        setDetailError({
          message: error.message,
          ...(error.correlationId ? { correlationId: error.correlationId } : {}),
        });
      } else {
        setDetailError({ message: 'Unable to resend invitation right now.' });
      }
    } finally {
      setResendingInvite(false);
    }
  };

  const handleConfirmStatusChange = async (reason: string): Promise<void> => {
    if (!confirmTarget || confirmPending) {
      return;
    }

    const nextStatus = confirmTarget.mode === 'Suspend' ? 'Suspended' : 'Active';
    setConfirmPending(true);
    setConfirmError(null);

    try {
      const res = await apiFetch<UserAdmin>(
        `/api/admin/users/${encodeURIComponent(confirmTarget.user.id)}/status`,
        {
          method: 'PATCH',
          body: {
            status: nextStatus,
            reason,
            expectedVersion: confirmTarget.user.version,
          },
        },
      );

      setItems((prev) => prev.map((item) => (item.id === res.data.id ? res.data : item)));
      if (drawerDetail?.user.id === res.data.id) {
        setDrawerDetail((prev) => (prev ? { ...prev, user: res.data } : null));
      }
      setDetailNotice(
        res.data.status === 'Suspended'
          ? 'User account suspended and all active sessions revoked.'
          : 'User account reactivated.',
      );
      setConfirmTarget(null);
      router.refresh();
    } catch (error: unknown) {
      if (error instanceof ApiRequestError) {
        if (error.status === 401) {
          clearClientSensitiveState();
          router.push('/login?reason=session_expired');
          return;
        }
        if (error.code === 'VERSION_CONFLICT') {
          await loadDetail(confirmTarget.user.id);
        }
        setConfirmError(
          error.correlationId ? `${error.message} (Ref: ${error.correlationId})` : error.message,
        );
      } else {
        setConfirmError('Could not update account status. Please retry.');
      }
    } finally {
      setConfirmPending(false);
    }
  };

  const hasFiltersActive =
    appliedFilter.q.length > 0 || appliedFilter.role !== 'all' || appliedFilter.status !== 'all';

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <p className="text-xs font-medium text-[#3C5750]">Access governance (M14)</p>
          <h1 className="text-2xl font-semibold tracking-tight text-[#142B26]">
            Users &amp; staff directory
          </h1>
          <p className="text-sm text-[#3C5750]">
            Inspect customer and staff activation states, resend pending staff invitations, and
            enforce audited suspension rules.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => void fetchUsers(appliedFilter)}
            disabled={loadingList}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46] disabled:opacity-60"
          >
            <RefreshCw aria-hidden="true" className="h-4 w-4" />
            <span>{loadingList ? 'Refreshing...' : 'Refresh'}</span>
          </button>
          <Link
            href="/admin/staff/invite"
            className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936]"
          >
            <UserPlus aria-hidden="true" className="h-4 w-4" />
            <span>Invite staff</span>
          </Link>
        </div>
      </div>

      <section
        aria-label="Filter users"
        className="rounded-xl border border-[#D8E4DE] bg-white p-4 sm:p-5"
      >
        <form
          onSubmit={handleFilterSubmit}
          className="grid gap-3 md:grid-cols-[minmax(0,1.4fr)_minmax(0,0.8fr)_minmax(0,0.9fr)_auto]"
        >
          <div>
            <label htmlFor="admin-users-search" className="sr-only">
              Search by name, email, or phone
            </label>
            <div className="relative">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#3C5750]"
              />
              <input
                id="admin-users-search"
                type="search"
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
                placeholder="Search name, email, or E.164 phone"
                className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] pl-9 pr-3 text-sm text-[#142B26] placeholder:text-[#667D77] focus:border-[#075E46] focus:bg-white"
              />
            </div>
          </div>

          <div>
            <label htmlFor="admin-users-role" className="sr-only">
              Filter by role
            </label>
            <select
              id="admin-users-role"
              value={roleFilter}
              onChange={(event) => setRoleFilter(event.target.value)}
              className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26] focus:border-[#075E46]"
            >
              <option value="all">All roles</option>
              <option value="customer">Customer</option>
              <option value="admin">Store Admin</option>
              <option value="delivery">Delivery Partner</option>
            </select>
          </div>

          <div>
            <label htmlFor="admin-users-status" className="sr-only">
              Filter by status
            </label>
            <select
              id="admin-users-status"
              value={statusFilter}
              onChange={(event) => setStatusFilter(event.target.value)}
              className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26] focus:border-[#075E46]"
            >
              <option value="all">All statuses</option>
              <option value="PendingActivation">Pending activation</option>
              <option value="Active">Active</option>
              <option value="Suspended">Suspended</option>
            </select>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="submit"
              disabled={loadingList}
              className="inline-flex min-h-[44px] items-center justify-center rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936] disabled:opacity-60"
            >
              Apply
            </button>
            {hasFiltersActive ? (
              <button
                type="button"
                onClick={handleResetFilters}
                disabled={loadingList}
                className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-[#D8E4DE] bg-white px-3.5 text-sm font-semibold text-[#142B26] hover:border-[#075E46]"
              >
                Reset
              </button>
            ) : null}
          </div>
        </form>
      </section>

      {listError ? (
        <FormErrorSummary
          title="Could not refresh directory"
          message={listError.message}
          correlationId={listError.correlationId}
        />
      ) : null}

      {items.length === 0 && !loadingList ? (
        <section className="rounded-xl border border-[#D8E4DE] bg-white p-8 text-center">
          <h2 className="text-lg font-semibold text-[#142B26]">No matching users found</h2>
          <p className="mt-1 text-sm text-[#3C5750]">
            {hasFiltersActive
              ? 'No accounts match the active search or status filters.'
              : 'No user accounts have been provisioned yet.'}
          </p>
          {hasFiltersActive ? (
            <button
              type="button"
              onClick={handleResetFilters}
              className="mt-4 inline-flex min-h-[44px] items-center rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46]"
            >
              Clear filters
            </button>
          ) : null}
        </section>
      ) : (
        <section className="overflow-hidden rounded-xl border border-[#D8E4DE] bg-white">
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full border-collapse text-left text-sm">
              <thead className="border-b border-[#D8E4DE] bg-[#F7FAF8] text-xs font-semibold uppercase tracking-wide text-[#3C5750]">
                <tr>
                  <th scope="col" className="px-4 py-3">
                    Account
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Role
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Status
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Presence &amp; Locks
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Created
                  </th>
                  <th scope="col" className="px-4 py-3 text-right">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#D8E4DE]">
                {items.map((user) => (
                  <tr key={user.id} className="hover:bg-[#F7FAF8]/70">
                    <td className="px-4 py-3.5 align-top">
                      <p className="font-semibold text-[#142B26]">
                        {user.name}{' '}
                        {user.id === currentAdminId ? (
                          <span className="text-xs font-medium text-[#075E46]">(You)</span>
                        ) : null}
                      </p>
                      <p className="text-xs text-[#3C5750]">{user.email}</p>
                      {user.phone ? (
                        <p className="qc-tabular mt-0.5 text-xs text-[#3C5750]">{user.phone}</p>
                      ) : null}
                    </td>
                    <td className="px-4 py-3.5 align-top text-sm font-medium text-[#142B26]">
                      {ROLE_LABELS[user.role]}
                    </td>
                    <td className="px-4 py-3.5 align-top">{renderStatusBadge(user.status)}</td>
                    <td className="px-4 py-3.5 align-top text-xs text-[#3C5750]">
                      <p className="font-medium text-[#142B26]">
                        {user.isOnline ? 'Online (recent heartbeat)' : 'Offline'}
                      </p>
                      {user.hasActiveTripLock ? (
                        <span className="mt-1 inline-flex items-center gap-1 rounded-md border border-[#F6D3A8] bg-[#FEF6EE] px-2 py-0.5 text-[11px] font-semibold text-[#8A4A00]">
                          <Lock aria-hidden="true" className="h-3 w-3" />
                          <span>Active trip lock</span>
                        </span>
                      ) : null}
                    </td>
                    <td className="qc-tabular px-4 py-3.5 align-top text-xs text-[#3C5750]">
                      {formatUtcDateTime(user.createdAt)}
                    </td>
                    <td className="px-4 py-3.5 text-right align-top">
                      <button
                        type="button"
                        onClick={(event) => handleOpenDetail(user.id, event.currentTarget)}
                        className="inline-flex min-h-[36px] items-center rounded-lg border border-[#D8E4DE] bg-white px-3 text-xs font-semibold text-[#142B26] hover:border-[#075E46]"
                      >
                        Manage
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <ul className="divide-y divide-[#D8E4DE] md:hidden">
            {items.map((user) => (
              <li key={user.id} className="space-y-3 p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate font-semibold text-[#142B26]">
                      {user.name}{' '}
                      {user.id === currentAdminId ? (
                        <span className="text-xs font-medium text-[#075E46]">(You)</span>
                      ) : null}
                    </p>
                    <p className="truncate text-xs text-[#3C5750]">{user.email}</p>
                    {user.phone ? (
                      <p className="qc-tabular mt-0.5 text-xs text-[#3C5750]">{user.phone}</p>
                    ) : null}
                  </div>
                  {renderStatusBadge(user.status)}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#3C5750]">
                  <span>
                    {ROLE_LABELS[user.role]} · {user.isOnline ? 'Online' : 'Offline'}
                    {user.hasActiveTripLock ? ' · Active trip lock' : ''}
                  </span>
                  <button
                    type="button"
                    onClick={(event) => handleOpenDetail(user.id, event.currentTarget)}
                    className="inline-flex min-h-[40px] items-center rounded-lg border border-[#D8E4DE] bg-white px-3.5 text-xs font-semibold text-[#142B26] hover:border-[#075E46]"
                  >
                    Manage
                  </button>
                </div>
              </li>
            ))}
          </ul>

          {meta.nextCursor ? (
            <div className="border-t border-[#D8E4DE] bg-[#F7FAF8] p-4 text-center">
              <button
                type="button"
                onClick={() =>
                  void fetchUsers(appliedFilter, { cursor: meta.nextCursor, append: true })
                }
                disabled={loadingMore}
                className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-[#D8E4DE] bg-white px-5 text-sm font-semibold text-[#142B26] hover:border-[#075E46] disabled:opacity-60"
              >
                {loadingMore ? 'Loading more...' : 'Load more users'}
              </button>
            </div>
          ) : null}
        </section>
      )}

      {selectedUserId ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="User governance detail"
          className="fixed inset-0 z-40 flex justify-end"
        >
          <div className="fixed inset-0 bg-[#142B26]/50 backdrop-blur-xs" onClick={closeDrawer} />
          <aside className="relative z-10 flex h-full w-full max-w-lg flex-col overflow-y-auto border-l border-[#D8E4DE] bg-white p-6 shadow-xl">
            <div className="flex items-start justify-between gap-3 border-b border-[#D8E4DE] pb-4">
              <div>
                <p className="text-xs font-medium text-[#3C5750]">Account governance</p>
                <h2 className="text-lg font-semibold text-[#142B26]">
                  {drawerDetail?.user.name ?? 'Loading user...'}
                </h2>
              </div>
              <button
                ref={drawerCloseRef}
                type="button"
                onClick={closeDrawer}
                aria-label="Close user detail panel"
                className="inline-flex h-11 w-11 items-center justify-center rounded-lg border border-[#D8E4DE] text-[#3C5750] hover:bg-[#F7FAF8] hover:text-[#142B26]"
              >
                <X aria-hidden="true" className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-5 flex-1 space-y-5">
              {loadingDetail && !drawerDetail ? (
                <div className="space-y-3" aria-busy="true">
                  <div className="h-14 animate-pulse rounded-lg bg-[#F7FAF8]" />
                  <div className="h-28 animate-pulse rounded-lg bg-[#F7FAF8]" />
                </div>
              ) : null}

              {detailError ? (
                <FormErrorSummary
                  message={detailError.message}
                  correlationId={detailError.correlationId}
                />
              ) : null}

              {detailNotice ? (
                <div
                  role="status"
                  className="flex items-start gap-2 rounded-xl border border-[#B7E4C7] bg-[#ECFDF3] p-3.5 text-sm text-[#0E4E31]"
                >
                  <CheckCircle2
                    aria-hidden="true"
                    className="mt-0.5 h-4 w-4 shrink-0 text-[#16794B]"
                  />
                  <span>{detailNotice}</span>
                </div>
              ) : null}

              {drawerDetail ? (
                <>
                  <div className="rounded-xl border border-[#D8E4DE] bg-[#F7FAF8] p-4 space-y-2.5 text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-[#142B26]">
                        {ROLE_LABELS[drawerDetail.user.role]}
                      </span>
                      {renderStatusBadge(drawerDetail.user.status)}
                    </div>

                    <dl className="grid grid-cols-2 gap-x-4 gap-y-2 pt-1 text-xs">
                      <div>
                        <dt className="text-[#3C5750]">Email</dt>
                        <dd className="break-all font-medium text-[#142B26]">
                          {drawerDetail.user.email}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[#3C5750]">Email verified</dt>
                        <dd className="qc-tabular font-medium text-[#142B26]">
                          {drawerDetail.user.emailVerifiedAt
                            ? formatUtcDateTime(drawerDetail.user.emailVerifiedAt)
                            : 'Not verified'}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[#3C5750]">Phone</dt>
                        <dd className="qc-tabular font-medium text-[#142B26]">
                          {drawerDetail.user.phone ?? 'Not set'}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[#3C5750]">Phone verified</dt>
                        <dd className="qc-tabular font-medium text-[#142B26]">
                          {drawerDetail.user.phoneVerifiedAt
                            ? formatUtcDateTime(drawerDetail.user.phoneVerifiedAt)
                            : 'Not verified'}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[#3C5750]">Presence</dt>
                        <dd className="font-medium text-[#142B26]">
                          {drawerDetail.user.isOnline ? 'Online (recent heartbeat)' : 'Offline'}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[#3C5750]">Version</dt>
                        <dd className="qc-tabular font-medium text-[#142B26]">
                          v{drawerDetail.user.version}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[#3C5750]">Last login</dt>
                        <dd className="qc-tabular font-medium text-[#142B26]">
                          {drawerDetail.user.lastLoginAt
                            ? formatUtcDateTime(drawerDetail.user.lastLoginAt)
                            : 'Never'}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[#3C5750]">Activated</dt>
                        <dd className="qc-tabular font-medium text-[#142B26]">
                          {drawerDetail.user.activatedAt
                            ? formatUtcDateTime(drawerDetail.user.activatedAt)
                            : 'Pending'}
                        </dd>
                      </div>
                    </dl>

                    {drawerDetail.user.suspendedAt ? (
                      <div className="rounded-lg border border-[#F3C5C1] bg-[#FEF3F2] p-3 text-xs text-[#912018]">
                        <p className="font-semibold">
                          Suspended {formatUtcDateTime(drawerDetail.user.suspendedAt)}
                        </p>
                        {drawerDetail.user.suspensionReason ? (
                          <p className="mt-0.5">Reason: {drawerDetail.user.suspensionReason}</p>
                        ) : null}
                      </div>
                    ) : null}

                    {drawerDetail.user.hasActiveTripLock ? (
                      <div className="flex items-start gap-2 rounded-lg border border-[#F6D3A8] bg-[#FEF6EE] p-3 text-xs text-[#7C4100]">
                        <AlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
                        <span>
                          Courier holds an active trip or unresolved physical custody lock.
                          Suspension is blocked until dispatch custody resolves.
                        </span>
                      </div>
                    ) : null}
                  </div>

                  <div className="space-y-3">
                    <h3 className="text-sm font-semibold text-[#142B26]">Administrative actions</h3>
                    <div className="flex flex-wrap gap-3">
                      {(drawerDetail.user.role === 'admin' ||
                        drawerDetail.user.role === 'delivery') &&
                      drawerDetail.user.status === 'PendingActivation' ? (
                        <button
                          type="button"
                          onClick={() => void handleResendInvite(drawerDetail.user)}
                          disabled={resendingInvite}
                          className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46] disabled:opacity-60"
                        >
                          <Send aria-hidden="true" className="h-4 w-4" />
                          <span>{resendingInvite ? 'Sending...' : 'Resend invite'}</span>
                        </button>
                      ) : null}

                      {drawerDetail.user.status !== 'Suspended' ? (
                        <button
                          type="button"
                          onClick={() => {
                            setConfirmError(null);
                            setConfirmTarget({ mode: 'Suspend', user: drawerDetail.user });
                          }}
                          className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[#B42318] px-4 text-sm font-semibold text-white hover:bg-[#912018]"
                        >
                          <UserX aria-hidden="true" className="h-4 w-4" />
                          <span>Suspend account</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setConfirmError(null);
                            setConfirmTarget({ mode: 'Reactivate', user: drawerDetail.user });
                          }}
                          className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936]"
                        >
                          <Mail aria-hidden="true" className="h-4 w-4" />
                          <span>Reactivate account</span>
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="grid gap-3 border-t border-[#D8E4DE] pt-4 text-xs text-[#3C5750]">
                    <div className="rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] p-3">
                      <p className="font-semibold text-[#142B26]">
                        Recent orders ({drawerDetail.recentOrders.length})
                      </p>
                      <p className="mt-0.5">
                        {drawerDetail.recentOrders.length === 0
                          ? 'No recent orders yet. Customer order summaries attach in Stages 07–08.'
                          : 'Order history attached.'}
                      </p>
                    </div>
                    <div className="rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] p-3">
                      <p className="font-semibold text-[#142B26]">
                        Recent delivery assignments ({drawerDetail.recentAssignments.length})
                      </p>
                      <p className="mt-0.5">
                        {drawerDetail.recentAssignments.length === 0
                          ? 'No recent delivery assignments yet. Assignment telemetry activates in Stages 11–12.'
                          : 'Assignment history attached.'}
                      </p>
                    </div>
                  </div>
                </>
              ) : null}
            </div>
          </aside>
        </div>
      ) : null}

      <ConfirmActionDialog
        open={Boolean(confirmTarget)}
        title={
          confirmTarget?.mode === 'Suspend' ? 'Suspend user account' : 'Reactivate user account'
        }
        entityLabel={
          confirmTarget ? `${confirmTarget.user.name} (${confirmTarget.user.email})` : ''
        }
        consequence={
          confirmTarget?.mode === 'Suspend'
            ? 'Suspending immediately revokes all active sessions and prevents sign-in. The last active store administrator and couriers with unresolved trip custody cannot be suspended.'
            : 'Reactivating restores account access only if all required email and phone verifications are already completed.'
        }
        confirmLabel={
          confirmTarget?.mode === 'Suspend' ? 'Confirm suspension' : 'Confirm reactivation'
        }
        destructive={confirmTarget?.mode === 'Suspend'}
        requireReason
        reasonPlaceholder="Explain why status is changing (recorded in AuditLog)"
        pending={confirmPending}
        errorMessage={confirmError}
        onCancel={() => {
          if (!confirmPending) {
            setConfirmTarget(null);
            setConfirmError(null);
          }
        }}
        onConfirm={handleConfirmStatusChange}
      />
    </div>
  );
}
