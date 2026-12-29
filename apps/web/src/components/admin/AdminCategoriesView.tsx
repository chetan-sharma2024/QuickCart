'use client';

import {
  AlertTriangle,
  ArrowUpDown,
  CheckCircle2,
  FolderPlus,
  Pencil,
  RefreshCw,
  RotateCcw,
  Search,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import type { AdminCategoryDto, PaginationMeta } from '@quickcart/contracts';
import { ConfirmActionDialog } from '@/components/identity/ConfirmActionDialog';
import { FormErrorSummary } from '@/components/identity/FormErrorSummary';
import { ApiRequestError, apiFetch, clearClientSensitiveState } from '@/lib/client/api';

interface AdminCategoriesViewProps {
  initialItems: AdminCategoryDto[];
  initialMeta: PaginationMeta;
  initialQuery: {
    q?: string;
    isActive?: boolean;
  };
}

export function AdminCategoriesView({
  initialItems,
  initialMeta,
  initialQuery,
}: AdminCategoriesViewProps) {
  const router = useRouter();
  const [items, setItems] = useState<AdminCategoryDto[]>(initialItems);
  const [meta, setMeta] = useState<PaginationMeta>(initialMeta);
  const [searchText, setSearchText] = useState(initialQuery.q ?? '');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>(
    initialQuery.isActive === true
      ? 'active'
      : initialQuery.isActive === false
        ? 'inactive'
        : 'all',
  );

  const [loadingList, setLoadingList] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);

  // Create form state
  const [newName, setNewName] = useState('');
  const [newSlug, setNewSlug] = useState('');
  const [newDescription, setNewDescription] = useState('');
  const [newSortOrder, setNewSortOrder] = useState('0');
  const [creating, setCreating] = useState(false);

  // Edit panel state
  const [editingCategory, setEditingCategory] = useState<AdminCategoryDto | null>(null);
  const [editName, setEditName] = useState('');
  const [editSlug, setEditSlug] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editSortOrder, setEditSortOrder] = useState('0');
  const [savingEdit, setSavingEdit] = useState(false);

  // Deactivate/reactivate dialog state
  const [confirmToggle, setConfirmToggle] = useState<{
    category: AdminCategoryDto;
    targetIsActive: boolean;
  } | null>(null);
  const [toggling, setToggling] = useState(false);

  const [feedbackMessage, setFeedbackMessage] = useState<string | null>(null);
  const [errorState, setErrorState] = useState<{
    message: string;
    code?: string;
    blockedCategoryId?: string;
    correlationId?: string;
  } | null>(null);

  const buildQueryParams = (overrides: { cursor?: string } = {}): URLSearchParams => {
    const params = new URLSearchParams();
    params.set('limit', '20');
    const trimmed = searchText.trim();
    if (trimmed) {
      params.set('q', trimmed);
    }
    if (statusFilter === 'active') {
      params.set('isActive', 'true');
    } else if (statusFilter === 'inactive') {
      params.set('isActive', 'false');
    }
    if (overrides.cursor) {
      params.set('cursor', overrides.cursor);
    }
    return params;
  };

  const handleApiError = (error: unknown, contextCategoryId?: string): void => {
    if (error instanceof ApiRequestError) {
      if (error.status === 401) {
        clearClientSensitiveState();
        router.push('/login?reason=session_expired');
        return;
      }
      setErrorState({
        message: error.message,
        code: error.code,
        ...(error.code === 'CATEGORY_IN_USE' && contextCategoryId
          ? { blockedCategoryId: contextCategoryId }
          : {}),
        ...(error.correlationId ? { correlationId: error.correlationId } : {}),
      });
      return;
    }
    setErrorState({ message: 'Unable to update categories right now.' });
  };

  const reloadList = async (): Promise<void> => {
    setLoadingList(true);
    setErrorState(null);
    try {
      const res = await apiFetch<AdminCategoryDto[]>(
        `/api/admin/categories?${buildQueryParams().toString()}`,
      );
      setItems(res.data);
      setMeta(res.meta ?? { nextCursor: null, limit: 20 });
    } catch (error: unknown) {
      handleApiError(error);
    } finally {
      setLoadingList(false);
    }
  };

  const handleFilterSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    const navParams = new URLSearchParams();
    if (searchText.trim()) {
      navParams.set('q', searchText.trim());
    }
    if (statusFilter === 'active') {
      navParams.set('isActive', 'true');
    } else if (statusFilter === 'inactive') {
      navParams.set('isActive', 'false');
    }
    const qs = navParams.toString();
    router.replace(qs ? `/admin/categories?${qs}` : '/admin/categories');
    await reloadList();
  };

  const handleLoadMore = async (): Promise<void> => {
    if (!meta.nextCursor || loadingMore) {
      return;
    }
    setLoadingMore(true);
    setErrorState(null);
    try {
      const res = await apiFetch<AdminCategoryDto[]>(
        `/api/admin/categories?${buildQueryParams({ cursor: meta.nextCursor }).toString()}`,
      );
      setItems((prev) => [...prev, ...res.data]);
      setMeta(res.meta ?? { nextCursor: null, limit: 20 });
    } catch (error: unknown) {
      handleApiError(error);
    } finally {
      setLoadingMore(false);
    }
  };

  const handleCreateCategory = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (creating) {
      return;
    }

    const parsedSort = Number.parseInt(newSortOrder.trim(), 10);
    if (!Number.isSafeInteger(parsedSort) || parsedSort < 0) {
      setErrorState({ message: 'Sort order must be a non-negative whole integer.' });
      return;
    }

    setCreating(true);
    setErrorState(null);
    setFeedbackMessage(null);

    try {
      const res = await apiFetch<AdminCategoryDto>('/api/admin/categories', {
        method: 'POST',
        body: {
          name: newName.trim(),
          ...(newSlug.trim() ? { slug: newSlug.trim() } : {}),
          ...(newDescription.trim() ? { description: newDescription.trim() } : {}),
          sortOrder: parsedSort,
        },
      });

      setNewName('');
      setNewSlug('');
      setNewDescription('');
      setNewSortOrder('0');
      setFeedbackMessage(`Category "${res.data.name}" created (slug: ${res.data.slug}).`);
      await reloadList();
      router.refresh();
    } catch (error: unknown) {
      handleApiError(error);
    } finally {
      setCreating(false);
    }
  };

  const startEditing = (cat: AdminCategoryDto): void => {
    setEditingCategory(cat);
    setEditName(cat.name);
    setEditSlug(cat.slug);
    setEditDescription(cat.description ?? '');
    setEditSortOrder(String(cat.sortOrder));
    setErrorState(null);
    setFeedbackMessage(null);
  };

  const handleSaveEdit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (!editingCategory || savingEdit) {
      return;
    }

    const parsedSort = Number.parseInt(editSortOrder.trim(), 10);
    if (!Number.isSafeInteger(parsedSort) || parsedSort < 0) {
      setErrorState({ message: 'Sort order must be a non-negative whole integer.' });
      return;
    }

    setSavingEdit(true);
    setErrorState(null);
    setFeedbackMessage(null);

    try {
      const res = await apiFetch<AdminCategoryDto>(`/api/admin/categories/${editingCategory.id}`, {
        method: 'PATCH',
        body: {
          name: editName.trim(),
          slug: editSlug.trim(),
          description: editDescription.trim() ? editDescription.trim() : null,
          sortOrder: parsedSort,
          expectedVersion: editingCategory.version,
        },
      });

      setEditingCategory(null);
      setFeedbackMessage(`Category "${res.data.name}" updated to version ${res.data.version}.`);
      await reloadList();
      router.refresh();
    } catch (error: unknown) {
      handleApiError(error, editingCategory.id);
    } finally {
      setSavingEdit(false);
    }
  };

  const handleBumpSortOrder = async (cat: AdminCategoryDto, delta: number): Promise<void> => {
    const nextSort = Math.max(0, cat.sortOrder + delta);
    setErrorState(null);
    setFeedbackMessage(null);
    try {
      const res = await apiFetch<AdminCategoryDto>(`/api/admin/categories/${cat.id}`, {
        method: 'PATCH',
        body: {
          sortOrder: nextSort,
          expectedVersion: cat.version,
        },
      });
      setItems((prev) =>
        prev
          .map((item) => (item.id === res.data.id ? res.data : item))
          .sort((a, b) => a.sortOrder - b.sortOrder),
      );
      setFeedbackMessage(`Updated "${res.data.name}" sort order to ${res.data.sortOrder}.`);
      router.refresh();
    } catch (error: unknown) {
      handleApiError(error, cat.id);
    }
  };

  const handleConfirmToggle = async (): Promise<void> => {
    if (!confirmToggle || toggling) {
      return;
    }
    setToggling(true);
    setErrorState(null);
    setFeedbackMessage(null);

    try {
      const res = await apiFetch<AdminCategoryDto>(
        `/api/admin/categories/${confirmToggle.category.id}`,
        {
          method: 'PATCH',
          body: {
            isActive: confirmToggle.targetIsActive,
            expectedVersion: confirmToggle.category.version,
          },
        },
      );

      setConfirmToggle(null);
      setFeedbackMessage(
        res.data.isActive
          ? `Category "${res.data.name}" reactivated.`
          : `Category "${res.data.name}" archived and hidden from storefront browsing.`,
      );
      await reloadList();
      router.refresh();
    } catch (error: unknown) {
      const catId = confirmToggle.category.id;
      setConfirmToggle(null);
      handleApiError(error, catId);
    } finally {
      setToggling(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-xs font-medium text-[#3C5750]">Category administration (M04)</p>
          <h1 className="text-2xl font-semibold text-[#142B26]">Catalog categories</h1>
          <p className="mt-1 text-sm text-[#3C5750]">
            Organize aisle taxonomy, display ordering, and safe category deactivation.
          </p>
        </div>

        <Link
          href="/admin/products"
          className="inline-flex min-h-[44px] items-center rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46]"
        >
          Manage products
        </Link>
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
        <div className="space-y-3">
          <FormErrorSummary message={errorState.message} correlationId={errorState.correlationId} />
          {errorState.blockedCategoryId ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#F6D3A8] bg-[#FEF6EE] px-4 py-3 text-xs text-[#7C4100]">
              <div className="flex items-center gap-2">
                <AlertTriangle aria-hidden="true" className="h-4 w-4 shrink-0 text-[#8A4A00]" />
                <span>
                  Deactivation was blocked because active products still belong to this category.
                  Archive or reassign those products first.
                </span>
              </div>
              <Link
                href={`/admin/products?categoryId=${encodeURIComponent(errorState.blockedCategoryId)}`}
                className="inline-flex min-h-[36px] items-center rounded-lg border border-[#D8B48A] bg-white px-3 font-semibold text-[#7C4100] hover:bg-[#FFF9F2]"
              >
                View affected products
              </Link>
            </div>
          ) : null}
          {errorState.code === 'VERSION_CONFLICT' ? (
            <button
              type="button"
              onClick={() => void reloadList()}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#D8E4DE] bg-white px-3 text-xs font-semibold text-[#142B26] hover:border-[#075E46]"
            >
              <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" />
              <span>Reload latest categories</span>
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,360px)_minmax(0,1fr)]">
        {/* Left column: Create or Edit Category form */}
        <section
          aria-labelledby="category-form-heading"
          className="h-fit rounded-xl border border-[#D8E4DE] bg-white p-5"
        >
          {editingCategory ? (
            <>
              <div className="flex items-center justify-between gap-2">
                <h2 id="category-form-heading" className="text-lg font-semibold text-[#142B26]">
                  Edit category
                </h2>
                <span className="qc-tabular text-xs font-medium text-[#3C5750]">
                  v{editingCategory.version}
                </span>
              </div>
              <p className="mt-1 text-xs text-[#3C5750]">
                Editing <span className="font-semibold">{editingCategory.name}</span>. Version lock
                prevents overwriting concurrent edits.
              </p>

              <form
                onSubmit={(event) => void handleSaveEdit(event)}
                noValidate
                className="mt-4 space-y-3.5"
              >
                <div className="space-y-1">
                  <label
                    htmlFor="edit-cat-name"
                    className="block text-sm font-medium text-[#142B26]"
                  >
                    Category name
                  </label>
                  <input
                    id="edit-cat-name"
                    type="text"
                    required
                    value={editName}
                    onChange={(event) => setEditName(event.target.value)}
                    disabled={savingEdit}
                    className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26] focus:border-[#075E46]"
                  />
                </div>

                <div className="space-y-1">
                  <label
                    htmlFor="edit-cat-slug"
                    className="block text-sm font-medium text-[#142B26]"
                  >
                    URL slug
                  </label>
                  <input
                    id="edit-cat-slug"
                    type="text"
                    required
                    value={editSlug}
                    onChange={(event) => setEditSlug(event.target.value)}
                    disabled={savingEdit}
                    className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 font-mono text-sm text-[#142B26] focus:border-[#075E46]"
                  />
                </div>

                <div className="space-y-1">
                  <label
                    htmlFor="edit-cat-sort"
                    className="block text-sm font-medium text-[#142B26]"
                  >
                    Sort order
                  </label>
                  <input
                    id="edit-cat-sort"
                    type="number"
                    min={0}
                    step={1}
                    value={editSortOrder}
                    onChange={(event) => setEditSortOrder(event.target.value)}
                    disabled={savingEdit}
                    className="qc-tabular min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26] focus:border-[#075E46]"
                  />
                </div>

                <div className="space-y-1">
                  <label
                    htmlFor="edit-cat-desc"
                    className="block text-sm font-medium text-[#142B26]"
                  >
                    Description (optional)
                  </label>
                  <textarea
                    id="edit-cat-desc"
                    rows={3}
                    value={editDescription}
                    onChange={(event) => setEditDescription(event.target.value)}
                    disabled={savingEdit}
                    className="w-full rounded-lg border border-[#D8E4DE] bg-white px-3 py-2 text-sm text-[#142B26] focus:border-[#075E46]"
                  />
                </div>

                <div className="flex flex-wrap gap-2 pt-1">
                  <button
                    type="submit"
                    disabled={savingEdit}
                    className="inline-flex min-h-[44px] items-center rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936] disabled:opacity-60"
                  >
                    {savingEdit ? 'Saving...' : 'Save changes'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingCategory(null)}
                    disabled={savingEdit}
                    className="inline-flex min-h-[44px] items-center rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26]"
                  >
                    Cancel
                  </button>
                </div>
              </form>
            </>
          ) : (
            <>
              <div className="flex items-center gap-2">
                <FolderPlus aria-hidden="true" className="h-5 w-5 text-[#075E46]" />
                <h2 id="category-form-heading" className="text-lg font-semibold text-[#142B26]">
                  Create category
                </h2>
              </div>
              <p className="mt-1 text-xs text-[#3C5750]">
                Slugs auto-normalize if left blank. Duplicate names and slugs are rejected safely.
              </p>

              <form
                onSubmit={(event) => void handleCreateCategory(event)}
                noValidate
                className="mt-4 space-y-3.5"
              >
                <div className="space-y-1">
                  <label
                    htmlFor="new-cat-name"
                    className="block text-sm font-medium text-[#142B26]"
                  >
                    Category name <span className="text-xs text-[#B42318]">(Required)</span>
                  </label>
                  <input
                    id="new-cat-name"
                    type="text"
                    required
                    value={newName}
                    onChange={(event) => setNewName(event.target.value)}
                    placeholder="Fresh Produce"
                    disabled={creating}
                    className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26] placeholder:text-[#667D77] focus:border-[#075E46]"
                  />
                </div>

                <div className="space-y-1">
                  <label
                    htmlFor="new-cat-slug"
                    className="block text-sm font-medium text-[#142B26]"
                  >
                    URL slug (optional)
                  </label>
                  <input
                    id="new-cat-slug"
                    type="text"
                    value={newSlug}
                    onChange={(event) => setNewSlug(event.target.value)}
                    placeholder="fresh-produce"
                    disabled={creating}
                    className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 font-mono text-sm text-[#142B26] placeholder:text-[#667D77] focus:border-[#075E46]"
                  />
                </div>

                <div className="space-y-1">
                  <label
                    htmlFor="new-cat-sort"
                    className="block text-sm font-medium text-[#142B26]"
                  >
                    Sort order
                  </label>
                  <input
                    id="new-cat-sort"
                    type="number"
                    min={0}
                    step={1}
                    value={newSortOrder}
                    onChange={(event) => setNewSortOrder(event.target.value)}
                    disabled={creating}
                    className="qc-tabular min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26] focus:border-[#075E46]"
                  />
                </div>

                <div className="space-y-1">
                  <label
                    htmlFor="new-cat-desc"
                    className="block text-sm font-medium text-[#142B26]"
                  >
                    Description (optional)
                  </label>
                  <textarea
                    id="new-cat-desc"
                    rows={3}
                    value={newDescription}
                    onChange={(event) => setNewDescription(event.target.value)}
                    placeholder="Daily fruits, vegetables, and herbs."
                    disabled={creating}
                    className="w-full rounded-lg border border-[#D8E4DE] bg-white px-3 py-2 text-sm text-[#142B26] placeholder:text-[#667D77] focus:border-[#075E46]"
                  />
                </div>

                <button
                  type="submit"
                  disabled={creating}
                  className="inline-flex min-h-[44px] w-full items-center justify-center rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936] disabled:opacity-60"
                >
                  {creating ? 'Creating category...' : 'Create category'}
                </button>
              </form>
            </>
          )}
        </section>

        {/* Right column: Filters + Category Table */}
        <section className="space-y-4">
          <form
            onSubmit={(event) => void handleFilterSubmit(event)}
            className="flex flex-wrap items-end gap-3 rounded-xl border border-[#D8E4DE] bg-white p-4"
          >
            <div className="min-w-[180px] flex-1 space-y-1">
              <label htmlFor="cat-search" className="block text-xs font-medium text-[#3C5750]">
                Search name or slug
              </label>
              <div className="relative">
                <Search
                  aria-hidden="true"
                  className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#3C5750]"
                />
                <input
                  id="cat-search"
                  type="search"
                  value={searchText}
                  onChange={(event) => setSearchText(event.target.value)}
                  placeholder="Dairy, produce..."
                  className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] pl-9 pr-3 text-sm text-[#142B26] focus:border-[#075E46] focus:bg-white"
                />
              </div>
            </div>

            <div className="w-40 space-y-1">
              <label htmlFor="cat-status" className="block text-xs font-medium text-[#3C5750]">
                Visibility
              </label>
              <select
                id="cat-status"
                value={statusFilter}
                onChange={(event) =>
                  setStatusFilter(event.target.value as 'all' | 'active' | 'inactive')
                }
                className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26] focus:border-[#075E46]"
              >
                <option value="all">All categories</option>
                <option value="active">Active only</option>
                <option value="inactive">Archived only</option>
              </select>
            </div>

            <button
              type="submit"
              disabled={loadingList}
              className="inline-flex min-h-[44px] items-center rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936] disabled:opacity-60"
            >
              {loadingList ? 'Filtering...' : 'Apply'}
            </button>
          </form>

          {items.length === 0 ? (
            <div className="rounded-xl border border-[#D8E4DE] bg-white p-8 text-center">
              <h2 className="text-base font-semibold text-[#142B26]">No categories found</h2>
              <p className="mt-1 text-sm text-[#3C5750]">
                Create your first grocery category on the left or clear search filters.
              </p>
            </div>
          ) : (
            <div className="overflow-hidden rounded-xl border border-[#D8E4DE] bg-white">
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-[#D8E4DE] text-left text-sm">
                  <thead className="bg-[#F7FAF8] text-xs font-semibold uppercase tracking-wide text-[#3C5750]">
                    <tr>
                      <th scope="col" className="px-4 py-3">
                        Category
                      </th>
                      <th scope="col" className="px-4 py-3">
                        Order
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
                    {items.map((cat) => (
                      <tr key={cat.id} className="hover:bg-[#F7FAF8]/70">
                        <td className="px-4 py-3.5 align-top">
                          <div className="space-y-0.5">
                            <p className="font-semibold text-[#142B26]">{cat.name}</p>
                            <p className="font-mono text-xs text-[#3C5750]">{cat.slug}</p>
                            {cat.description ? (
                              <p className="line-clamp-2 max-w-md text-xs text-[#3C5750]">
                                {cat.description}
                              </p>
                            ) : null}
                          </div>
                        </td>
                        <td className="qc-tabular px-4 py-3.5 align-top">
                          <div className="inline-flex items-center gap-1.5">
                            <span className="font-semibold text-[#142B26]">{cat.sortOrder}</span>
                            <button
                              type="button"
                              onClick={() => void handleBumpSortOrder(cat, -1)}
                              disabled={cat.sortOrder <= 0}
                              title="Decrease sort order"
                              className="inline-flex h-7 w-7 items-center justify-center rounded border border-[#D8E4DE] bg-white text-xs font-semibold text-[#3C5750] hover:border-[#075E46] disabled:opacity-40"
                            >
                              -
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleBumpSortOrder(cat, 1)}
                              title="Increase sort order"
                              className="inline-flex h-7 w-7 items-center justify-center rounded border border-[#D8E4DE] bg-white text-xs font-semibold text-[#3C5750] hover:border-[#075E46]"
                            >
                              +
                            </button>
                          </div>
                        </td>
                        <td className="px-4 py-3.5 align-top">
                          {cat.isActive ? (
                            <span className="inline-flex rounded-md border border-[#B7E4C7] bg-[#ECFDF3] px-2 py-0.5 text-xs font-semibold text-[#16794B]">
                              Active
                            </span>
                          ) : (
                            <span className="inline-flex rounded-md border border-[#D8E4DE] bg-[#F7FAF8] px-2 py-0.5 text-xs font-semibold text-[#3C5750]">
                              Archived
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3.5 text-right align-top">
                          <div className="inline-flex flex-wrap justify-end gap-2">
                            <Link
                              href={`/admin/products?categoryId=${encodeURIComponent(cat.id)}`}
                              className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-[#D8E4DE] bg-white px-2.5 text-xs font-semibold text-[#142B26] hover:border-[#075E46]"
                            >
                              <ArrowUpDown aria-hidden="true" className="h-3.5 w-3.5" />
                              <span>Products</span>
                            </Link>
                            <button
                              type="button"
                              onClick={() => startEditing(cat)}
                              className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-[#D8E4DE] bg-white px-2.5 text-xs font-semibold text-[#142B26] hover:border-[#075E46]"
                            >
                              <Pencil aria-hidden="true" className="h-3.5 w-3.5" />
                              <span>Edit</span>
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setConfirmToggle({
                                  category: cat,
                                  targetIsActive: !cat.isActive,
                                })
                              }
                              className={`inline-flex min-h-[36px] items-center gap-1 rounded-lg border px-2.5 text-xs font-semibold ${
                                cat.isActive
                                  ? 'border-[#F3C5C1] bg-[#FEF3F2] text-[#B42318] hover:border-[#B42318]'
                                  : 'border-[#B7E4C7] bg-[#ECFDF3] text-[#16794B] hover:border-[#16794B]'
                              }`}
                            >
                              <RotateCcw aria-hidden="true" className="h-3.5 w-3.5" />
                              <span>{cat.isActive ? 'Deactivate' : 'Reactivate'}</span>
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
                    {loadingMore ? 'Loading more...' : 'Load more categories'}
                  </button>
                </div>
              ) : null}
            </div>
          )}
        </section>
      </div>

      <ConfirmActionDialog
        open={Boolean(confirmToggle)}
        title={confirmToggle?.targetIsActive ? 'Reactivate category?' : 'Deactivate category?'}
        entityLabel={confirmToggle?.category.name ?? ''}
        consequence={
          confirmToggle?.targetIsActive
            ? 'Reactivating makes this category eligible again for new products and storefront browsing.'
            : 'Deactivating hides this category from shoppers. Deactivation succeeds only when no active products remain assigned to this category; historical products and order snapshots remain preserved.'
        }
        confirmLabel={confirmToggle?.targetIsActive ? 'Reactivate category' : 'Deactivate category'}
        destructive={confirmToggle ? !confirmToggle.targetIsActive : false}
        pending={toggling}
        onCancel={() => setConfirmToggle(null)}
        onConfirm={() => void handleConfirmToggle()}
      />
    </div>
  );
}
