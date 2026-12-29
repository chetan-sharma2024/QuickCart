'use client';

import {
  CheckCircle2,
  Megaphone,
  Package,
  Pencil,
  Plus,
  Power,
  Search,
  Tag,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  DISCOUNT_STACKING_RULE_SUMMARY,
  type AdminProductDto,
  type CouponDto,
  type CouponScope,
  type GlobalCampaignDto,
  type OfferDiscountType,
  type UserAdmin,
} from '@quickcart/contracts';
import { ApiRequestError, apiFetch } from '@/lib/client/api';
import { formatMinorMoney, parseMajorInputToMinor } from '@/lib/client/store-format';

type OffersTab = 'coupons' | 'products' | 'campaigns';

interface AdminOffersViewProps {
  initialCoupons: CouponDto[];
  initialCampaigns: GlobalCampaignDto[];
  initialProducts: AdminProductDto[];
  currency: string;
}

function toDatetimeLocalValue(iso?: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function defaultStartLocal(): string {
  return toDatetimeLocalValue(new Date().toISOString());
}

function defaultEndLocal(daysAhead = 30): string {
  return toDatetimeLocalValue(new Date(Date.now() + daysAhead * 86_400_000).toISOString());
}

function minorToMajorString(minor?: number | null): string {
  if (minor === null || minor === undefined) return '';
  return (minor / 100).toFixed(minor % 100 === 0 ? 0 : 2);
}

export function AdminOffersView({
  initialCoupons,
  initialCampaigns,
  initialProducts,
  currency,
}: AdminOffersViewProps) {
  const [activeTab, setActiveTab] = useState<OffersTab>('coupons');
  const [coupons, setCoupons] = useState<CouponDto[]>(initialCoupons);
  const [campaigns, setCampaigns] = useState<GlobalCampaignDto[]>(initialCampaigns);
  const [products, setProducts] = useState<AdminProductDto[]>(initialProducts);
  const [toast, setToast] = useState<{ kind: 'success' | 'error'; message: string } | null>(null);

  // Coupon modal/form state
  const [couponFormOpen, setCouponFormOpen] = useState(false);
  const [editingCoupon, setEditingCoupon] = useState<CouponDto | null>(null);
  const [couponCode, setCouponCode] = useState('');
  const [couponDesc, setCouponDesc] = useState('');
  const [couponType, setCouponType] = useState<OfferDiscountType>('PERCENTAGE');
  const [couponValue, setCouponValue] = useState('10');
  const [couponMaxCap, setCouponMaxCap] = useState('');
  const [couponMinSubtotal, setCouponMinSubtotal] = useState('');
  const [couponStart, setCouponStart] = useState(defaultStartLocal);
  const [couponEnd, setCouponEnd] = useState(() => defaultEndLocal(30));
  const [couponTotalLimit, setCouponTotalLimit] = useState('');
  const [couponUserLimit, setCouponUserLimit] = useState('1');
  const [couponScope, setCouponScope] = useState<CouponScope>('ALL_USERS');
  const [couponAssignedIds, setCouponAssignedIds] = useState<string[]>([]);
  const [couponActive, setCouponActive] = useState(true);
  const [couponSubmitting, setCouponSubmitting] = useState(false);

  // Customer search state for SPECIFIC_USERS picker
  const [userSearchQuery, setUserSearchQuery] = useState('');
  const [availableUsers, setAvailableUsers] = useState<UserAdmin[]>([]);
  const [usersLoading, setUsersLoading] = useState(false);

  // Product offer state
  const [productQuery, setProductQuery] = useState('');
  const [selectedProductIds, setSelectedProductIds] = useState<string[]>([]);
  const [offerType, setOfferType] = useState<OfferDiscountType>('PERCENTAGE');
  const [offerValue, setOfferValue] = useState('15');
  const [offerSalePrice, setOfferSalePrice] = useState('');
  const [offerLabel, setOfferLabel] = useState('');
  const [offerStart, setOfferStart] = useState('');
  const [offerEnd, setOfferEnd] = useState('');
  const [offerSubmitting, setOfferSubmitting] = useState(false);

  // Global campaign form state
  const [campaignFormOpen, setCampaignFormOpen] = useState(false);
  const [editingCampaign, setEditingCampaign] = useState<GlobalCampaignDto | null>(null);
  const [campName, setCampName] = useState('');
  const [campDesc, setCampDesc] = useState('');
  const [campBanner, setCampBanner] = useState('');
  const [campType, setCampType] = useState<OfferDiscountType>('PERCENTAGE');
  const [campValue, setCampValue] = useState('10');
  const [campMaxCap, setCampMaxCap] = useState('');
  const [campStart, setCampStart] = useState(defaultStartLocal);
  const [campEnd, setCampEnd] = useState(() => defaultEndLocal(14));
  const [campActive, setCampActive] = useState(false);
  const [campSubmitting, setCampSubmitting] = useState(false);

  const [renderNowMs, setRenderNowMs] = useState<number>(() => Date.now());

  const showToast = useCallback((kind: 'success' | 'error', message: string) => {
    setToast({ kind, message });
  }, []);

  useEffect(() => {
    if (!couponFormOpen || couponScope !== 'SPECIFIC_USERS') {
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setUsersLoading(true);
      const qs = new URLSearchParams({ role: 'customer', limit: '30' });
      if (userSearchQuery.trim()) qs.set('q', userSearchQuery.trim());
      apiFetch<UserAdmin[]>(`/api/admin/users?${qs.toString()}`)
        .then((res) => {
          if (!cancelled) {
            setAvailableUsers(res.data);
          }
        })
        .catch(() => {
          // Keep existing list silently
        })
        .finally(() => {
          if (!cancelled) {
            setUsersLoading(false);
          }
        });
    }, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [couponFormOpen, couponScope, userSearchQuery]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setRenderNowMs(Date.now());
    }, 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const refreshCoupons = async (): Promise<void> => {
    const res = await apiFetch<CouponDto[]>('/api/admin/coupons');
    setCoupons(res.data);
  };

  const refreshCampaigns = async (): Promise<void> => {
    const res = await apiFetch<GlobalCampaignDto[]>('/api/admin/campaigns');
    setCampaigns(res.data);
  };

  const refreshProducts = async (): Promise<void> => {
    const res = await apiFetch<AdminProductDto[]>('/api/admin/products?limit=100');
    setProducts(res.data);
  };

  // --- Coupon Handlers ---
  const openCreateCoupon = () => {
    setEditingCoupon(null);
    setCouponCode('');
    setCouponDesc('');
    setCouponType('PERCENTAGE');
    setCouponValue('10');
    setCouponMaxCap('');
    setCouponMinSubtotal('');
    setCouponStart(defaultStartLocal());
    setCouponEnd(defaultEndLocal(30));
    setCouponTotalLimit('');
    setCouponUserLimit('1');
    setCouponScope('ALL_USERS');
    setCouponAssignedIds([]);
    setCouponActive(true);
    setCouponFormOpen(true);
  };

  const openEditCoupon = (c: CouponDto) => {
    setEditingCoupon(c);
    setCouponCode(c.code);
    setCouponDesc(c.description ?? '');
    setCouponType(c.discountType);
    setCouponValue(
      c.discountType === 'PERCENTAGE' ? String(c.discountValue) : minorToMajorString(c.discountValue),
    );
    setCouponMaxCap(minorToMajorString(c.maxDiscountAmountMinor));
    setCouponMinSubtotal(minorToMajorString(c.minCartSubtotalMinor));
    setCouponStart(toDatetimeLocalValue(c.startDate));
    setCouponEnd(toDatetimeLocalValue(c.endDate));
    setCouponTotalLimit(c.usageLimitTotal ? String(c.usageLimitTotal) : '');
    setCouponUserLimit(c.usageLimitPerUser ? String(c.usageLimitPerUser) : '');
    setCouponScope(c.scope);
    setCouponAssignedIds(c.assignedUserIds);
    setCouponActive(c.isActive);
    setCouponFormOpen(true);
  };

  const handleCouponSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setCouponSubmitting(true);
    setToast(null);

    try {
      const parsedVal =
        couponType === 'PERCENTAGE'
          ? Number.parseInt(couponValue.trim(), 10)
          : parseMajorInputToMinor(couponValue.trim());
      if (!parsedVal || parsedVal < 1) {
        showToast('error', 'Enter a valid positive discount value.');
        return;
      }

      const maxCapMinor = couponMaxCap.trim() ? parseMajorInputToMinor(couponMaxCap.trim()) : null;
      const minSubMinor = couponMinSubtotal.trim()
        ? parseMajorInputToMinor(couponMinSubtotal.trim())
        : null;
      const totalLimit = couponTotalLimit.trim() ? Number.parseInt(couponTotalLimit.trim(), 10) : null;
      const userLimit = couponUserLimit.trim() ? Number.parseInt(couponUserLimit.trim(), 10) : null;

      if (couponScope === 'SPECIFIC_USERS' && couponAssignedIds.length === 0) {
        showToast('error', 'Select at least one customer for a user-specific coupon.');
        return;
      }

      const body = {
        code: couponCode.trim().toUpperCase(),
        description: couponDesc.trim() || null,
        discountType: couponType,
        discountValue: parsedVal,
        maxDiscountAmountMinor: couponType === 'PERCENTAGE' ? maxCapMinor : null,
        minCartSubtotalMinor: minSubMinor,
        startDate: new Date(couponStart).toISOString(),
        endDate: new Date(couponEnd).toISOString(),
        usageLimitTotal: totalLimit,
        usageLimitPerUser: userLimit,
        scope: couponScope,
        assignedUserIds: couponScope === 'SPECIFIC_USERS' ? couponAssignedIds : [],
        isActive: couponActive,
      };

      if (editingCoupon) {
        await apiFetch(`/api/admin/coupons/${encodeURIComponent(editingCoupon.id)}`, {
          method: 'PATCH',
          body: { ...body, expectedVersion: editingCoupon.version },
        });
        showToast('success', `Coupon ${body.code} updated.`);
      } else {
        await apiFetch('/api/admin/coupons', {
          method: 'POST',
          body,
        });
        showToast('success', `Coupon ${body.code} created.`);
      }
      setCouponFormOpen(false);
      await refreshCoupons();
    } catch (error: unknown) {
      showToast(
        'error',
        error instanceof ApiRequestError ? error.message : 'Unable to save coupon.',
      );
    } finally {
      setCouponSubmitting(false);
    }
  };

  const handleToggleCoupon = async (coupon: CouponDto) => {
    try {
      await apiFetch(`/api/admin/coupons/${encodeURIComponent(coupon.id)}`, {
        method: 'PATCH',
        body: { isActive: !coupon.isActive, expectedVersion: coupon.version },
      });
      await refreshCoupons();
      showToast(
        'success',
        `Coupon ${coupon.code} ${!coupon.isActive ? 'activated' : 'deactivated'}.`,
      );
    } catch (error: unknown) {
      showToast(
        'error',
        error instanceof ApiRequestError ? error.message : 'Failed to toggle coupon.',
      );
    }
  };

  const handleDeleteCoupon = async (coupon: CouponDto) => {
    try {
      await apiFetch(`/api/admin/coupons/${encodeURIComponent(coupon.id)}`, {
        method: 'DELETE',
      });
      await refreshCoupons();
      showToast('success', `Coupon ${coupon.code} deleted.`);
    } catch (error: unknown) {
      showToast(
        'error',
        error instanceof ApiRequestError ? error.message : 'Failed to delete coupon.',
      );
    }
  };

  // --- Product Offer Handlers ---
  const filteredProducts = useMemo(() => {
    const q = productQuery.trim().toLowerCase();
    if (!q) return products;
    return products.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.sku.toLowerCase().includes(q) ||
        p.categoryName.toLowerCase().includes(q),
    );
  }, [products, productQuery]);

  const toggleProductSelect = (id: string) => {
    setSelectedProductIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const handleApplyProductOffers = async (enable: boolean, targetIds?: string[]) => {
    const ids = targetIds ?? selectedProductIds;
    if (ids.length === 0) {
      showToast('error', 'Select at least one product first.');
      return;
    }
    setOfferSubmitting(true);
    setToast(null);
    try {
      let discountValue = 0;
      let salePriceMinor: number | null = null;
      if (enable) {
        if (offerType === 'PERCENTAGE') {
          discountValue = Number.parseInt(offerValue.trim(), 10) || 0;
          if (discountValue < 1 || discountValue > 99) {
            showToast('error', 'Percentage discount must be between 1 and 99.');
            return;
          }
        } else {
          if (offerSalePrice.trim()) {
            salePriceMinor = parseMajorInputToMinor(offerSalePrice.trim());
          }
          if (offerValue.trim()) {
            discountValue = parseMajorInputToMinor(offerValue.trim()) ?? 0;
          }
          if (!salePriceMinor && discountValue < 1) {
            showToast('error', 'Enter a fixed discount amount or fixed sale price.');
            return;
          }
        }
      }

      await apiFetch('/api/admin/products/offers', {
        method: 'PATCH',
        body: {
          productIds: ids,
          offer: enable
            ? {
                isActive: true,
                discountType: offerType,
                discountValue,
                salePriceMinor,
                label: offerLabel.trim() || null,
                startDate: offerStart ? new Date(offerStart).toISOString() : null,
                endDate: offerEnd ? new Date(offerEnd).toISOString() : null,
              }
            : {
                isActive: false,
                discountType: 'PERCENTAGE',
                discountValue: 0,
              },
        },
      });
      await refreshProducts();
      if (!targetIds) setSelectedProductIds([]);
      showToast(
        'success',
        enable
          ? `Offer enabled on ${ids.length} product${ids.length === 1 ? '' : 's'}.`
          : `Offer disabled on ${ids.length} product${ids.length === 1 ? '' : 's'}.`,
      );
    } catch (error: unknown) {
      showToast(
        'error',
        error instanceof ApiRequestError ? error.message : 'Unable to update product offers.',
      );
    } finally {
      setOfferSubmitting(false);
    }
  };

  // --- Global Campaign Handlers ---
  const openCreateCampaign = () => {
    setEditingCampaign(null);
    setCampName('');
    setCampDesc('');
    setCampBanner('');
    setCampType('PERCENTAGE');
    setCampValue('10');
    setCampMaxCap('');
    setCampStart(defaultStartLocal());
    setCampEnd(defaultEndLocal(14));
    setCampActive(false);
    setCampaignFormOpen(true);
  };

  const openEditCampaign = (c: GlobalCampaignDto) => {
    setEditingCampaign(c);
    setCampName(c.name);
    setCampDesc(c.description ?? '');
    setCampBanner(c.bannerText ?? '');
    setCampType(c.discountType);
    setCampValue(
      c.discountType === 'PERCENTAGE' ? String(c.discountValue) : minorToMajorString(c.discountValue),
    );
    setCampMaxCap(minorToMajorString(c.maxDiscountAmountMinor));
    setCampStart(toDatetimeLocalValue(c.startDate));
    setCampEnd(toDatetimeLocalValue(c.endDate));
    setCampActive(c.isActive);
    setCampaignFormOpen(true);
  };

  const handleCampaignSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setCampSubmitting(true);
    setToast(null);
    try {
      const parsedVal =
        campType === 'PERCENTAGE'
          ? Number.parseInt(campValue.trim(), 10)
          : parseMajorInputToMinor(campValue.trim());
      if (!parsedVal || parsedVal < 1) {
        showToast('error', 'Enter a valid positive discount value.');
        return;
      }
      const maxCapMinor = campMaxCap.trim() ? parseMajorInputToMinor(campMaxCap.trim()) : null;
      const body = {
        name: campName.trim(),
        description: campDesc.trim() || null,
        bannerText: campBanner.trim() || null,
        discountType: campType,
        discountValue: parsedVal,
        maxDiscountAmountMinor: campType === 'PERCENTAGE' ? maxCapMinor : null,
        startDate: new Date(campStart).toISOString(),
        endDate: new Date(campEnd).toISOString(),
        isActive: campActive,
      };
      if (editingCampaign) {
        await apiFetch(`/api/admin/campaigns/${encodeURIComponent(editingCampaign.id)}`, {
          method: 'PATCH',
          body: { ...body, expectedVersion: editingCampaign.version },
        });
        showToast('success', `Campaign "${body.name}" updated.`);
      } else {
        await apiFetch('/api/admin/campaigns', {
          method: 'POST',
          body,
        });
        showToast('success', `Campaign "${body.name}" created.`);
      }
      setCampaignFormOpen(false);
      await refreshCampaigns();
    } catch (error: unknown) {
      showToast(
        'error',
        error instanceof ApiRequestError ? error.message : 'Unable to save campaign.',
      );
    } finally {
      setCampSubmitting(false);
    }
  };

  const handleToggleCampaign = async (c: GlobalCampaignDto) => {
    try {
      await apiFetch(`/api/admin/campaigns/${encodeURIComponent(c.id)}`, {
        method: 'PATCH',
        body: { isActive: !c.isActive, expectedVersion: c.version },
      });
      await refreshCampaigns();
      showToast(
        'success',
        !c.isActive
          ? `"${c.name}" is now active (any other active campaign was paused).`
          : `"${c.name}" deactivated.`,
      );
    } catch (error: unknown) {
      showToast(
        'error',
        error instanceof ApiRequestError ? error.message : 'Failed to update campaign.',
      );
    }
  };

  const handleDeleteCampaign = async (c: GlobalCampaignDto) => {
    try {
      await apiFetch(`/api/admin/campaigns/${encodeURIComponent(c.id)}`, {
        method: 'DELETE',
      });
      await refreshCampaigns();
      showToast('success', `Campaign "${c.name}" deleted.`);
    } catch (error: unknown) {
      showToast(
        'error',
        error instanceof ApiRequestError ? error.message : 'Failed to delete campaign.',
      );
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-[#142B26]">Coupons &amp; Offers</h1>
          <p className="mt-1 text-sm text-[#3C5750]">
            Manage custom coupon codes, targeted product discounts, and store-wide campaigns.
          </p>
        </div>
      </div>

      <div className="rounded-xl border border-[#D8E4DE] bg-[#EBF5F0] px-4 py-3 text-xs text-[#142B26]">
        <strong className="font-semibold text-[#075E46]">Discount stacking rule:</strong>{' '}
        {DISCOUNT_STACKING_RULE_SUMMARY}
      </div>

      {toast ? (
        <div
          role={toast.kind === 'error' ? 'alert' : 'status'}
          className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-sm ${
            toast.kind === 'error'
              ? 'border-[#F3C5C1] bg-[#FEF3F2] text-[#7A1B14]'
              : 'border-[#B7E4C7] bg-[#ECFDF3] text-[#0E4E31]'
          }`}
        >
          <span>{toast.message}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="Dismiss notification"
            className="rounded p-1 hover:bg-black/5"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      ) : null}

      {/* Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-[#D8E4DE]">
        <button
          type="button"
          onClick={() => setActiveTab('coupons')}
          className={`inline-flex min-h-[44px] items-center gap-2 border-b-2 px-4 text-sm font-semibold transition-colors ${
            activeTab === 'coupons'
              ? 'border-[#075E46] text-[#075E46]'
              : 'border-transparent text-[#3C5750] hover:text-[#142B26]'
          }`}
        >
          <Tag className="h-4 w-4" />
          <span>Coupons ({coupons.length})</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('products')}
          className={`inline-flex min-h-[44px] items-center gap-2 border-b-2 px-4 text-sm font-semibold transition-colors ${
            activeTab === 'products'
              ? 'border-[#075E46] text-[#075E46]'
              : 'border-transparent text-[#3C5750] hover:text-[#142B26]'
          }`}
        >
          <Package className="h-4 w-4" />
          <span>Product Offers ({products.filter((p) => p.offer?.isActive).length})</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('campaigns')}
          className={`inline-flex min-h-[44px] items-center gap-2 border-b-2 px-4 text-sm font-semibold transition-colors ${
            activeTab === 'campaigns'
              ? 'border-[#075E46] text-[#075E46]'
              : 'border-transparent text-[#3C5750] hover:text-[#142B26]'
          }`}
        >
          <Megaphone className="h-4 w-4" />
          <span>Global Campaigns ({campaigns.length})</span>
        </button>
      </div>

      {/* TAB 1: COUPONS */}
      {activeTab === 'coupons' ? (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-lg font-semibold text-[#142B26]">Custom Coupon Codes</h2>
            <button
              type="button"
              onClick={openCreateCoupon}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936]"
            >
              <Plus className="h-4 w-4" />
              <span>Create Coupon</span>
            </button>
          </div>

          {couponFormOpen ? (
            <form
              onSubmit={(e) => void handleCouponSubmit(e)}
              className="space-y-4 rounded-xl border border-[#D8E4DE] bg-white p-5"
            >
              <div className="flex items-center justify-between border-b border-[#D8E4DE] pb-3">
                <h3 className="text-base font-semibold text-[#142B26]">
                  {editingCoupon ? `Edit coupon ${editingCoupon.code}` : 'New coupon code'}
                </h3>
                <button
                  type="button"
                  onClick={() => setCouponFormOpen(false)}
                  className="rounded-lg p-1.5 text-[#3C5750] hover:bg-[#F7FAF8]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                <label className="space-y-1 text-sm">
                  <span className="font-medium text-[#142B26]">Code *</span>
                  <input
                    required
                    type="text"
                    value={couponCode}
                    onChange={(e) => setCouponCode(e.target.value.toUpperCase())}
                    placeholder="WELCOME50"
                    className="h-11 w-full rounded-lg border border-[#D8E4DE] px-3 uppercase focus:border-[#075E46]"
                  />
                </label>

                <label className="space-y-1 text-sm">
                  <span className="font-medium text-[#142B26]">Discount Type *</span>
                  <select
                    value={couponType}
                    onChange={(e) => setCouponType(e.target.value as OfferDiscountType)}
                    className="h-11 w-full rounded-lg border border-[#D8E4DE] bg-white px-3 focus:border-[#075E46]"
                  >
                    <option value="PERCENTAGE">Percentage (%)</option>
                    <option value="FIXED">Fixed Amount ({currency})</option>
                  </select>
                </label>

                <label className="space-y-1 text-sm">
                  <span className="font-medium text-[#142B26]">
                    {couponType === 'PERCENTAGE' ? 'Percent Off (1-95) *' : `Discount (${currency}) *`}
                  </span>
                  <input
                    required
                    type="number"
                    min="1"
                    step={couponType === 'PERCENTAGE' ? '1' : '0.01'}
                    max={couponType === 'PERCENTAGE' ? '95' : undefined}
                    value={couponValue}
                    onChange={(e) => setCouponValue(e.target.value)}
                    className="h-11 w-full rounded-lg border border-[#D8E4DE] px-3 focus:border-[#075E46]"
                  />
                </label>

                {couponType === 'PERCENTAGE' ? (
                  <label className="space-y-1 text-sm">
                    <span className="font-medium text-[#142B26]">Max Cap ({currency})</span>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      placeholder="Optional"
                      value={couponMaxCap}
                      onChange={(e) => setCouponMaxCap(e.target.value)}
                      className="h-11 w-full rounded-lg border border-[#D8E4DE] px-3 focus:border-[#075E46]"
                    />
                  </label>
                ) : null}

                <label className="space-y-1 text-sm">
                  <span className="font-medium text-[#142B26]">Min Cart Subtotal ({currency})</span>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="Optional"
                    value={couponMinSubtotal}
                    onChange={(e) => setCouponMinSubtotal(e.target.value)}
                    className="h-11 w-full rounded-lg border border-[#D8E4DE] px-3 focus:border-[#075E46]"
                  />
                </label>

                <label className="space-y-1 text-sm">
                  <span className="font-medium text-[#142B26]">Start Date *</span>
                  <input
                    required
                    type="datetime-local"
                    value={couponStart}
                    onChange={(e) => setCouponStart(e.target.value)}
                    className="h-11 w-full rounded-lg border border-[#D8E4DE] px-3 focus:border-[#075E46]"
                  />
                </label>

                <label className="space-y-1 text-sm">
                  <span className="font-medium text-[#142B26]">End Date *</span>
                  <input
                    required
                    type="datetime-local"
                    value={couponEnd}
                    onChange={(e) => setCouponEnd(e.target.value)}
                    className="h-11 w-full rounded-lg border border-[#D8E4DE] px-3 focus:border-[#075E46]"
                  />
                </label>

                <label className="space-y-1 text-sm">
                  <span className="font-medium text-[#142B26]">Total Usage Limit</span>
                  <input
                    type="number"
                    min="1"
                    placeholder="Unlimited"
                    value={couponTotalLimit}
                    onChange={(e) => setCouponTotalLimit(e.target.value)}
                    className="h-11 w-full rounded-lg border border-[#D8E4DE] px-3 focus:border-[#075E46]"
                  />
                </label>

                <label className="space-y-1 text-sm">
                  <span className="font-medium text-[#142B26]">Limit Per User</span>
                  <input
                    type="number"
                    min="1"
                    placeholder="Unlimited"
                    value={couponUserLimit}
                    onChange={(e) => setCouponUserLimit(e.target.value)}
                    className="h-11 w-full rounded-lg border border-[#D8E4DE] px-3 focus:border-[#075E46]"
                  />
                </label>

                <label className="space-y-1 text-sm">
                  <span className="font-medium text-[#142B26]">Scope *</span>
                  <select
                    value={couponScope}
                    onChange={(e) => setCouponScope(e.target.value as CouponScope)}
                    className="h-11 w-full rounded-lg border border-[#D8E4DE] bg-white px-3 focus:border-[#075E46]"
                  >
                    <option value="ALL_USERS">All Users (Public)</option>
                    <option value="SPECIFIC_USERS">Specific Users Only</option>
                  </select>
                </label>

                <label className="space-y-1 text-sm sm:col-span-2">
                  <span className="font-medium text-[#142B26]">Description</span>
                  <input
                    type="text"
                    value={couponDesc}
                    onChange={(e) => setCouponDesc(e.target.value)}
                    placeholder="Shown to shoppers in Available Coupons"
                    className="h-11 w-full rounded-lg border border-[#D8E4DE] px-3 focus:border-[#075E46]"
                  />
                </label>
              </div>

              {couponScope === 'SPECIFIC_USERS' ? (
                <div className="space-y-3 rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#142B26]">
                      <Users className="h-4 w-4 text-[#075E46]" />
                      Assign Customers ({couponAssignedIds.length} selected)
                    </span>
                    <div className="relative w-full max-w-xs">
                      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#3C5750]" />
                      <input
                        type="search"
                        value={userSearchQuery}
                        onChange={(e) => setUserSearchQuery(e.target.value)}
                        placeholder="Search by name or email"
                        className="h-9 w-full rounded-lg border border-[#D8E4DE] bg-white pl-9 pr-3 text-xs"
                      />
                    </div>
                  </div>
                  {usersLoading ? (
                    <p className="text-xs text-[#3C5750]">Loading customers...</p>
                  ) : availableUsers.length === 0 ? (
                    <p className="text-xs text-[#3C5750]">No customer accounts matched.</p>
                  ) : (
                    <div className="grid max-h-48 gap-2 overflow-y-auto sm:grid-cols-2 lg:grid-cols-3">
                      {availableUsers.map((u) => {
                        const checked = couponAssignedIds.includes(u.id);
                        return (
                          <label
                            key={u.id}
                            className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-xs ${
                              checked
                                ? 'border-[#075E46] bg-[#EBF5F0] text-[#142B26]'
                                : 'border-[#D8E4DE] bg-white text-[#3C5750]'
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                setCouponAssignedIds((prev) =>
                                  checked ? prev.filter((id) => id !== u.id) : [...prev, u.id],
                                )
                              }
                              className="h-4 w-4 accent-[#075E46]"
                            />
                            <span className="truncate">
                              <strong className="block truncate text-[#142B26]">{u.name}</strong>
                              <span className="block truncate">{u.email}</span>
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>
              ) : null}

              <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-[#142B26]">
                <input
                  type="checkbox"
                  checked={couponActive}
                  onChange={(e) => setCouponActive(e.target.checked)}
                  className="h-4 w-4 accent-[#075E46]"
                />
                <span>Coupon is active immediately</span>
              </label>

              <div className="flex flex-wrap justify-end gap-2 border-t border-[#D8E4DE] pt-3">
                <button
                  type="button"
                  onClick={() => setCouponFormOpen(false)}
                  className="inline-flex min-h-[40px] items-center rounded-lg border border-[#D8E4DE] px-4 text-sm font-semibold text-[#142B26]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={couponSubmitting}
                  className="inline-flex min-h-[40px] items-center rounded-lg bg-[#075E46] px-5 text-sm font-semibold text-white hover:bg-[#054936] disabled:opacity-60"
                >
                  {couponSubmitting
                    ? 'Saving...'
                    : editingCoupon
                      ? 'Save Changes'
                      : 'Create Coupon'}
                </button>
              </div>
            </form>
          ) : null}

          {coupons.length === 0 ? (
            <div className="rounded-xl border border-[#D8E4DE] bg-white p-8 text-center text-sm text-[#3C5750]">
              No coupons created yet. Click <strong>Create Coupon</strong> to add your first code.
            </div>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-[#D8E4DE] bg-white">
              <table className="w-full min-w-[780px] text-left text-sm">
                <thead className="border-b border-[#D8E4DE] bg-[#F7FAF8] text-xs uppercase text-[#3C5750]">
                  <tr>
                    <th className="px-4 py-3">Code</th>
                    <th className="px-4 py-3">Discount</th>
                    <th className="px-4 py-3">Scope</th>
                    <th className="px-4 py-3">Usage</th>
                    <th className="px-4 py-3">Validity</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#D8E4DE]">
                  {coupons.map((c) => {
                    const expired = Date.parse(c.endDate) < renderNowMs;
                    return (
                      <tr key={c.id} className="hover:bg-[#F7FAF8]/70">
                        <td className="px-4 py-3">
                          <p className="font-mono font-bold text-[#142B26]">{c.code}</p>
                          {c.description ? (
                            <p className="text-xs text-[#3C5750]">{c.description}</p>
                          ) : null}
                        </td>
                        <td className="qc-tabular px-4 py-3">
                          <p className="font-semibold text-[#142B26]">
                            {c.discountType === 'PERCENTAGE'
                              ? `${c.discountValue}% OFF`
                              : `${formatMinorMoney(c.discountValue, currency)} OFF`}
                          </p>
                          {c.maxDiscountAmountMinor ? (
                            <p className="text-xs text-[#3C5750]">
                              Up to {formatMinorMoney(c.maxDiscountAmountMinor, currency)}
                            </p>
                          ) : null}
                          {c.minCartSubtotalMinor ? (
                            <p className="text-xs text-[#3C5750]">
                              Min {formatMinorMoney(c.minCartSubtotalMinor, currency)}
                            </p>
                          ) : null}
                        </td>
                        <td className="px-4 py-3 text-xs">
                          {c.scope === 'ALL_USERS'
                            ? 'All users'
                            : `Assigned (${c.assignedUserIds.length})`}
                        </td>
                        <td className="qc-tabular px-4 py-3 text-xs">
                          {c.usedCount} / {c.usageLimitTotal ?? '∞'}
                          {c.usageLimitPerUser ? ` (${c.usageLimitPerUser}/user)` : ''}
                        </td>
                        <td className="qc-tabular px-4 py-3 text-xs text-[#3C5750]">
                          {new Date(c.startDate).toLocaleDateString()} –{' '}
                          {new Date(c.endDate).toLocaleDateString()}
                          {expired ? (
                            <span className="ml-1 font-semibold text-[#B42318]">(Expired)</span>
                          ) : null}
                        </td>
                        <td className="px-4 py-3">
                          <span
                            className={`inline-flex items-center rounded border px-2 py-0.5 text-xs font-semibold ${
                              c.isActive && !expired
                                ? 'border-[#B7E4C7] bg-[#ECFDF3] text-[#16794B]'
                                : 'border-[#D8E4DE] bg-[#F7FAF8] text-[#3C5750]'
                            }`}
                          >
                            {c.isActive ? (expired ? 'Expired' : 'Active') : 'Paused'}
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => void handleToggleCoupon(c)}
                              title={c.isActive ? 'Deactivate' : 'Activate'}
                              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[#D8E4DE] bg-white text-[#142B26] hover:border-[#075E46]"
                            >
                              <Power className="h-4 w-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => openEditCoupon(c)}
                              title="Edit"
                              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[#D8E4DE] bg-white text-[#142B26] hover:border-[#075E46]"
                            >
                              <Pencil className="h-4 w-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDeleteCoupon(c)}
                              title="Delete"
                              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[#F3C5C1] bg-white text-[#B42318] hover:bg-[#FEF3F2]"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : null}

      {/* TAB 2: PRODUCT OFFERS */}
      {activeTab === 'products' ? (
        <section className="space-y-4">
          <div className="space-y-4 rounded-xl border border-[#D8E4DE] bg-white p-5">
            <h2 className="text-base font-semibold text-[#142B26]">
              Configure Offer for Selected Products ({selectedProductIds.length} selected)
            </h2>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
              <label className="space-y-1 text-xs">
                <span className="font-medium text-[#142B26]">Discount Type</span>
                <select
                  value={offerType}
                  onChange={(e) => setOfferType(e.target.value as OfferDiscountType)}
                  className="h-10 w-full rounded-lg border border-[#D8E4DE] bg-white px-2.5"
                >
                  <option value="PERCENTAGE">Percentage (%)</option>
                  <option value="FIXED">Fixed Amount / Sale Price</option>
                </select>
              </label>

              <label className="space-y-1 text-xs">
                <span className="font-medium text-[#142B26]">
                  {offerType === 'PERCENTAGE' ? 'Percent Off (%)' : `Amount Off (${currency})`}
                </span>
                <input
                  type="number"
                  min="0"
                  step={offerType === 'PERCENTAGE' ? '1' : '0.01'}
                  value={offerValue}
                  onChange={(e) => setOfferValue(e.target.value)}
                  className="h-10 w-full rounded-lg border border-[#D8E4DE] px-2.5"
                />
              </label>

              {offerType === 'FIXED' ? (
                <label className="space-y-1 text-xs">
                  <span className="font-medium text-[#142B26]">
                    Or Sale Price ({currency})
                  </span>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="Optional"
                    value={offerSalePrice}
                    onChange={(e) => setOfferSalePrice(e.target.value)}
                    className="h-10 w-full rounded-lg border border-[#D8E4DE] px-2.5"
                  />
                </label>
              ) : null}

              <label className="space-y-1 text-xs">
                <span className="font-medium text-[#142B26]">Badge Label (optional)</span>
                <input
                  type="text"
                  placeholder="e.g. 15% OFF"
                  value={offerLabel}
                  onChange={(e) => setOfferLabel(e.target.value)}
                  className="h-10 w-full rounded-lg border border-[#D8E4DE] px-2.5"
                />
              </label>

              <label className="space-y-1 text-xs">
                <span className="font-medium text-[#142B26]">Start (optional)</span>
                <input
                  type="datetime-local"
                  value={offerStart}
                  onChange={(e) => setOfferStart(e.target.value)}
                  className="h-10 w-full rounded-lg border border-[#D8E4DE] px-2.5"
                />
              </label>

              <label className="space-y-1 text-xs">
                <span className="font-medium text-[#142B26]">End (optional)</span>
                <input
                  type="datetime-local"
                  value={offerEnd}
                  onChange={(e) => setOfferEnd(e.target.value)}
                  className="h-10 w-full rounded-lg border border-[#D8E4DE] px-2.5"
                />
              </label>
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={offerSubmitting || selectedProductIds.length === 0}
                onClick={() => void handleApplyProductOffers(true)}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936] disabled:opacity-50"
              >
                <CheckCircle2 className="h-4 w-4" />
                <span>Turn ON for Selected</span>
              </button>
              <button
                type="button"
                disabled={offerSubmitting || selectedProductIds.length === 0}
                onClick={() => void handleApplyProductOffers(false)}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26] hover:border-[#B42318] hover:text-[#B42318] disabled:opacity-50"
              >
                <Power className="h-4 w-4" />
                <span>Turn OFF for Selected</span>
              </button>
            </div>
          </div>

          <div className="relative max-w-md">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#3C5750]" />
            <input
              type="search"
              value={productQuery}
              onChange={(e) => setProductQuery(e.target.value)}
              placeholder="Search products by name, SKU, or category..."
              className="h-11 w-full rounded-lg border border-[#D8E4DE] bg-white pl-9 pr-3 text-sm"
            />
          </div>

          <div className="overflow-x-auto rounded-xl border border-[#D8E4DE] bg-white">
            <table className="w-full min-w-[700px] text-left text-sm">
              <thead className="border-b border-[#D8E4DE] bg-[#F7FAF8] text-xs uppercase text-[#3C5750]">
                <tr>
                  <th className="w-10 px-4 py-3">
                    <input
                      type="checkbox"
                      aria-label="Select all visible products"
                      checked={
                        filteredProducts.length > 0 &&
                        filteredProducts.every((p) => selectedProductIds.includes(p.id))
                      }
                      onChange={(e) =>
                        setSelectedProductIds(
                          e.target.checked ? filteredProducts.map((p) => p.id) : [],
                        )
                      }
                      className="h-4 w-4 accent-[#075E46]"
                    />
                  </th>
                  <th className="px-4 py-3">Product</th>
                  <th className="px-4 py-3">MRP</th>
                  <th className="px-4 py-3">Offer Price</th>
                  <th className="px-4 py-3">Offer Status</th>
                  <th className="px-4 py-3 text-right">Quick Toggle</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#D8E4DE]">
                {filteredProducts.map((p) => {
                  const hasOffer = Boolean(p.offer?.isActive && p.discountBadge);
                  const effective = p.effectivePriceMinor ?? p.priceMinor;
                  return (
                    <tr key={p.id} className="hover:bg-[#F7FAF8]/70">
                      <td className="px-4 py-3">
                        <input
                          type="checkbox"
                          checked={selectedProductIds.includes(p.id)}
                          onChange={() => toggleProductSelect(p.id)}
                          className="h-4 w-4 accent-[#075E46]"
                        />
                      </td>
                      <td className="px-4 py-3">
                        <p className="font-semibold text-[#142B26]">{p.name}</p>
                        <p className="text-xs text-[#3C5750]">
                          {p.categoryName} · SKU {p.sku}
                        </p>
                      </td>
                      <td className="qc-tabular px-4 py-3">
                        {formatMinorMoney(p.priceMinor, currency)}
                      </td>
                      <td className="qc-tabular px-4 py-3">
                        {effective < p.priceMinor ? (
                          <span className="font-semibold text-[#075E46]">
                            {formatMinorMoney(effective, currency)}
                          </span>
                        ) : (
                          <span className="text-xs text-[#3C5750]">—</span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        {hasOffer ? (
                          <span className="inline-flex items-center rounded border border-[#B7E4C7] bg-[#ECFDF3] px-2 py-0.5 text-xs font-semibold text-[#16794B]">
                            {p.discountBadge}
                          </span>
                        ) : (
                          <span className="text-xs text-[#3C5750]">No offer</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right">
                        {hasOffer ? (
                          <button
                            type="button"
                            disabled={offerSubmitting}
                            onClick={() => void handleApplyProductOffers(false, [p.id])}
                            className="inline-flex min-h-[34px] items-center rounded-lg border border-[#F3C5C1] bg-white px-3 text-xs font-semibold text-[#B42318] hover:bg-[#FEF3F2]"
                          >
                            Turn OFF
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={offerSubmitting}
                            onClick={() => void handleApplyProductOffers(true, [p.id])}
                            className="inline-flex min-h-[34px] items-center rounded-lg border border-[#075E46] bg-white px-3 text-xs font-semibold text-[#075E46] hover:bg-[#EBF5F0]"
                          >
                            Apply Offer
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {/* TAB 3: GLOBAL CAMPAIGNS */}
      {activeTab === 'campaigns' ? (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold text-[#142B26]">Global Store-Wide Campaigns</h2>
              <p className="text-xs text-[#3C5750]">
                Only one campaign can be active at a time. Enabling one automatically pauses any
                other active campaign.
              </p>
            </div>
            <button
              type="button"
              onClick={openCreateCampaign}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936]"
            >
              <Plus className="h-4 w-4" />
              <span>Create Campaign</span>
            </button>
          </div>

          {campaignFormOpen ? (
            <form
              onSubmit={(e) => void handleCampaignSubmit(e)}
              className="space-y-4 rounded-xl border border-[#D8E4DE] bg-white p-5"
            >
              <div className="flex items-center justify-between border-b border-[#D8E4DE] pb-3">
                <h3 className="text-base font-semibold text-[#142B26]">
                  {editingCampaign ? `Edit "${editingCampaign.name}"` : 'New Global Campaign'}
                </h3>
                <button
                  type="button"
                  onClick={() => setCampaignFormOpen(false)}
                  className="rounded-lg p-1.5 text-[#3C5750] hover:bg-[#F7FAF8]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                <label className="space-y-1 text-sm">
                  <span className="font-medium text-[#142B26]">Campaign Name *</span>
                  <input
                    required
                    type="text"
                    value={campName}
                    onChange={(e) => setCampName(e.target.value)}
                    placeholder="Diwali Offer"
                    className="h-11 w-full rounded-lg border border-[#D8E4DE] px-3 focus:border-[#075E46]"
                  />
                </label>

                <label className="space-y-1 text-sm">
                  <span className="font-medium text-[#142B26]">Discount Type *</span>
                  <select
                    value={campType}
                    onChange={(e) => setCampType(e.target.value as OfferDiscountType)}
                    className="h-11 w-full rounded-lg border border-[#D8E4DE] bg-white px-3 focus:border-[#075E46]"
                  >
                    <option value="PERCENTAGE">Percentage (%)</option>
                    <option value="FIXED">Fixed Amount ({currency})</option>
                  </select>
                </label>

                <label className="space-y-1 text-sm">
                  <span className="font-medium text-[#142B26]">
                    {campType === 'PERCENTAGE' ? 'Percent Off (1-95) *' : `Discount (${currency}) *`}
                  </span>
                  <input
                    required
                    type="number"
                    min="1"
                    step={campType === 'PERCENTAGE' ? '1' : '0.01'}
                    max={campType === 'PERCENTAGE' ? '95' : undefined}
                    value={campValue}
                    onChange={(e) => setCampValue(e.target.value)}
                    className="h-11 w-full rounded-lg border border-[#D8E4DE] px-3 focus:border-[#075E46]"
                  />
                </label>

                {campType === 'PERCENTAGE' ? (
                  <label className="space-y-1 text-sm">
                    <span className="font-medium text-[#142B26]">Max Cap ({currency})</span>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      placeholder="Optional"
                      value={campMaxCap}
                      onChange={(e) => setCampMaxCap(e.target.value)}
                      className="h-11 w-full rounded-lg border border-[#D8E4DE] px-3 focus:border-[#075E46]"
                    />
                  </label>
                ) : null}

                <label className="space-y-1 text-sm">
                  <span className="font-medium text-[#142B26]">Start Date *</span>
                  <input
                    required
                    type="datetime-local"
                    value={campStart}
                    onChange={(e) => setCampStart(e.target.value)}
                    className="h-11 w-full rounded-lg border border-[#D8E4DE] px-3 focus:border-[#075E46]"
                  />
                </label>

                <label className="space-y-1 text-sm">
                  <span className="font-medium text-[#142B26]">End Date *</span>
                  <input
                    required
                    type="datetime-local"
                    value={campEnd}
                    onChange={(e) => setCampEnd(e.target.value)}
                    className="h-11 w-full rounded-lg border border-[#D8E4DE] px-3 focus:border-[#075E46]"
                  />
                </label>

                <label className="space-y-1 text-sm sm:col-span-2">
                  <span className="font-medium text-[#142B26]">Storefront Banner Text</span>
                  <input
                    type="text"
                    value={campBanner}
                    onChange={(e) => setCampBanner(e.target.value)}
                    placeholder="Diwali Offer: Extra 10% OFF on all orders!"
                    className="h-11 w-full rounded-lg border border-[#D8E4DE] px-3 focus:border-[#075E46]"
                  />
                </label>

                <label className="space-y-1 text-sm sm:col-span-2 lg:col-span-3">
                  <span className="font-medium text-[#142B26]">Description</span>
                  <input
                    type="text"
                    value={campDesc}
                    onChange={(e) => setCampDesc(e.target.value)}
                    placeholder="Optional internal or promotional description"
                    className="h-11 w-full rounded-lg border border-[#D8E4DE] px-3 focus:border-[#075E46]"
                  />
                </label>
              </div>

              <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-[#142B26]">
                <input
                  type="checkbox"
                  checked={campActive}
                  onChange={(e) => setCampActive(e.target.checked)}
                  className="h-4 w-4 accent-[#075E46]"
                />
                <span>Activate this campaign now (pauses any other active campaign)</span>
              </label>

              <div className="flex flex-wrap justify-end gap-2 border-t border-[#D8E4DE] pt-3">
                <button
                  type="button"
                  onClick={() => setCampaignFormOpen(false)}
                  className="inline-flex min-h-[40px] items-center rounded-lg border border-[#D8E4DE] px-4 text-sm font-semibold text-[#142B26]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={campSubmitting}
                  className="inline-flex min-h-[40px] items-center rounded-lg bg-[#075E46] px-5 text-sm font-semibold text-white hover:bg-[#054936] disabled:opacity-60"
                >
                  {campSubmitting
                    ? 'Saving...'
                    : editingCampaign
                      ? 'Save Campaign'
                      : 'Create Campaign'}
                </button>
              </div>
            </form>
          ) : null}

          {campaigns.length === 0 ? (
            <div className="rounded-xl border border-[#D8E4DE] bg-white p-8 text-center text-sm text-[#3C5750]">
              No global campaigns created yet. Create one like &ldquo;Diwali Offer: 10% off&rdquo;.
            </div>
          ) : (
            <div className="grid gap-4 md:grid-cols-2">
              {campaigns.map((c) => (
                <article
                  key={c.id}
                  className={`rounded-xl border p-5 ${
                    c.isCurrentlyLive
                      ? 'border-[#075E46] bg-[#EBF5F0]/60'
                      : 'border-[#D8E4DE] bg-white'
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-base font-semibold text-[#142B26]">{c.name}</h3>
                        <span className="rounded border border-[#B7E4C7] bg-[#ECFDF3] px-2 py-0.5 text-xs font-bold text-[#075E46]">
                          {c.badgeText}
                        </span>
                      </div>
                      {c.bannerText ? (
                        <p className="mt-1 text-xs font-medium text-[#142B26]">{c.bannerText}</p>
                      ) : null}
                      {c.description ? (
                        <p className="mt-1 text-xs text-[#3C5750]">{c.description}</p>
                      ) : null}
                      <p className="qc-tabular mt-2 text-xs text-[#3C5750]">
                        {new Date(c.startDate).toLocaleString()} –{' '}
                        {new Date(c.endDate).toLocaleString()}
                      </p>
                    </div>
                    <span
                      className={`shrink-0 rounded border px-2 py-0.5 text-xs font-semibold ${
                        c.isCurrentlyLive
                          ? 'border-[#16794B] bg-[#075E46] text-white'
                          : c.isActive
                            ? 'border-[#F6D3A8] bg-[#FEF6EE] text-[#7C4100]'
                            : 'border-[#D8E4DE] bg-[#F7FAF8] text-[#3C5750]'
                      }`}
                    >
                      {c.isCurrentlyLive ? 'LIVE' : c.isActive ? 'Scheduled' : 'Paused'}
                    </span>
                  </div>

                  <div className="mt-4 flex flex-wrap gap-2 border-t border-[#D8E4DE] pt-3">
                    <button
                      type="button"
                      onClick={() => void handleToggleCampaign(c)}
                      className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-[#075E46] bg-white px-3 text-xs font-semibold text-[#075E46] hover:bg-[#EBF5F0]"
                    >
                      <Power className="h-3.5 w-3.5" />
                      <span>{c.isActive ? 'Turn OFF' : 'Turn ON'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => openEditCampaign(c)}
                      className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-[#D8E4DE] bg-white px-3 text-xs font-semibold text-[#142B26]"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                      <span>Edit</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteCampaign(c)}
                      className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-[#F3C5C1] bg-white px-3 text-xs font-semibold text-[#B42318] hover:bg-[#FEF3F2]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>Delete</span>
                    </button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
      ) : null}
    </div>
  );
}
