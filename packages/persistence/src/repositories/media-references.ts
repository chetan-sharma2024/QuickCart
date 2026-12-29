import { GroceryItemModel } from '../models/GroceryItemModel.js';
import { UserModel } from '../models/UserModel.js';

export interface MediaReferenceCheckResult {
  referenced: boolean;
  source?: 'user' | 'groceryitem' | 'order' | 'refundrequest';
}

/**
 * Checks whether a Cloudinary `publicId` is still referenced by any user avatar,
 * active or archived grocery item, historical order item snapshot, or refund request evidence.
 * Fails closed by propagating DB errors so MediaCleanup jobs retry safely.
 */
export async function checkMediaPublicIdReferences(
  publicId: string,
): Promise<MediaReferenceCheckResult> {
  const trimmed = publicId.trim();
  if (!trimmed) {
    return { referenced: false };
  }

  const userHit = await UserModel.findOne({ avatarPublicId: trimmed }, { _id: 1 }).lean().exec();
  if (userHit) {
    return { referenced: true, source: 'user' };
  }

  const productHit = await GroceryItemModel.findOne({ imagePublicId: trimmed }, { _id: 1 })
    .lean()
    .exec();
  if (productHit) {
    return { referenced: true, source: 'groceryitem' };
  }

  const db = GroceryItemModel.db?.db;
  if (db) {
    const existingOrders = await db
      .listCollections({ name: 'orders' }, { nameOnly: true })
      .toArray();
    if (existingOrders.length > 0) {
      const orderHit = await db
        .collection('orders')
        .findOne({ 'items.imagePublicId': trimmed }, { projection: { _id: 1 } });
      if (orderHit) {
        return { referenced: true, source: 'order' };
      }
    }

    const existingRefundRequests = await db
      .listCollections({ name: 'refundrequests' }, { nameOnly: true })
      .toArray();
    if (existingRefundRequests.length > 0) {
      const evidenceHit = await db
        .collection('refundrequests')
        .findOne({ 'evidenceImages.imagePublicId': trimmed }, { projection: { _id: 1 } });
      if (evidenceHit) {
        return { referenced: true, source: 'refundrequest' };
      }
    }
  }

  return { referenced: false };
}
