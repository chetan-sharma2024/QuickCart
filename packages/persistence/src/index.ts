export {
  DEFAULT_MONGO_CONNECT_OPTIONS,
  ROOT_SCHEMA_OPTIONS,
  SUBDOCUMENT_SCHEMA_OPTIONS,
} from './options.js';

export {
  assertReplicaSetTopology,
  classifyMongoTopology,
  connectToDatabase,
  disconnectFromDatabase,
  getConnectedMongooseConnection,
  probeDatabaseReadiness,
  UnsupportedTopologyError,
  type DatabaseReadinessReason,
  type DatabaseReadinessResult,
  type MongoConnectInputOptions,
  type MongoTopologyKind,
} from './connection.js';

export {
  isMongoDuplicateKeyError,
  isTransientTransactionError,
  withTransaction,
  type PersistenceSession,
  type WithTransactionOptions,
} from './transactions.js';

export { computeBoundedBackoffDelayMs, sanitizeSafeErrorCode } from './backoff.js';

export {
  StoreSettingsModel,
  StoreSettingsSchema,
  type BusinessHoursSlotRecord,
  type GeoPointRecord,
  type StoreSettingsAttrs,
  type StoreSettingsDocument,
} from './models/StoreSettingsModel.js';

export { UserModel, UserSchema, type UserAttrs, type UserDocument } from './models/UserModel.js';

export {
  AccountLinkModel,
  AccountLinkSchema,
  type AccountLinkAttrs,
  type AccountLinkDocument,
} from './models/AccountLinkModel.js';

export {
  AccountTokenModel,
  AccountTokenSchema,
  type AccountTokenAttrs,
  type AccountTokenDocument,
} from './models/AccountTokenModel.js';

export {
  UserSessionModel,
  UserSessionSchema,
  type UserSessionAttrs,
  type UserSessionDocument,
} from './models/UserSessionModel.js';

export {
  NotificationModel,
  NotificationSchema,
  type NotificationAttrs,
  type NotificationDocument,
} from './models/NotificationModel.js';

export {
  EventOutboxModel,
  EventOutboxSchema,
  type EventAudienceRecord,
  type EventOutboxAttrs,
  type EventOutboxDocument,
} from './models/EventOutboxModel.js';

export {
  AuditLogModel,
  AuditLogSchema,
  type AuditLogAttrs,
  type AuditLogDocument,
} from './models/AuditLogModel.js';

export {
  OperationJobModel,
  OperationJobSchema,
  type OperationJobAttrs,
  type OperationJobDocument,
} from './models/OperationJobModel.js';

export {
  CategoryModel,
  CategorySchema,
  type CategoryAttrs,
  type CategoryDocument,
} from './models/CategoryModel.js';

export {
  GroceryItemModel,
  GroceryItemSchema,
  type GroceryItemAttrs,
  type GroceryItemDocument,
  type GroceryItemOfferRecord,
} from './models/GroceryItemModel.js';

export {
  CouponModel,
  CouponSchema,
  type CouponAttrs,
  type CouponDocument,
  type CouponUserUsageRecord,
} from './models/CouponModel.js';

export {
  GlobalCampaignModel,
  GlobalCampaignSchema,
  type GlobalCampaignAttrs,
  type GlobalCampaignDocument,
} from './models/GlobalCampaignModel.js';

export {
  InventoryMovementModel,
  InventoryMovementSchema,
  type InventoryMovementAttrs,
  type InventoryMovementDocument,
} from './models/InventoryMovementModel.js';

export {
  OrderModel,
  OrderSchema,
  type OrderAttrs,
  type OrderDeliveryAddressRecord,
  type OrderDocument,
  type OrderGeoPointRecord,
  type OrderItemSnapshotRecord,
  type OrderPricingRecord,
  type OrderServiceabilityRecord,
} from './models/OrderModel.js';

export {
  OrderStatusHistoryModel,
  OrderStatusHistorySchema,
  type OrderStatusHistoryAttrs,
  type OrderStatusHistoryDocument,
} from './models/OrderStatusHistoryModel.js';

export {
  InventoryReservationModel,
  InventoryReservationSchema,
  type InventoryReservationAttrs,
  type InventoryReservationDocument,
  type InventoryReservationItemRecord,
} from './models/InventoryReservationModel.js';

export {
  PaymentAttemptModel,
  PaymentAttemptSchema,
  type PaymentAttemptAttrs,
  type PaymentAttemptDocument,
} from './models/PaymentAttemptModel.js';

export {
  RefundModel,
  RefundSchema,
  type PriorRefundOperationRecord,
  type RefundAttrs,
  type RefundDocument,
} from './models/RefundModel.js';

