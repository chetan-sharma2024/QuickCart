import crypto from 'node:crypto';
import { Types } from 'mongoose';
import type {
  AssignmentStatus,
  CustodyStatus,
  GeoPoint,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  UserRole,
  UserStatus,
} from '@quickcart/contracts';
import type { CategoryRecord, GroceryItemRecord, StoreSettingsAttrs } from '@quickcart/persistence';

export interface TqsPersonaFixture {
  readonly code: string;
  readonly _id: Types.ObjectId;
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly normalizedEmail: string;
  readonly phone: string | undefined;
  readonly role: UserRole;
  readonly status: UserStatus;
  readonly emailVerifiedAt: Date | null;
  readonly phoneVerifiedAt: Date | null;
  readonly isAvailable: boolean;
  readonly activeOrderId: Types.ObjectId | null;
  readonly activeAssignmentId: Types.ObjectId | null;
  readonly lastSeenAt: Date | null;
  readonly sessionVersion: number;
  readonly version: number;
}

export interface TqsOrderStateFixture {
  readonly orderId: Types.ObjectId;
  readonly customerId: Types.ObjectId;
  readonly orderNumber: string;
  readonly orderStatus: OrderStatus;
  readonly paymentMethod: PaymentMethod;
  readonly paymentStatus: PaymentStatus;
  readonly subtotalMinor: number;
  readonly deliveryFeeMinor: number;
  readonly taxMinor: number;
  readonly totalMinor: number;
  readonly currency: string;
  readonly currentAssignmentId: Types.ObjectId | null;
  readonly deliveryPartnerId: Types.ObjectId | null;
  readonly assignmentStatus: AssignmentStatus | null;
  readonly custodyStatus: CustodyStatus | null;
}

export interface TqsClockFixture {
  now(): Date;
  advanceSeconds(seconds: number): Date;
  advanceMinutes(minutes: number): Date;
  setIso(iso: string): Date;
}

export function createTqsClockFixture(initialIso = '2026-12-14T06:00:00.000Z'): TqsClockFixture {
  let currentMs = new Date(initialIso).getTime();
  return {
    now: () => new Date(currentMs),
    advanceSeconds: (seconds: number) => {
      currentMs += seconds * 1000;
      return new Date(currentMs);
    },
    advanceMinutes: (minutes: number) => {
      currentMs += minutes * 60_000;
      return new Date(currentMs);
    },
    setIso: (iso: string) => {
      currentMs = new Date(iso).getTime();
      return new Date(currentMs);
    },
  };
}

export function makeFixtureObjectId(seedHexSuffix?: string): Types.ObjectId {
  if (!seedHexSuffix) {
    return new Types.ObjectId();
  }
  const clean = seedHexSuffix.replace(/[^0-9a-f]/gi, '').toLowerCase();
  const padded = clean.padStart(24, 'a').slice(0, 24);
  return new Types.ObjectId(padded);
}

export const STORE_ORIGIN_POINT: GeoPoint = {
  type: 'Point',
  coordinates: [77.5946, 12.9716], // Bengaluru MG Road [lng, lat]
};

export const CUSTOMER_IN_RANGE_POINT: GeoPoint = {
  type: 'Point',
  coordinates: [77.6046, 12.9716], // ~1.08km East
};

export const CUSTOMER_OUT_OF_RANGE_POINT: GeoPoint = {
  type: 'Point',
  coordinates: [77.6946, 12.9716], // ~10.8km East (> 5000m)
};

export function createStoreSettingsFixture(
  overrides: Partial<StoreSettingsAttrs> = {},
): StoreSettingsAttrs {
  return {
    storeKey: 'default',
    name: 'QuickCart Bengaluru Central',
    location: STORE_ORIGIN_POINT,
    deliveryRadiusMeters: 5_000,
    minimumSubtotalMinor: 10_000, // INR 100.00
    deliveryFeeMinor: 2_500, // INR 25.00
    freeDeliveryThresholdMinor: 50_000, // INR 500.00
    courierPayoutMinor: 4_000, // INR 40.00
    currency: 'INR',
    timeZone: 'Asia/Kolkata',
    isOrderingEnabled: true,
    closedReason: undefined,
    businessHours: [
      { day: 0, startMinute: 360, endMinute: 1380 },
      { day: 1, startMinute: 360, endMinute: 1380 },
      { day: 2, startMinute: 360, endMinute: 1380 },
      { day: 3, startMinute: 360, endMinute: 1380 },
      { day: 4, startMinute: 360, endMinute: 1380 },
      { day: 5, startMinute: 360, endMinute: 1380 },
      { day: 6, startMinute: 360, endMinute: 1380 },
    ],
    enabledPaymentMethods: ['cod', 'stripe'],
    reservationMinutes: 15,
    offerMinutes: 5,
    staleLocationSeconds: 45,
    taxPolicyVersion: undefined,
    contactEmail: 'ops@quickcart.local',
    contactPhone: '+919876543210',
    updatedBy: null,
    version: 1,
    adminGuardVersion: 0,
    ...overrides,
  };
}

