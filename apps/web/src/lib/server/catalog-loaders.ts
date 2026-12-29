import 'server-only';
import {
  MEDIA_ALLOWED_MIME_TYPES,
  resolveCorrelationId,
  type AdminCategoryDto,
  type AdminProductDto,
  type InventoryMovementDto,
  type MediaAllowedMimeType,
  type PaginationMeta,
  type PublicCategoryDto,
  type PublicProductDto,
} from '@quickcart/contracts';
import {
  CatalogDomainError,
  getAdminProductById,
  getOptionalPublicStoreStatus,
  getPublicProductById,
  listAdminCategoriesForAdmin,
  listAdminInventory,
  listAdminProducts,
  listInventoryHistory,
  listPublicCategories,
  listPublicProducts,
  resolveStoreDisplayConfig,
} from '@quickcart/domain';
import { isCloudinaryConfigured } from '@quickcart/integrations';
import {
  buildCloudinaryMediaConfig,
  ensureIdentityDbAndContext,
  getWebRuntimeEnv,
} from './identity-context';

export interface MediaUploadPolicy {
  configured: boolean;
  maxUploadBytes: number;
  allowedMimeTypes: readonly MediaAllowedMimeType[];
}

export interface StoreDisplayConfig {
  currency: string;
  timeZone: string;
}

export function getMediaUploadPolicy(): MediaUploadPolicy {
  const env = getWebRuntimeEnv();
  return {
    configured: isCloudinaryConfigured(buildCloudinaryMediaConfig(env)),
    maxUploadBytes: env.MEDIA_MAX_UPLOAD_BYTES,
    allowedMimeTypes: MEDIA_ALLOWED_MIME_TYPES,
  };
}

export async function loadStoreDisplayConfigSafe(): Promise<StoreDisplayConfig> {
  try {
    await ensureIdentityDbAndContext(resolveCorrelationId(undefined));
    return await resolveStoreDisplayConfig();
  } catch {
    return {
      currency: 'INR',
      timeZone: 'Asia/Kolkata',
    };
  }
}

export type PublicCatalogHomeLoadResult =
  | {
      kind: 'ok';
      categories: PublicCategoryDto[];
      products: PublicProductDto[];
      meta: PaginationMeta;
      currency: string;
      timeZone: string;
    }
  | {
      kind: 'unavailable';
      categories: [];
      products: [];
      currency: string;
      timeZone: string;
    };

export async function loadPublicCatalogHomeData(): Promise<PublicCatalogHomeLoadResult> {
  try {
    await ensureIdentityDbAndContext(resolveCorrelationId(undefined));
    const [categories, productResult, storeStatus, display] = await Promise.all([
      listPublicCategories(),
      listPublicProducts({ limit: 12 }),
      getOptionalPublicStoreStatus({ now: new Date() }),
      resolveStoreDisplayConfig(),
    ]);

    return {
      kind: 'ok',
      categories,
      products: productResult.items,
      meta: productResult.meta,
      currency: storeStatus.settings?.currency ?? display.currency,
      timeZone: storeStatus.settings?.timeZone ?? display.timeZone,
    };
  } catch {
    return {
      kind: 'unavailable',
      categories: [],
      products: [],
      currency: 'INR',
      timeZone: 'Asia/Kolkata',
    };
  }
}

export type PublicCatalogBrowseLoadResult =
  | {
      kind: 'ok';
      categories: PublicCategoryDto[];
      products: PublicProductDto[];
      meta: PaginationMeta;
      resolvedCategorySlug: string;
      resolvedCategoryId: string;
      currency: string;
      timeZone: string;
    }
  | {
      kind: 'unavailable';
      categories: [];
      products: [];
      resolvedCategorySlug: string;
      resolvedCategoryId: string;
      currency: string;
      timeZone: string;
    };