export {
  RefundRequestModel,
  RefundRequestSchema,
  type RefundEvidenceImageRecord,
  type RefundRequestAttrs,
  type RefundRequestDocument,
  type RefundRequestItemRecord,
} from './models/RefundRequestModel.js';

export {
  WebhookEventModel,
  WebhookEventSchema,
  type WebhookEventAttrs,
  type WebhookEventDocument,
} from './models/WebhookEventModel.js';

export {
  DeliveryAssignmentModel,
  DeliveryAssignmentSchema,
  type AssignmentLatestLocationRecord,
  type AssignmentReturnResolutionItemRecord,
  type AssignmentReturnResolutionRecord,
  type DeliveryAssignmentAttrs,
  type DeliveryAssignmentDocument,
} from './models/DeliveryAssignmentModel.js';

export {
  DeliveryOtpModel,
  DeliveryOtpSchema,
  type DeliveryOtpAttrs,
  type DeliveryOtpDocument,
} from './models/DeliveryOtpModel.js';

export {
  AssignmentDeclineModel,
  AssignmentDeclineSchema,
  type AssignmentDeclineAttrs,
  type AssignmentDeclineDocument,
} from './models/AssignmentDeclineModel.js';

export {
  ChatMessageModel,
  ChatMessageSchema,
  type ChatMessageAttrs,
  type ChatMessageDocument,
} from './models/ChatMessageModel.js';

export {
  ChatReadStateModel,
  ChatReadStateSchema,
  type ChatReadStateAttrs,
  type ChatReadStateDocument,
} from './models/ChatReadStateModel.js';

export {
  getStage02IndexManifest,
  type MigrationManifestOptions,
  type Stage02IndexDefinition,
} from './migrations/manifest.js';

export {
  getStage03IndexManifest,
  type Stage03IndexDefinition,
} from './migrations/stage03-manifest.js';

export {
  getStage05IndexManifest,
  type Stage05IndexDefinition,
} from './migrations/stage05-manifest.js';

export {
  getStage07IndexManifest,
  type Stage07IndexDefinition,
} from './migrations/stage07-manifest.js';

export {
  getStage08IndexManifest,
  type Stage08IndexDefinition,
  type Stage08ManagedCollectionName,
} from './migrations/stage08-manifest.js';

export {
  getStage09IndexManifest,
  type Stage09IndexDefinition,
  type Stage09ManagedCollectionName,
} from './migrations/stage09-manifest.js';

export {
  getStage11IndexManifest,
  type Stage11IndexDefinition,
} from './migrations/stage11-manifest.js';

export {
  getStage12IndexManifest,
  type Stage12IndexDefinition,
  type Stage12ManagedCollectionName,
} from './migrations/stage12-manifest.js';

export {
  getStage13IndexManifest,
  type Stage13IndexDefinition,
} from './migrations/stage13-manifest.js';

export {
  getStage15IndexManifest,
  type Stage15IndexDefinition,
  type Stage15ManagedCollectionName,
} from './migrations/stage15-manifest.js';

export {
  getStage16IndexManifest,
  type Stage16IndexDefinition,
  type Stage16ManagedCollectionName,
} from './migrations/stage16-manifest.js';

export {
  isMatchingIndexDefinition,
  MigrationConflictError,
  runAllMigrations,
  runStage02Migrations,
  runStage03Migrations,
  runStage05Migrations,
  runStage07Migrations,
  runStage08Migrations,
  runStage09Migrations,
  runStage11Migrations,
  runStage12Migrations,
  runStage13Migrations,
  runStage15Migrations,
  runStage16Migrations,
  type IndexMigrationAction,
  type IndexMigrationRecord,
  type MigrationConflictReason,
  type MigrationRunReport,
} from './migrations/runner.js';

export {
  assertSafeDevelopmentSeedEnvironment,
  seedDevelopmentStoreSettings,
  SeedEnvironmentRejectedError,
  type DevelopmentSeedResult,
} from './seed.js';

export {
  bumpAdminGuardVersion,
  getStoreSettings,
  getStoreSettingsLean,
  inspectStoreActivityLocks,
  updateStoreSettingsWithExpectedVersion,
  type StoreActivityLockStatus,
  type UpdateStoreSettingsVersionedInput,
  type UpdateStoreSettingsVersionedResult,
} from './repositories/store-settings.js';

