import type { mongo } from 'mongoose';
import type { Stage05CollectionName } from '@quickcart/contracts';
import type { MigrationManifestOptions } from './manifest.js';

export interface Stage05IndexDefinition {
  collection: Stage05CollectionName;
  name: string;
  key: Record<string, mongo.IndexDirection>;
  unique?: boolean;
  partialFilterExpression?: Record<string, unknown>;
}

export function getStage05IndexManifest(
  _options: MigrationManifestOptions = {},
): readonly Stage05IndexDefinition[] {
  return [
    // categories (DSS §7)
    {
      collection: 'categories',
      name: 'categories_normalizedName_uq',
      key: { normalizedName: 1 },
      unique: true,
    },
    {
      collection: 'categories',
      name: 'categories_slug_uq',
      key: { slug: 1 },
      unique: true,
    },
    {
      collection: 'categories',
      name: 'categories_active_sortOrder_id_idx',
      key: { isActive: 1, sortOrder: 1, _id: 1 },
    },
    {
      collection: 'categories',
      name: 'categories_sortOrder_id_idx',
      key: { sortOrder: 1, _id: 1 },
    },

    // groceryitems (DSS §7 & §21)
    {
      collection: 'groceryitems',
      name: 'groceryitems_normalizedSku_uq',
      key: { normalizedSku: 1 },
      unique: true,
    },
    {
      collection: 'groceryitems',
      name: 'groceryitems_browse_cat_created_idx',
      key: { isActive: 1, isSellable: 1, categoryId: 1, createdAt: -1, _id: -1 },
    },
    {
      collection: 'groceryitems',
      name: 'groceryitems_browse_created_idx',
      key: { isActive: 1, isSellable: 1, createdAt: -1, _id: -1 },
    },
    {
      collection: 'groceryitems',
      name: 'groceryitems_browse_name_idx',
      key: { isActive: 1, isSellable: 1, name: 1, _id: 1 },
    },
    {
      collection: 'groceryitems',
      name: 'groceryitems_browse_price_idx',
      key: { isActive: 1, isSellable: 1, priceMinor: 1, _id: 1 },
    },
    {
      collection: 'groceryitems',
      name: 'groceryitems_admin_created_idx',
      key: { createdAt: -1, _id: -1 },
    },
    {
      collection: 'groceryitems',
      name: 'groceryitems_category_active_idx',
      key: { categoryId: 1, isActive: 1 },
    },
    {
      collection: 'groceryitems',
      name: 'groceryitems_onHand_id_idx',
      key: { onHand: 1, _id: 1 },
    },
    {
      collection: 'groceryitems',
      name: 'groceryitems_text_search_idx',
      key: { name: 'text', description: 'text' },
    },

    // inventorymovements (DSS §8)
    {
      collection: 'inventorymovements',
      name: 'inventorymovements_operationKey_uq',
      key: { operationKey: 1 },
      unique: true,
    },
    {
      collection: 'inventorymovements',
      name: 'inventorymovements_product_occurred_id_idx',
      key: { productId: 1, occurredAt: -1, _id: -1 },
    },
    {
      collection: 'inventorymovements',
      name: 'inventorymovements_order_occurred_idx',
      key: { orderId: 1, occurredAt: 1 },
    },
    {
      collection: 'inventorymovements',
      name: 'inventorymovements_occurred_id_idx',
      key: { occurredAt: -1, _id: -1 },
    },
    {
      collection: 'inventorymovements',
      name: 'inventorymovements_type_occurred_id_idx',
      key: { type: 1, occurredAt: -1, _id: -1 },
    },
  ];
}
