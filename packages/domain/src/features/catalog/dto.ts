import {
  AdminCategorySchema,
  AdminProductSchema,
  InventoryMovementDtoSchema,
  PublicCategorySchema,
  PublicProductSchema,
  type AdminCategoryDto,
  type AdminProductDto,
  type InventoryMovementDto,
  type PublicCategoryDto,
  type PublicProductDto,
} from '@quickcart/contracts';
import type {
  CategoryRecord,
  GroceryItemRecord,
  InventoryMovementRecord,
} from '@quickcart/persistence';
import { evaluateProductOfferPrice } from '../offers/rules.js';
import { computeAvailableStock, deriveIsLowStock, deriveStockStatus } from './rules.js';

export function toPublicCategoryDto(record: CategoryRecord): PublicCategoryDto {
  return PublicCategorySchema.parse({
    id: record._id.toHexString(),
    name: record.name,
    slug: record.slug,
    ...(record.description !== undefined && record.description.length > 0
      ? { description: record.description }
      : {}),
    sortOrder: record.sortOrder,
  });
}

export function toAdminCategoryDto(record: CategoryRecord): AdminCategoryDto {
  return AdminCategorySchema.parse({
    id: record._id.toHexString(),
    name: record.name,
    slug: record.slug,
    ...(record.description !== undefined && record.description.length > 0
      ? { description: record.description }
      : {}),
    sortOrder: record.sortOrder,
    isActive: record.isActive,
    archivedAt: record.archivedAt ? record.archivedAt.toISOString() : null,
    version: record.version,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  });
}

export function toPublicProductDto(
  item: GroceryItemRecord,
  category: CategoryRecord,
  currency: string,
  now: Date = new Date(),
): PublicProductDto {
  const available = computeAvailableStock(item.onHand, item.reserved);
  const stockStatus = deriveStockStatus(available, item.isActive, item.isSellable);
  const offerEval = evaluateProductOfferPrice(item.priceMinor, item.offer, currency, now);
  return PublicProductSchema.parse({
    id: item._id.toHexString(),
    sku: item.sku,
    name: item.name,
    ...(item.description !== undefined && item.description.length > 0
      ? { description: item.description }
      : {}),
    categoryId: category._id.toHexString(),
    categoryName: category.name,
    categorySlug: category.slug,
    unit: item.unit,
    priceMinor: item.priceMinor,
    effectivePriceMinor: offerEval.effectiveUnitPriceMinor,
    productDiscountMinor: offerEval.unitDiscountMinor,
    discountBadge: offerEval.badgeText,
    hasOffer: offerEval.hasActiveOffer,
    offer:
      item.offer && offerEval.hasActiveOffer
        ? {
            isActive: item.offer.isActive,
            discountType: item.offer.discountType,
            discountValue: Math.max(1, item.offer.discountValue),
            salePriceMinor: item.offer.salePriceMinor ?? null,
            label: item.offer.label ?? null,
            startDate: item.offer.startDate ? item.offer.startDate.toISOString() : null,
            endDate: item.offer.endDate ? item.offer.endDate.toISOString() : null,
          }
        : null,
    currency,
    stockStatus,
    inStock: stockStatus === 'in_stock',
    imageUrl: item.imageUrl,
  });
}

export function toAdminProductDto(
  item: GroceryItemRecord,
  category: Pick<CategoryRecord, '_id' | 'name' | 'slug'> | null,
  currency: string,
  now: Date = new Date(),
): AdminProductDto {
  const available = computeAvailableStock(item.onHand, item.reserved);
  const stockStatus = deriveStockStatus(available, item.isActive, item.isSellable);
  const offerEval = evaluateProductOfferPrice(item.priceMinor, item.offer, currency, now);
  return AdminProductSchema.parse({
    id: item._id.toHexString(),
    sku: item.sku,
    name: item.name,
    ...(item.description !== undefined && item.description.length > 0
      ? { description: item.description }
      : {}),
    categoryId: item.categoryId.toHexString(),
    categoryName: category?.name ?? 'Unknown category',
    categorySlug: category?.slug ?? 'uncategorized',
    unit: item.unit,
    priceMinor: item.priceMinor,
    effectivePriceMinor: offerEval.effectiveUnitPriceMinor,
    discountBadge: offerEval.badgeText,
    offer: item.offer
      ? {
          isActive: item.offer.isActive,
          discountType: item.offer.discountType,
          discountValue: Math.max(1, item.offer.discountValue || 1),
          salePriceMinor: item.offer.salePriceMinor ?? null,
          label: item.offer.label ?? null,
          startDate: item.offer.startDate ? item.offer.startDate.toISOString() : null,
          endDate: item.offer.endDate ? item.offer.endDate.toISOString() : null,
        }
      : null,
    currency,
    onHand: item.onHand,
    reserved: item.reserved,
    available,
    lowStockThreshold: item.lowStockThreshold,
    isLowStock: deriveIsLowStock(available, item.lowStockThreshold),
    stockStatus,
    isActive: item.isActive,
    isSellable: item.isSellable,
    imageUrl: item.imageUrl,
    archivedAt: item.archivedAt ? item.archivedAt.toISOString() : null,
    version: item.version,
    createdAt: item.createdAt.toISOString(),
    updatedAt: item.updatedAt.toISOString(),
  });
}

export function toInventoryMovementDto(
  record: InventoryMovementRecord,
  extras?: {
    productName?: string;
    productSku?: string;
    actorName?: string;
  },
): InventoryMovementDto {
  return InventoryMovementDtoSchema.parse({
    id: record._id.toHexString(),
    productId: record.productId.toHexString(),
    ...(extras?.productName ? { productName: extras.productName } : {}),
    ...(extras?.productSku ? { productSku: extras.productSku } : {}),
    orderId: record.orderId ? record.orderId.toHexString() : null,
    reservationId: record.reservationId ? record.reservationId.toHexString() : null,
    type: record.type,
    onHandDelta: record.onHandDelta,
    reservedDelta: record.reservedDelta,
    onHandAfter: record.onHandAfter,
    reservedAfter: record.reservedAfter,
    operationKey: record.operationKey,
    actorType: record.actorType,
    actorId: record.actorId ? record.actorId.toHexString() : null,
    ...(extras?.actorName ? { actorName: extras.actorName } : {}),
    reason: record.reason,
    occurredAt: record.occurredAt.toISOString(),
  });
}