export {
  countActiveAdmins,
  createUserDocument,
  escapeRegexLiteral,
  findActiveAdminUserIds,
  findUserByEmailWithPasswordHash,
  findUserByIdLean,
  findUserByIdWithPasswordHash,
  findUserByNormalizedEmailLean,
  findUserIdsMatchingOrderSearch,
  findUsersByIdsMap,
  isUserOnline,
  listUsersForAdmin,
  touchUserLastSeenThrottled,
  type AdminUsersCursorPosition,
  type ListAdminUsersInput,
  type ListAdminUsersResult,
  type UserAuthSecretRecord,
  type UserRecord,
} from './repositories/users.js';

export {
  createCategoryDocument,
  findCategoriesByIdsMap,
  findCategoryByIdLean,
  findCategoryBySlugOrIdLean,
  findCategoryIdsMatchingQuery,
  listAdminCategories,
  listPublicActiveCategories,
  touchActiveCategoryGuard,
  updateCategoryWithExpectedVersion,
  type CategoryCursorPosition,
  type CategoryRecord,
  type ListAdminCategoriesInput,
  type ListAdminCategoriesResult,
  type UpdateCategoryVersionedResult,
} from './repositories/categories.js';

export {
  adjustGroceryItemOnHandAtomic,
  commitGroceryItemReservedAtomic,
  countActiveGroceryItemsInCategory,
  createGroceryItemDocument,
  deductUnreservedGroceryOnHandAtomic,
  findGroceryItemByIdLean,
  findGroceryItemsByIdsMap,
  listAdminGroceryItems,
  listPublicGroceryItems,
  releaseGroceryItemReservedAtomic,
  reserveGroceryItemStockAtomic,
  returnGroceryItemOnHandAtomic,
  updateGroceryItemWithExpectedVersion,
  type AdjustGroceryStockResult,
  type CommitGroceryStockResult,
  type DeductUnreservedStockResult,
  type GroceryCursorPosition,
  type GroceryItemRecord,
  type ListAdminGroceryItemsInput,
  type ListGroceryItemsResult,
  type ListPublicGroceryItemsInput,
  type ReleaseGroceryStockResult,
  type ReserveGroceryStockResult,
  type ReturnGroceryStockResult,
  type UpdateGroceryItemVersionedResult,
} from './repositories/grocery-items.js';

export {
  appendOrderStatusHistory,
  cancelOrderAtomic,
  cancelPendingOrderOnExpiryAtomic,
  confirmCodOrderAtomic,
  createInventoryReservationDocument,
  createOrderDocument,
  createPaymentAttemptDocument,
  expirePendingPaymentAttemptAtomic,
  findInventoryReservationByOrderId,
  findLatestPaymentAttemptForOrder,
  findOrderByCustomerAndIdempotencyKey,
  findOrderByIdForCustomerLean,
  findOrderByIdLean,
  listAdminOrders,
  listCustomerOrders,
  listDueActiveReservations,
  listOrderStatusHistoryForOrder,
  releaseActiveReservationAtomic,
  releaseActiveReservationOnCancelAtomic,
  transitionOrderPreparationStatusAtomic,
  type CreateOrderResult,
  type InventoryReservationRecord,
  type ListAdminOrdersInput,
  type ListAdminOrdersResult,
  type ListCustomerOrdersInput,
  type ListCustomerOrdersResult,
  type OrderCursorPosition,
  type OrderRecord,
  type OrderStatusHistoryRecord,
  type PaymentAttemptRecord,
} from './repositories/orders.js';

export {
  attachStripeCheckoutSessionAtomic,
  attachStripeRefundIdAtomic,
  claimNextDueWebhookEvent,
  commitActiveReservationAtomic,
  completeLeasedWebhookEvent,
  confirmOrderWithPrimaryPaymentAtomic,
  failLeasedWebhookEvent,
  findOrdersMapByIds,
  findPaymentAttemptByIdLean,
  findPaymentAttemptByOrderAndIdempotencyKey,
  findPaymentAttemptByStripeChargeId,
  findPaymentAttemptByStripePaymentIntentId,
  findPaymentAttemptByStripeSessionId,
  findPaymentAttemptsByOrderId,
  findPrimaryPaidAttemptForOrder,
  findRefundByIdLean,
  findRefundByPaymentAttemptIdLean,
  findRefundByStripeRefundIdLean,
  findRefundsByOrderId,
  findWebhookEventByIdLean,
  insertVerifiedWebhookEventInbox,
  listAdminPayments,
  listAdminRefunds,
  markOrderPaymentStatusFailedAtomic,
  markPaymentAttemptPaidAtomic,
  markRefundFailedAtomic,
  markRefundSucceededAtomic,
  markStripeAttemptProcessingAtomic,
  markStripeAttemptTerminalFailureAtomic,
  recoverExpiredWebhookLeases,
  renewWebhookEventLease,
  retryFailedRefundWithVersionAtomic,
  settleCodPaymentAttemptOnDeliveryAtomic,
  supersedeOpenPaymentAttemptsForOrderAtomic,
  syncOrderPaymentStatusForRefundAtomic,
  updateOrderForPaymentRetryAtomic,
  upsertFullRefundObligationAtomic,
  type ListAdminPaymentsInput,
  type ListAdminPaymentsResult,
  type ListAdminRefundsInput,
  type ListAdminRefundsResult,
  type PaymentCursorPosition,
  type RefundRecord,
  type WebhookEventRecord,
} from './repositories/payments.js';

