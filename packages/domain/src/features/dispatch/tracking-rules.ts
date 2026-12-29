import type {
  AssignmentStatus,
  CustodyStatus,
  DriverLocationUpdatePayload,
  OrderStatus,
  ResolveFailureItemInput,
  TrackingConnectionState,
  UserRole,
} from '@quickcart/contracts';
import type { Types } from 'mongoose';

export interface GpsValidationPolicy {
  maxAccuracyMeters: number;
  maxFutureSkewSeconds: number;
  maxAgeSeconds: number;
  minRateLimitMs: number;
  minDistanceMeters: number;
  targetIntervalMs: number;
}

export const DEFAULT_GPS_VALIDATION_POLICY: GpsValidationPolicy = {
  maxAccuracyMeters: 150,
  maxFutureSkewSeconds: 15,
  maxAgeSeconds: 60,
  minRateLimitMs: 1_000,
  minDistanceMeters: 25,
  targetIntervalMs: 5_000,
};

export interface GeoCoordinates {
  lat: number;
  lng: number;
}

export function calculateGeoDistanceMeters(from: GeoCoordinates, to: GeoCoordinates): number {
  const earthRadiusMeters = 6_371_000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(to.lat - from.lat);
  const dLng = toRad(to.lng - from.lng);
  const sinDLat = Math.sin(dLat / 2);
  const sinDLng = Math.sin(dLng / 2);
  const a =
    sinDLat * sinDLat + Math.cos(toRad(from.lat)) * Math.cos(toRad(to.lat)) * sinDLng * sinDLng;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return earthRadiusMeters * c;
}

export interface LastAcceptedLocationMeta {
  streamEpoch: string;
  sequence: number;
  acceptedAt: Date;
  lat: number;
  lng: number;
}

export type GpsSampleEvaluationResult =
  | {
      accepted: true;
      acceptedAt: Date;
      capturedAt: Date;
      distanceFromPreviousMeters: number | null;
    }
  | {
      accepted: false;
      httpStatus: 400 | 409 | 429;
      code: 'STREAM_EPOCH_INVALID' | 'STALE_LOCATION' | 'RATE_LIMITED';
      message: string;
    };

export function evaluateDriverLocationSample(params: {
  sample: DriverLocationUpdatePayload;
  expectedStreamEpoch: string;
  lastAccepted: LastAcceptedLocationMeta | null;
  policy?: GpsValidationPolicy;
  now?: Date;
}): GpsSampleEvaluationResult {
  const policy = params.policy ?? DEFAULT_GPS_VALIDATION_POLICY;
  const now = params.now ?? new Date();
  const { sample, expectedStreamEpoch, lastAccepted } = params;

  if (sample.streamEpoch !== expectedStreamEpoch) {
    return {
      accepted: false,
      httpStatus: 409,
      code: 'STREAM_EPOCH_INVALID',
      message: 'Tracking stream epoch is invalid or stale. Rejoin the order room.',
    };
  }

  if (sample.accuracyMeters > policy.maxAccuracyMeters) {
    return {
      accepted: false,
      httpStatus: 400,
      code: 'STALE_LOCATION',
      message: `GPS accuracy (${Math.round(sample.accuracyMeters)}m) exceeds ${policy.maxAccuracyMeters}m maximum threshold.`,
    };
  }

  const capturedAt = new Date(sample.capturedAt);
  const capturedMs = capturedAt.getTime();
  const nowMs = now.getTime();
  if (Number.isNaN(capturedMs)) {
    return {
      accepted: false,
      httpStatus: 400,
      code: 'STALE_LOCATION',
      message: 'GPS capturedAt timestamp is invalid.',
    };
  }

  if (capturedMs > nowMs + policy.maxFutureSkewSeconds * 1000) {
    return {
      accepted: false,
      httpStatus: 400,
      code: 'STALE_LOCATION',
      message: 'GPS capturedAt timestamp exceeds allowed future clock skew.',
    };
  }

  if (nowMs - capturedMs > policy.maxAgeSeconds * 1000) {
    return {
      accepted: false,
      httpStatus: 400,
      code: 'STALE_LOCATION',
      message: 'GPS location sample is older than the maximum allowed age.',
    };
  }

  if (lastAccepted && lastAccepted.streamEpoch === sample.streamEpoch) {
    if (sample.sequence <= lastAccepted.sequence) {
      return {
        accepted: false,
        httpStatus: 409,
        code: 'STALE_LOCATION',
        message: 'GPS sequence must increase strictly within the active streamEpoch.',
      };
    }

    const elapsedMs = nowMs - lastAccepted.acceptedAt.getTime();
    if (elapsedMs < policy.minRateLimitMs) {
      return {
        accepted: false,
        httpStatus: 429,
        code: 'RATE_LIMITED',
        message: 'Location updates exceed the minimum sampling interval.',
      };
    }
  }

  const distanceFromPreviousMeters = lastAccepted
    ? calculateGeoDistanceMeters(
        { lat: lastAccepted.lat, lng: lastAccepted.lng },
        { lat: sample.lat, lng: sample.lng },
      )
    : null;

  return {
    accepted: true,
    acceptedAt: now,
    capturedAt,
    distanceFromPreviousMeters,
  };
}