export function createPersonaFixtures(now = new Date('2026-12-14T06:00:00.000Z')) {
  const mk = (
    partial: Partial<TqsPersonaFixture> & { code: string; role: UserRole },
  ): TqsPersonaFixture => {
    const _id = partial._id ?? new Types.ObjectId();
    const email = partial.email ?? `${partial.code.toLowerCase()}@quickcart.local`;
    return {
      code: partial.code,
      _id,
      id: _id.toHexString(),
      name: partial.name ?? `Persona ${partial.code}`,
      email,
      normalizedEmail: email.toLowerCase(),
      phone: partial.phone,
      role: partial.role,
      status: partial.status ?? 'Active',
      emailVerifiedAt: partial.emailVerifiedAt === undefined ? now : partial.emailVerifiedAt,
      phoneVerifiedAt: partial.phoneVerifiedAt === undefined ? now : partial.phoneVerifiedAt,
      isAvailable: partial.isAvailable ?? false,
      activeOrderId: partial.activeOrderId ?? null,
      activeAssignmentId: partial.activeAssignmentId ?? null,
      lastSeenAt: partial.lastSeenAt === undefined ? now : partial.lastSeenAt,
      sessionVersion: partial.sessionVersion ?? 1,
      version: partial.version ?? 0,
    };
  };

  const C1 = mk({
    code: 'C1',
    role: 'customer',
    name: 'Asha Verified Customer',
    phone: '+919800000001',
  });
  const C2 = mk({
    code: 'C2',
    role: 'customer',
    name: 'Ravi Secondary Customer',
    phone: '+919800000002',
    emailVerifiedAt: null,
    phoneVerifiedAt: null,
  });
  const C3 = mk({
    code: 'C3',
    role: 'customer',
    name: 'Meera Third Customer',
    phone: '+919800000003',
  });
  const C4 = mk({
    code: 'C4',
    role: 'customer',
    name: 'Suspended Customer',
    status: 'Suspended',
    phone: '+919800000004',
  });

  const A1 = mk({ code: 'A1', role: 'admin', name: 'Primary Admin', phone: '+919800000011' });
  const A2 = mk({ code: 'A2', role: 'admin', name: 'Secondary Ops Admin', phone: '+919800000012' });

  const D1 = mk({
    code: 'D1',
    role: 'delivery',
    name: 'Courier Eligible One',
    isAvailable: true,
    phone: '+919800000021',
  });
  const D2 = mk({
    code: 'D2',
    role: 'delivery',
    name: 'Courier Eligible Two',
    isAvailable: true,
    phone: '+919800000022',
  });
  const D3 = mk({
    code: 'D3',
    role: 'delivery',
    name: 'Courier Busy',
    isAvailable: true,
    activeOrderId: new Types.ObjectId(),
    activeAssignmentId: new Types.ObjectId(),
    phone: '+919800000023',
  });
  const D4 = mk({
    code: 'D4',
    role: 'delivery',
    name: 'Courier Stale Heartbeat',
    isAvailable: true,
    lastSeenAt: new Date(now.getTime() - 180_000),
    phone: '+919800000024',
  });
  const D5 = mk({
    code: 'D5',
    role: 'delivery',
    name: 'Courier Unverified Phone',
    isAvailable: true,
    phoneVerifiedAt: null,
    phone: '+919800000025',
  });

  return {
    Guest: { code: 'Guest', id: null, role: null } as const,
    C1,
    C2,
    C3,
    C4,
    A1,
    A2,
    D1,
    D2,
    D3,
    D4,
    D5,
  };
}