export async function loadPublicCatalogBrowseData(rawQuery: {
  q?: string;
  category?: string;
  categoryId?: string;
  sort?: string;
  inStock?: string;
  inStockOnly?: string;
  cursor?: string;
}): Promise<PublicCatalogBrowseLoadResult> {
  try {
    await ensureIdentityDbAndContext(resolveCorrelationId(undefined));
    const [categories, display] = await Promise.all([
      listPublicCategories(),
      resolveStoreDisplayConfig(),
    ]);

    const categoryParam = rawQuery.categoryId ?? rawQuery.category ?? '';
    let matchedCategory: PublicCategoryDto | undefined;
    if (categoryParam && categoryParam !== 'all') {
      matchedCategory = categories.find(
        (cat) => cat.id === categoryParam || cat.slug === categoryParam,
      );
    }

    const queryObject: Record<string, unknown> = {
      limit: 20,
      ...(rawQuery.q ? { q: rawQuery.q } : {}),
      ...(rawQuery.sort ? { sort: rawQuery.sort } : {}),
      ...(rawQuery.inStock ? { inStock: rawQuery.inStock } : {}),
      ...(rawQuery.inStockOnly ? { inStockOnly: rawQuery.inStockOnly } : {}),
      ...(rawQuery.cursor ? { cursor: rawQuery.cursor } : {}),
      ...(matchedCategory
        ? { categoryId: matchedCategory.id }
        : categoryParam && categoryParam !== 'all'
          ? { category: categoryParam }
          : {}),
    };

    const productResult = await listPublicProducts(queryObject);

    return {
      kind: 'ok',
      categories,
      products: productResult.items,
      meta: productResult.meta,
      resolvedCategorySlug:
        matchedCategory?.slug ?? (categoryParam && categoryParam !== 'all' ? categoryParam : ''),
      resolvedCategoryId: matchedCategory?.id ?? '',
      currency: display.currency,
      timeZone: display.timeZone,
    };
  } catch {
    return {
      kind: 'unavailable',
      categories: [],
      products: [],
      resolvedCategorySlug: rawQuery.category ?? '',
      resolvedCategoryId: rawQuery.categoryId ?? '',
      currency: 'INR',
      timeZone: 'Asia/Kolkata',
    };
  }
}

export type PublicProductDetailLoadResult =
  | {
      kind: 'ok';
      product: PublicProductDto;
      currency: string;
      timeZone: string;
    }
  | {
      kind: 'not_found';
    }
  | {
      kind: 'unavailable';
    };

export async function loadPublicProductDetailSafe(
  productId: string,
): Promise<PublicProductDetailLoadResult> {
  try {
    await ensureIdentityDbAndContext(resolveCorrelationId(undefined));
    const [product, display] = await Promise.all([
      getPublicProductById(productId),
      resolveStoreDisplayConfig(),
    ]);
    return {
      kind: 'ok',
      product,
      currency: display.currency,
      timeZone: display.timeZone,
    };
  } catch (error: unknown) {
    if (error instanceof CatalogDomainError && error.code === 'NOT_FOUND') {
      return { kind: 'not_found' };
    }
    return { kind: 'unavailable' };
  }
}

export async function loadAdminCategoriesPageData(
  actorId: string,
  rawQuery: Record<string, unknown>,
): Promise<
  | { kind: 'ok'; items: AdminCategoryDto[]; meta: PaginationMeta }
  | { kind: 'unavailable'; message: string }
> {
  try {
    await ensureIdentityDbAndContext(resolveCorrelationId(undefined));
    const page = await listAdminCategoriesForAdmin(actorId, rawQuery);
    return {
      kind: 'ok',
      items: page.items,
      meta: page.meta,
    };
  } catch {
    return {
      kind: 'unavailable',
      message: 'Categories could not be loaded from the database right now.',
    };
  }
}

export async function loadAdminProductsPageData(
  actorId: string,
  rawQuery: Record<string, unknown>,
): Promise<
  | {
      kind: 'ok';
      items: AdminProductDto[];
      meta: PaginationMeta;
      categories: AdminCategoryDto[];
      display: StoreDisplayConfig;
    }
  | { kind: 'unavailable'; message: string }
> {
  try {
    await ensureIdentityDbAndContext(resolveCorrelationId(undefined));
    const [productsPage, categoriesPage, display] = await Promise.all([
      listAdminProducts(actorId, rawQuery),
      listAdminCategoriesForAdmin(actorId, { limit: 100 }),
      resolveStoreDisplayConfig(),
    ]);
    return {
      kind: 'ok',
      items: productsPage.items,
      meta: productsPage.meta,
      categories: categoriesPage.items,
      display,
    };
  } catch {
    return {
      kind: 'unavailable',
      message: 'Product catalog could not be loaded from the database right now.',
    };
  }
}