export function shouldEmitGpsSample(params: {
  current: GeoCoordinates;
  lastSent: { coordinates: GeoCoordinates; sentAtMs: number } | null;
  nowMs: number;
  policy?: Pick<GpsValidationPolicy, 'minDistanceMeters' | 'targetIntervalMs'>;
}): boolean {
  if (!params.lastSent) {
    return true;
  }
  const policy = params.policy ?? DEFAULT_GPS_VALIDATION_POLICY;
  if (params.nowMs - params.lastSent.sentAtMs >= policy.targetIntervalMs) {
    return true;
  }
  const movedMeters = calculateGeoDistanceMeters(params.lastSent.coordinates, params.current);
  return movedMeters >= policy.minDistanceMeters;
}

export function isTrackingLocationStale(params: {
  orderStatus: OrderStatus;
  assignmentStatus: AssignmentStatus | null;
  assignmentIsActive: boolean;
  lastAcceptedAt: Date | null;
  startedAt: Date | null;
  staleLocationSeconds: number;
  now: Date;
}): boolean {
  if (
    params.orderStatus !== 'OutForDelivery' ||
    !params.assignmentIsActive ||
    params.assignmentStatus !== 'Assigned'
  ) {
    return false;
  }

  const referenceTime = params.lastAcceptedAt ?? params.startedAt;
  if (!referenceTime) {
    return false;
  }

  return params.now.getTime() - referenceTime.getTime() > params.staleLocationSeconds * 1000;
}

export function deriveTrackingConnectionState(params: {
  orderStatus: OrderStatus;
  assignmentStatus: AssignmentStatus | null;
  assignmentIsActive: boolean;
  lastAcceptedAt: Date | null;
  startedAt: Date | null;
  staleLocationSeconds: number;
  now: Date;
}): TrackingConnectionState {
  if (
    params.orderStatus === 'DeliveryFailed' ||
    params.orderStatus === 'Delivered' ||
    params.orderStatus === 'Cancelled' ||
    !params.assignmentIsActive ||
    params.assignmentStatus === 'Failed' ||
    params.assignmentStatus === 'Cancelled' ||
    params.assignmentStatus === 'Completed'
  ) {
    return 'ended';
  }

  if (params.orderStatus !== 'OutForDelivery' || params.assignmentStatus !== 'Assigned') {
    return 'inactive';
  }

  const stale = isTrackingLocationStale(params);
  return stale ? 'stale' : 'active';
}

export interface TrackingOrderAccessContext {
  orderCustomerId: Types.ObjectId | string;
  orderStatus: OrderStatus;
  orderCurrentAssignmentId: Types.ObjectId | string | null;
  orderDeliveryPartnerId: Types.ObjectId | string | null;
  assignment: {
    _id: Types.ObjectId | string;
    status: AssignmentStatus;
    isActive: boolean;
    assignedTo: Types.ObjectId | string | null;
    custodyStatus: CustodyStatus;
  } | null;
}

function idToHex(id: Types.ObjectId | string | null | undefined): string | null {
  if (!id) {
    return null;
  }
  return typeof id === 'string' ? id : id.toHexString();
}

