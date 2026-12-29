export interface SampleCategory {
  readonly slug: string;
  readonly name: string;
  readonly count: number;
}

export interface SampleGroceryProduct {
  readonly id: string;
  readonly sku: string;
  readonly name: string;
  readonly categorySlug: string;
  readonly categoryName: string;
  readonly unitLabel: string;
  readonly priceMinor: number;
  readonly availableCount: number;
  readonly badgeText: string;
  readonly accentBg: string;
  readonly accentInk: string;
}

export interface SampleAdminOrder {
  readonly orderNumber: string;
  readonly customerLabel: string;
  readonly fulfillmentStatus: string;
  readonly paymentStatus: string;
  readonly paymentLabel: string;
  readonly totalMinor: number;
  readonly placedLabel: string;
}

export const SAMPLE_CATEGORIES: readonly SampleCategory[] = [
  { slug: 'all', name: 'All groceries', count: 6 },
  { slug: 'fruits-vegetables', name: 'Fruits & vegetables', count: 2 },
  { slug: 'dairy-bakery', name: 'Dairy & bakery', count: 2 },
  { slug: 'staples', name: 'Staples', count: 1 },
  { slug: 'beverages', name: 'Beverages', count: 1 },
] as const;

export const SAMPLE_PRODUCTS: readonly SampleGroceryProduct[] = [
  {
    id: 'prod-shimla-apples',
    sku: 'QC-FRT-001',
    name: 'Fresh Shimla Apples',
    categorySlug: 'fruits-vegetables',
    categoryName: 'Fruits & vegetables',
    unitLabel: '500 g',
    priceMinor: 12000,
    availableCount: 18,
    badgeText: '12 MINS',
    accentBg: '#FEF3F2',
    accentInk: '#B42318',
  },
  {
    id: 'prod-organic-milk',
    sku: 'QC-DRY-002',
    name: 'Organic Farm Milk',
    categorySlug: 'dairy-bakery',
    categoryName: 'Dairy & bakery',
    unitLabel: '1 L',
    priceMinor: 6800,
    availableCount: 24,
    badgeText: '12 MINS',
    accentBg: '#EFF8FF',
    accentInk: '#175CD3',
  },
  {
    id: 'prod-basmati-rice',
    sku: 'QC-STP-003',
    name: 'Aged Basmati Rice',
    categorySlug: 'staples',
    categoryName: 'Staples',
    unitLabel: '1 kg',
    priceMinor: 16500,
    availableCount: 14,
    badgeText: '12 MINS',
    accentBg: '#FEF6EE',
    accentInk: '#8A4A00',
  },
  {
    id: 'prod-sourdough-loaf',
    sku: 'QC-DRY-004',
    name: 'Artisan Sourdough Loaf',
    categorySlug: 'dairy-bakery',
    categoryName: 'Dairy & bakery',
    unitLabel: '400 g',
    priceMinor: 14500,
    availableCount: 7,
    badgeText: '12 MINS',
    accentBg: '#FEF6EE',
    accentInk: '#8A4A00',
  },
  {
    id: 'prod-baby-spinach',
    sku: 'QC-FRT-005',
    name: 'Washed Baby Spinach',
    categorySlug: 'fruits-vegetables',
    categoryName: 'Fruits & vegetables',
    unitLabel: '250 g',
    priceMinor: 5400,
    availableCount: 12,
    badgeText: '12 MINS',
    accentBg: '#ECFDF3',
    accentInk: '#16794B',
  },
  {
    id: 'prod-cold-brew-coffee',
    sku: 'QC-BEV-006',
    name: 'Unsweetened Cold Brew',
    categorySlug: 'beverages',
    categoryName: 'Beverages',
    unitLabel: '330 ml',
    priceMinor: 11000,
    availableCount: 9,
    badgeText: '12 MINS',
    accentBg: '#EBF5F0',
    accentInk: '#075E46',
  },
] as const;

export const SAMPLE_ADMIN_ORDERS: readonly SampleAdminOrder[] = [
  {
    orderNumber: 'QC-101',
    customerLabel: 'Ananya S.',
    fulfillmentStatus: 'Preparing',
    paymentStatus: 'Paid',
    paymentLabel: 'Paid (Online)',
    totalMinor: 42000,
    placedLabel: '10:14 AM',
  },
  {
    orderNumber: 'QC-102',
    customerLabel: 'Rohan M.',
    fulfillmentStatus: 'ReadyForPickup',
    paymentStatus: 'Pending',
    paymentLabel: 'Cash due (COD)',
    totalMinor: 28500,
    placedLabel: '10:08 AM',
  },
  {
    orderNumber: 'QC-103',
    customerLabel: 'Priya K.',
    fulfillmentStatus: 'Pending',
    paymentStatus: 'Processing',
    paymentLabel: 'Processing',
    totalMinor: 56000,
    placedLabel: '10:02 AM',
  },
] as const;

export function formatMinorInr(minorUnits: number): string {
  const rupees = minorUnits / 100;
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: minorUnits % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(rupees);
}
