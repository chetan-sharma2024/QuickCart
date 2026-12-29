import mongoose, { Schema, type HydratedDocument, type Model, type Types } from 'mongoose';
import { normalizeCategoryKey, normalizeSlug } from '@quickcart/contracts';
import { ROOT_SCHEMA_OPTIONS } from '../options.js';

const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export interface CategoryAttrs {
  name: string;
  normalizedName: string;
  slug: string;
  description?: string;
  sortOrder: number;
  isActive: boolean;
  archivedAt: Date | null;
  createdBy: Types.ObjectId;
  updatedBy: Types.ObjectId;
  version: number;
  guardCounter: number;
  createdAt?: Date;
  updatedAt?: Date;
}

export type CategoryDocument = HydratedDocument<CategoryAttrs>;

export const CategorySchema = new Schema<CategoryAttrs>(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 80,
    },
    normalizedName: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      minlength: 2,
      maxlength: 80,
    },
    slug: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      minlength: 1,
      maxlength: 100,
      validate: {
        validator: (value: string) => SLUG_REGEX.test(value),
        message: 'Category slug must contain lowercase letters, numbers, and single hyphens only',
      },
    },
    description: {
      type: String,
      trim: true,
      maxlength: 500,
    },
    sortOrder: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      max: 100_000,
      validate: {
        validator: Number.isSafeInteger,
        message: 'sortOrder must be a non-negative safe integer',
      },
    },
    isActive: {
      type: Boolean,
      required: true,
      default: true,
    },
    archivedAt: {
      type: Date,
      default: null,
    },
    createdBy: {
      type: Schema.Types.ObjectId,
      required: true,
    },
    updatedBy: {
      type: Schema.Types.ObjectId,
      required: true,
    },
    version: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      validate: {
        validator: Number.isSafeInteger,
        message: 'version must be a non-negative safe integer',
      },
    },
    guardCounter: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      validate: {
        validator: Number.isSafeInteger,
        message: 'guardCounter must be a non-negative safe integer',
      },
    },
  },
  {
    ...ROOT_SCHEMA_OPTIONS,
    collection: 'categories',
  },
);

CategorySchema.pre('validate', function () {
  if (this.name) {
    const expectedNormalized = normalizeCategoryKey(this.name);
    if (!this.normalizedName) {
      this.normalizedName = expectedNormalized;
    } else if (this.normalizedName !== expectedNormalized) {
      this.invalidate('normalizedName', 'normalizedName must match canonical category key');
    }
  }

  if (this.slug) {
    const normalized = normalizeSlug(this.slug);
    if (this.slug !== normalized) {
      this.invalidate('slug', 'slug must match normalized lowercase slug format');
    }
  }

  if (!this.isActive && this.archivedAt === null) {
    this.invalidate('archivedAt', 'archivedAt is required when category is inactive');
  }
});

CategorySchema.index({ normalizedName: 1 }, { name: 'categories_normalizedName_uq', unique: true });
CategorySchema.index({ slug: 1 }, { name: 'categories_slug_uq', unique: true });
CategorySchema.index(
  { isActive: 1, sortOrder: 1, _id: 1 },
  { name: 'categories_active_sortOrder_id_idx' },
);
CategorySchema.index({ sortOrder: 1, _id: 1 }, { name: 'categories_sortOrder_id_idx' });

export const CategoryModel: Model<CategoryAttrs> =
  (mongoose.models['Category'] as Model<CategoryAttrs> | undefined) ??
  mongoose.model<CategoryAttrs>('Category', CategorySchema, 'categories');