export function evaluateOrderTrackingViewerAccess(params: {
  actorId: string;
  actorRole: UserRole;
  order: TrackingOrderAccessContext;
}): { allowed: true; viewerKind: 'customer' | 'courier' | 'admin' } | { allowed: false } {
  const { actorId, actorRole, order } = params;

  if (actorRole === 'customer') {
    const customerHex = idToHex(order.orderCustomerId);
    if (customerHex !== actorId) {
      return { allowed: false };
    }
    if (order.orderStatus === 'Pending') {
      return { allowed: false };
    }
    return { allowed: true, viewerKind: 'customer' };
  }

  if (actorRole === 'delivery') {
    const currentAssignmentHex = idToHex(order.orderCurrentAssignmentId);
    const assignmentHex = idToHex(order.assignment?._id);
    const assignedToHex = idToHex(order.assignment?.assignedTo);
    const partnerHex = idToHex(order.orderDeliveryPartnerId);

    const isActiveAssignedCourier =
      currentAssignmentHex !== null &&
      assignmentHex === currentAssignmentHex &&
      partnerHex === actorId &&
      assignedToHex === actorId &&
      order.assignment?.isActive === true &&
      order.assignment?.status === 'Assigned' &&
      (order.orderStatus === 'Assigned' ||
        order.orderStatus === 'PickedUp' ||
        order.orderStatus === 'OutForDelivery');

    return isActiveAssignedCourier ? { allowed: true, viewerKind: 'courier' } : { allowed: false };
  }

  if (actorRole === 'admin') {
    const activeOperationalStatuses: readonly OrderStatus[] = [
      'Assigned',
      'PickedUp',
      'OutForDelivery',
      'DeliveryFailed',
    ];
    if (!activeOperationalStatuses.includes(order.orderStatus)) {
      return { allowed: false };
    }
    return { allowed: true, viewerKind: 'admin' };
  }

  return { allowed: false };
}

export interface ReconciledFailureItem {
  productId: string;
  sku: string;
  name: string;
  committedQty: number;
  returnedSellableQty: number;
  damagedQty: number;
  missingQty: number;
  replacementNeededQty: number;
}

export type ReconcileFailureItemsResult =
  | { valid: true; items: ReconciledFailureItem[] }
  | { valid: false; code: 'CUSTODY_MISMATCH'; message: string };

export function reconcileFailureResolutionItems(params: {
  orderItems: ReadonlyArray<{
    productId: Types.ObjectId | string;
    sku: string;
    name: string;
    quantity: number;
  }>;
  inputItems: readonly ResolveFailureItemInput[];
}): ReconcileFailureItemsResult {
  const { orderItems, inputItems } = params;

  if (inputItems.length !== orderItems.length) {
    return {
      valid: false,
      code: 'CUSTODY_MISMATCH',
      message: `Custody resolution must account for every order line product exactly once (expected ${orderItems.length}, received ${inputItems.length}).`,
    };
  }

  const inputByProductId = new Map<string, ResolveFailureItemInput>();
  for (const row of inputItems) {
    if (inputByProductId.has(row.productId)) {
      return {
        valid: false,
        code: 'CUSTODY_MISMATCH',
        message: `Duplicate productId "${row.productId}" in custody resolution items.`,
      };
    }
    inputByProductId.set(row.productId, row);
  }

  const reconciled: ReconciledFailureItem[] = [];
  for (const orderItem of orderItems) {
    const productId = idToHex(orderItem.productId)!;
    const matched = inputByProductId.get(productId);
    if (!matched) {
      return {
        valid: false,
        code: 'CUSTODY_MISMATCH',
        message: `Missing custody disposition quantities for product "${orderItem.name}" (${productId}).`,
      };
    }

    const accountedQty = matched.returnedSellableQty + matched.damagedQty + matched.missingQty;
    if (accountedQty !== orderItem.quantity) {
      return {
        valid: false,
        code: 'CUSTODY_MISMATCH',
        message: `Custody quantity mismatch for "${orderItem.name}": returnedSellable (${matched.returnedSellableQty}) + damaged (${matched.damagedQty}) + missing (${matched.missingQty}) = ${accountedQty}, expected committed quantity ${orderItem.quantity}.`,
      };
    }

    reconciled.push({
      productId,
      sku: orderItem.sku,
      name: orderItem.name,
      committedQty: orderItem.quantity,
      returnedSellableQty: matched.returnedSellableQty,
      damagedQty: matched.damagedQty,
      missingQty: matched.missingQty,
      replacementNeededQty: matched.damagedQty + matched.missingQty,
    });
  }

  return { valid: true, items: reconciled };
}