export {
  appendInventoryMovement,
  findInventoryMovementByIdLean,
  listInventoryMovements,
  type AppendInventoryMovementInput,
  type AppendInventoryMovementResult,
  type InventoryMovementCursorPosition,
  type InventoryMovementRecord,
  type ListInventoryMovementsInput,
  type ListInventoryMovementsResult,
} from './repositories/inventory-movements.js';

export {
  checkMediaPublicIdReferences,
  type MediaReferenceCheckResult,
} from './repositories/media-references.js';

export {
  createAccountLink,
  findAccountLinkByProviderSubject,
  findAccountLinkByUser,
  type AccountLinkRecord,
} from './repositories/account-links.js';

export {
  consumeAccountTokenByDigestAtomic,
  createAccountToken,
  findAccountTokenByDigestLean,
  getLatestAccountTokenForUser,
  incrementFailedPhoneOtpAttemptAtomic,
  revokeActiveAccountTokens,
  type AccountTokenRecord,
} from './repositories/account-tokens.js';

export {
  createUserSession,
  findUserSessionBySessionIdLean,
  revokeAllUserSessionsForUser,
  revokeUserSessionById,
  touchUserSessionLastSeen,
  touchUserSessionLastSeenThrottled,
  type UserSessionRecord,
} from './repositories/user-sessions.js';

export {
  countUnreadNotificationsForUser,
  createNotificationIdempotent,
  findNotificationByIdForUserLean,
  listNotificationsForUser,
  listNotificationsPageForUser,
  markNotificationRead,
  type CreateNotificationResult,
  type ListNotificationsPageInput,
  type ListNotificationsPageResult,
  type NotificationRecord,
  type NotificationsCursorPosition,
} from './repositories/notifications.js';

export {
  appendAuditLog,
  findAuditLogByOperationKey,
  listAdminAuditLogsPaginated,
  queryAuditLogs,
  type AppendAuditLogResult,
  type AuditLogRecord,
  type ListAdminAuditLogsInput,
  type ListAdminAuditLogsResult,
} from './repositories/audit-logs.js';

export {
  findRecoveryWorkItemByKindAndId,
  queryRecoveryCollectionsSnapshot,
  requeueRecoveryWorkAtomic,
  type EventOutboxRecoveryRecord,
  type OperationJobRecoveryRecord,
  type RecoveryRawCollectionsInput,
  type RecoveryRawCollectionsSnapshot,
  type RecoveryWorkRecord,
  type WebhookEventRecoveryRecord,
} from './repositories/recovery.js';

export {
  claimNextDueWork,
  completeLeasedWork,
  enqueueEventOutbox,
  enqueueOperationJob,
  failLeasedWork,
  purgeAccountMessageSecretsFromJob,
  recoverExpiredLeases,
  renewWorkLease,
  type ClaimWorkOptions,
  type DurableWorkRecord,
  type DurableWorkTarget,
  type EnqueueEventOutboxResult,
  type EnqueueOperationJobResult,
  type FailLeasedWorkResult,
  type LeaseRecoveryReport,
} from './repositories/durable-work.js';