export function createCatalogFixtures(adminId = new Types.ObjectId()): {
  category: CategoryRecord;
  P1: GroceryItemRecord;
  P2: GroceryItemRecord;
  P3: GroceryItemRecord;
  P4: GroceryItemRecord;
  categoriesById: Map<string, CategoryRecord>;
  productsById: Map<string, GroceryItemRecord>;
} {
  const now = new Date('2026-12-14T06:00:00.000Z');
  const categoryId = new Types.ObjectId();
  const category: CategoryRecord = {
    _id: categoryId,
    name: 'Fresh Produce',
    normalizedName: 'fresh produce',
    slug: 'fresh-produce',
    description: 'Daily staples and produce',
    isActive: true,
    sortOrder: 1,
    archivedAt: null,
    createdBy: adminId,
    updatedBy: adminId,
    version: 0,
    guardCounter: 0,
    createdAt: now,
    updatedAt: now,
  };

  const makeSku = (
    sku: string,
    name: string,
    priceMinor: number,
    onHand: number,
    reserved: number,
    overrides: Partial<GroceryItemRecord> = {},
  ): GroceryItemRecord => ({
    _id: new Types.ObjectId(),
    categoryId,
    sku,
    normalizedSku: sku.toUpperCase(),
    name,
    description: `${name} test SKU`,
    unit: '1 pack',
    priceMinor,
    imageUrl: `https://res.cloudinary.com/quickcart/image/upload/${sku.toLowerCase()}.jpg`,
    imagePublicId: `quickcart/${sku.toLowerCase()}`,
    onHand,
    reserved,
    lowStockThreshold: 5,
    isSellable: true,
    isActive: true,
    archivedAt: null,
    version: 0,
    createdBy: adminId,
    updatedBy: adminId,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  });

  // P1: High stock staple; P2: Low contention SKU (onHand=1); P3: Out of stock; P4: Unsellable/inactive
  const P1 = makeSku('QC-SKU-P1', 'Organic Alphonso Mango Pack', 18_000, 50, 0);
  const P2 = makeSku('QC-SKU-P2', 'Limited Batch Farm Milk 1L', 12_500, 1, 0);
  const P3 = makeSku('QC-SKU-P3', 'Sold Out Berry Punnet', 9_500, 0, 0);
  const P4 = makeSku('QC-SKU-P4', 'Archived Seasonal Item', 5_000, 20, 0, {
    isActive: false,
    isSellable: false,
  });

  return {
    category,
    P1,
    P2,
    P3,
    P4,
    categoriesById: new Map([[category._id.toHexString(), category]]),
    productsById: new Map([
      [P1._id.toHexString(), P1],
      [P2._id.toHexString(), P2],
      [P3._id.toHexString(), P3],
      [P4._id.toHexString(), P4],
    ]),
  };
}

export const ALL_TEN_ORDER_STATUSES: readonly OrderStatus[] = [
  'Pending',
  'Confirmed',
  'Preparing',
  'ReadyForPickup',
  'Assigned',
  'PickedUp',
  'OutForDelivery',
  'Delivered',
  'Cancelled',
  'DeliveryFailed',
] as const;

export function createOrderMatrixFixtures(
  customerId: Types.ObjectId,
  courierId: Types.ObjectId,
): Record<OrderStatus, TqsOrderStateFixture> {
  const build = (orderStatus: OrderStatus, idx: number): TqsOrderStateFixture => {
    const hasCourier =
      orderStatus === 'Assigned' ||
      orderStatus === 'PickedUp' ||
      orderStatus === 'OutForDelivery' ||
      orderStatus === 'Delivered' ||
      orderStatus === 'DeliveryFailed';
    const currentAssignmentId = hasCourier ? new Types.ObjectId() : null;
    const deliveryPartnerId = hasCourier ? courierId : null;
    const assignmentStatus: AssignmentStatus | null =
      orderStatus === 'Assigned' || orderStatus === 'PickedUp' || orderStatus === 'OutForDelivery'
        ? 'Assigned'
        : orderStatus === 'Delivered'
          ? 'Completed'
          : orderStatus === 'DeliveryFailed'
            ? 'Failed'
            : null;
    const custodyStatus: CustodyStatus | null =
      orderStatus === 'PickedUp' ||
      orderStatus === 'OutForDelivery' ||
      orderStatus === 'DeliveryFailed'
        ? 'Held'
        : orderStatus === 'Delivered'
          ? 'Resolved'
          : hasCourier
            ? 'None'
            : null;

    return {
      orderId: new Types.ObjectId(),
      customerId,
      orderNumber: `QC-20261214-TQS${String(idx).padStart(2, '0')}A`,
      orderStatus,
      paymentMethod: idx % 2 === 0 ? 'stripe' : 'cod',
      paymentStatus:
        orderStatus === 'Pending'
          ? 'Pending'
          : orderStatus === 'Delivered'
            ? 'Paid'
            : idx % 2 === 0
              ? 'Paid'
              : 'Pending',
      subtotalMinor: 36_000,
      deliveryFeeMinor: 2_500,
      taxMinor: 0,
      totalMinor: 38_500,
      currency: 'INR',
      currentAssignmentId,
      deliveryPartnerId,
      assignmentStatus,
      custodyStatus,
    };
  };

  return {
    Pending: build('Pending', 1),
    Confirmed: build('Confirmed', 2),
    Preparing: build('Preparing', 3),
    ReadyForPickup: build('ReadyForPickup', 4),
    Assigned: build('Assigned', 5),
    PickedUp: build('PickedUp', 6),
    OutForDelivery: build('OutForDelivery', 7),
    Delivered: build('Delivered', 8),
    Cancelled: build('Cancelled', 9),
    DeliveryFailed: build('DeliveryFailed', 10),
  };
}

export function createFakeStripeWebhookSignatureHeader(
  rawBody: string,
  webhookSecret: string,
  timestampSec = Math.floor(Date.now() / 1000),
): string {
  const signedPayload = `${timestampSec}.${rawBody}`;
  const digest = crypto
    .createHmac('sha256', webhookSecret)
    .update(signedPayload, 'utf8')
    .digest('hex');
  return `t=${timestampSec},v1=${digest}`;
}