export async function loadAdminProductFormData(
  actorId: string,
  productId?: string,
): Promise<
  | {
      kind: 'ok';
      product: AdminProductDto | null;
      categories: AdminCategoryDto[];
      display: StoreDisplayConfig;
      uploadPolicy: MediaUploadPolicy;
    }
  | { kind: 'not_found'; message: string }
  | { kind: 'unavailable'; message: string }
> {
  try {
    await ensureIdentityDbAndContext(resolveCorrelationId(undefined));
    const uploadPolicy = getMediaUploadPolicy();
    const [categoriesPage, display, product] = await Promise.all([
      listAdminCategoriesForAdmin(actorId, { limit: 100 }),
      resolveStoreDisplayConfig(),
      productId ? getAdminProductById(actorId, productId) : Promise.resolve(null),
    ]);

    return {
      kind: 'ok',
      product,
      categories: categoriesPage.items,
      display,
      uploadPolicy,
    };
  } catch (error: unknown) {
    if (error instanceof CatalogDomainError && error.code === 'NOT_FOUND') {
      return {
        kind: 'not_found',
        message: 'The requested product was not found.',
      };
    }
    return {
      kind: 'unavailable',
      message: 'Product form data could not be loaded right now.',
    };
  }
}

export async function loadAdminInventoryPageData(
  actorId: string,
  rawQuery: Record<string, unknown>,
): Promise<
  | {
      kind: 'ok';
      items: AdminProductDto[];
      meta: PaginationMeta;
      categories: AdminCategoryDto[];
      display: StoreDisplayConfig;
    }
  | { kind: 'unavailable'; message: string }
> {
  try {
    await ensureIdentityDbAndContext(resolveCorrelationId(undefined));
    const [inventoryPage, categoriesPage, display] = await Promise.all([
      listAdminInventory(actorId, rawQuery),
      listAdminCategoriesForAdmin(actorId, { limit: 100 }),
      resolveStoreDisplayConfig(),
    ]);
    return {
      kind: 'ok',
      items: inventoryPage.items,
      meta: inventoryPage.meta,
      categories: categoriesPage.items,
      display,
    };
  } catch {
    return {
      kind: 'unavailable',
      message: 'Inventory records could not be loaded from the database right now.',
    };
  }
}

export async function loadAdminInventoryAdjustmentFormData(
  actorId: string,
  preselectedProductId?: string,
): Promise<
  | {
      kind: 'ok';
      products: AdminProductDto[];
      selectedProduct: AdminProductDto | null;
      display: StoreDisplayConfig;
    }
  | { kind: 'unavailable'; message: string }
> {
  try {
    await ensureIdentityDbAndContext(resolveCorrelationId(undefined));
    const [inventoryPage, display] = await Promise.all([
      listAdminInventory(actorId, { limit: 100 }),
      resolveStoreDisplayConfig(),
    ]);

    let products = inventoryPage.items;
    let selectedProduct: AdminProductDto | null = null;

    if (preselectedProductId) {
      selectedProduct = products.find((item) => item.id === preselectedProductId) ?? null;
      if (!selectedProduct) {
        try {
          selectedProduct = await getAdminProductById(actorId, preselectedProductId);
          products = [selectedProduct, ...products];
        } catch {
          selectedProduct = null;
        }
      }
    }

    return {
      kind: 'ok',
      products,
      selectedProduct,
      display,
    };
  } catch {
    return {
      kind: 'unavailable',
      message: 'Stock adjustment form data could not be loaded right now.',
    };
  }
}

export async function loadAdminInventoryHistoryPageData(
  actorId: string,
  rawQuery: Record<string, unknown>,
): Promise<
  | {
      kind: 'ok';
      items: InventoryMovementDto[];
      meta: PaginationMeta;
      products: AdminProductDto[];
      display: StoreDisplayConfig;
    }
  | { kind: 'unavailable'; message: string }
> {
  try {
    await ensureIdentityDbAndContext(resolveCorrelationId(undefined));
    const [historyPage, productsPage, display] = await Promise.all([
      listInventoryHistory(actorId, rawQuery),
      listAdminProducts(actorId, { limit: 100 }),
      resolveStoreDisplayConfig(),
    ]);
    return {
      kind: 'ok',
      items: historyPage.items,
      meta: historyPage.meta,
      products: productsPage.items,
      display,
    };
  } catch {
    return {
      kind: 'unavailable',
      message: 'Inventory movement history could not be loaded right now.',
    };
  }
}