export {
  acquireCourierTripLockAtomic,
  assignOrderToCourierAtomic,
  attachOpenAssignmentToOrderAtomic,
  cancelOrderAfterFailureAtomic,
  claimOpenAssignmentAtomic,
  clearExpiredOfferReferenceFromOrderAtomic,
  completeDeliveryAssignmentAtomic,
  consumeDeliveryOtpAtomic,
  createDeliveryAssignmentDocument,
  createDeliveryOtpDocument,
  expireOpenAssignmentAtomic,
  failDeliveryAssignmentAtomic,
  findActiveAssignmentForOrderLean,
  findDeclinedAssignmentIdsForCourier,
  findDeliveryAssignmentByIdLean,
  findDeliveryAssignmentsByIdsMap,
  findDeliveryOtpByAssignmentIdLean,
  findDeliveryOtpByAssignmentIdWithCiphertextLean,
  findDeliveryOtpByAssignmentIdWithVerifierLean,
  getNextAttemptNumberForOrder,
  incrementDeliveryOtpFailedAttemptAtomic,
  invalidateDeliveryOtpByAssignmentAtomic,
  listAdminDispatchRows,
  listAssignmentsByOrderIdLean,
  listDueOpenAssignments,
  listOpenEligibleOffers,
  markAssignmentPickedUpAtomic,
  markAssignmentStartedAtomic,
  markOrderDeliveredAtomic,
  markOrderDeliveryFailedAtomic,
  markOrderOutForDeliveryAtomic,
  markOrderPickedUpAtomic,
  releaseCourierTripLockAtomic,
  resolveFailedAssignmentCustodyAtomic,
  revertOrderAfterFailureRetryAtomic,
  revertOrderAssignmentToReadyAtomic,
  revokeActiveAssignmentAtomic,
  rotateDeliveryOtpAtomic,
  updateCourierAvailabilityAtomic,
  upsertAssignmentDeclineIdempotent,
  upsertDeliveryLocationConditionalAtomic,
  type AdminDispatchCursorPosition,
  type DeliveryAssignmentRecord,
  type DeliveryOtpRecord,
  type DispatchOfferCursorPosition,
  type ListAdminDispatchInput,
  type RawAdminDispatchRow,
} from './repositories/dispatch.js';

export {
  countRecentChatMessagesBySenderSince,
  countUnreadChatMessagesForUser,
  findChatMessageByClientKeyLean,
  findChatMessageByIdInAssignmentLean,
  insertChatMessageIdempotent,
  listChatMessagesPage,
  listChatReadStatesForAssignmentLean,
  listChatReadStatesForUserAssignmentsLean,
  upsertMonotonicChatReadStateAtomic,
  type ChatKeysetCursor,
  type ChatMessageRecord,
  type ChatReadStateRecord,
  type InsertChatMessageInput,
  type InsertChatMessageResult,
  type ListChatMessagesPageInput,
  type ListChatMessagesPageResult,
  type UpsertMonotonicChatReadStateInput,
  type UpsertMonotonicChatReadStateResult,
} from './repositories/chat.js';

export {
  aggregateCodCollections,
  aggregateCompletedGrossSales,
  aggregateConfirmedRefunds,
  aggregateCourierEarnedTotals,
  aggregateOnlineReceipts,
  aggregateOperationalSnapshot,
  explainReportingQueryPlans,
  listAdminCourierEarningsGrouped,
  listCompletedAssignmentsForCourierPage,
  type AdminCourierEarningsAggRow,
  type AdminCourierEarningsCursorPosition,
  type CompletedGrossSalesAggResult,
  type CourierCompletedAssignmentCursor,
  type CourierEarnedTotalsAggResult,
  type DailyAmountAggResult,
  type ListAdminCourierEarningsInput,
  type ListAdminCourierEarningsResult,
  type ListCourierCompletedAssignmentsInput,
  type ListCourierCompletedAssignmentsResult,
  type OperationalSnapshotAggResult,
  type ReportingDateWindowInput,
} from './repositories/reporting.js';

export {
  bulkSetProductOffers,
  createCouponDocument,
  createGlobalCampaignDocument,
  deactivateOtherGlobalCampaigns,
  deleteCouponById,
  deleteGlobalCampaignById,
  findActiveGlobalCampaignLean,
  findCouponByCodeLean,
  findCouponByIdLean,
  findGlobalCampaignByIdLean,
  listAllCouponsLean,
  listAllGlobalCampaignsLean,
  listAvailableCouponsForUserLean,
  redeemCouponAtomic,
  updateCouponWithVersion,
  updateGlobalCampaignWithVersion,
  type CouponRecord,
  type CreateCouponRecordInput,
  type CreateGlobalCampaignRecordInput,
  type GlobalCampaignRecord,
  type UpdateCouponRecordInput,
  type UpdateGlobalCampaignRecordInput,
} from './repositories/offers.js';

export {
  countRefundRequestsByStatus,
  createRefundRequestRecord,
  findActiveRefundRequestForOrderLean,
  findRefundRequestByIdLean,
  listAdminRefundRequestsLean,
  listRefundRequestsByOrderIdLean,
  sumRefundedAmountForOrder,
  transitionRefundRequestWithVersion,
  type CreateRefundRequestRecordInput,
  type ListAdminRefundRequestsFilter,
  type RefundRequestRecord,
} from './repositories/refund-requests.js';
