export {
  checkReadiness,
  getLivenessStatus,
  type CheckReadinessInput,
  type ReadinessCheckFailure,
  type ReadinessCheckResult,
  type ReadinessCheckSuccess,
  type ReadinessFailureReason,
  type ReadinessTarget,
} from './health.js';

export {
  computeBoundedBackoffDelayMs,
  processNextEventOutbox,
  processNextOperationJob,
  runDurableLeaseRecoverySweep,
  sanitizeSafeErrorCode,
  withPeriodicLeaseRenewal,
  WorkExecutionError,
  type DurableWorkHandlerRegistry,
  type EventOutboxHandler,
  type LeasedWorkExecutionContext,
  type OperationJobHandler,
  type ProcessOneWorkResult,
} from './durable-work.js';

export {
  compareCanonicalRequestHash,
  recordAdminGuardMutationTransaction,
  STAGE_00_IDEMPOTENCY_OPEN_DECISION,
  type CoordinatedAdminGuardMutationInput,
  type CoordinatedAdminGuardMutationResult,
  type RequestHashComparison,
} from './governance.js';

export { IdentityDomainError } from './features/identity/errors.js';

export {
  DUMMY_BCRYPT_HASH,
  computeAccountTokenDigest,
  computeAdminFilterDigest,
  decodeAdminUsersCursor,
  encodeAdminUsersCursor,
  generateNumericOtp,
  generateOpaqueToken,
  generateSessionId,
  hashPassword,
  timingSafeCompareStrings,
  verifyPassword,
  verifyPasswordConstantTime,
  type AdminUsersCursorPayload,
  type TokenHmacConfig,
} from './features/identity/crypto.js';

export { toUserAdminDto, toUserSelfDto } from './features/identity/dto.js';

export {
  createInMemorySlidingWindowRateLimiter,
  type RateLimitResult,
  type RateLimiter,
} from './features/identity/rate-limit.js';

export {
  activateStaffByInvite,
  bootstrapInitialAdmin,
  forgotPassword,
  getAdminUserDetail,
  getOwnProfile,
  inviteStaff,
  listAdminUsers,
  registerCustomer,
  resendEmailVerification,
  resendStaffInvite,
  resetPasswordByToken,
  resolveGoogleSignInOrLink,
  revokeSessionOnSignOut,
  sendPhoneVerificationCode,
  updateAdminUserStatus,
  updateOwnProfile,
  validateActiveSessionFromDb,
  verifyCredentialsAndCreateSession,
  verifyEmailByToken,
  verifyPhoneCode,
  type GoogleAuthOutcome,
  type IdentityRuntimeConfig,
  type IdentityServiceContext,
  type VerifiedSessionUser,
} from './features/identity/service.js';

export { StoreSettingsDomainError } from './features/store-settings/errors.js';

export {
  buildStoreSettingsAuditSnapshot,
  toPublicStoreSettingsDto,
  toStoreSettingsViewDto,
} from './features/store-settings/dto.js';

export {
  calculateHaversineDistanceMeters,
  calculateOrderPricingForSubtotal,
  collectMergedStoreSettingsValidationErrors,
  evaluateDeliveryRadius,
  evaluateStoreOpenState,
  extractLocalDayAndMinute,
  isWithinBusinessHours,
  validateSupportedStoreCurrency,
  type DeliveryRadiusEvaluation,
  type EvaluatedStoreOpenState,
  type StoreScheduleAndStatusInput,
} from './features/store-settings/rules.js';

export {
  evaluateCheckoutServiceability,
  getAdminStoreSettings,
  getOptionalPublicStoreStatus,
  getPublicStoreSettings,
  isStripeProviderReady,
  updateAdminStoreSettings,
  type StoreSettingsRuntimeConfig,
  type StoreSettingsServiceContext,
  type StoreSettingsUpdateHooks,
} from './features/store-settings/service.js';

export { MediaDomainError } from './features/media/errors.js';

export {
  DEFAULT_UPLOAD_REF_TTL_SECONDS,
  createSignedUploadRef,
  verifySignedUploadRef,
  type SignedUploadRefClaims,
} from './features/media/signing.js';

export {
  enqueueMediaCleanupForReplacedAsset,
  processMediaCleanupJob,
  uploadValidatedMedia,
  type MediaCleanupJobResult,
  type MediaUploadServiceContext,
} from './features/media/service.js';

export { CatalogDomainError } from './features/catalog/errors.js';

export {
  assertActiveAdminForCatalog,
  resolveStoreDisplayConfig,
} from './features/catalog/actor.js';

export {
  computeCatalogFilterDigest,
  decodeCategoryCursor,
  decodeInventoryHistoryCursor,
  decodeProductCursor,
  encodeCategoryCursor,
  encodeInventoryHistoryCursor,
  encodeProductCursor,
} from './features/catalog/cursor.js';

export {
  toAdminCategoryDto,
  toAdminProductDto,
  toInventoryMovementDto,
  toPublicCategoryDto,
  toPublicProductDto,
} from './features/catalog/dto.js';

export {
  computeAvailableStock,
  convertCalendarDateRangeToUtcBounds,
  deriveIsLowStock,
  deriveStockStatus,
  resolveLocalMidnightUtc,
} from './features/catalog/rules.js';

export {
  createAdminCategory,
  listAdminCategoriesForAdmin,
  listPublicCategories,
  updateAdminCategory,
  type CatalogServiceContext,
} from './features/catalog/categories-service.js';

export {
  createAdminProduct,
  getAdminProductById,
  getPublicProductById,
  listAdminProducts,
  listPublicProducts,
  updateAdminProduct,
  type ProductCommandContext,
} from './features/catalog/products-service.js';

export {
  adjustAdminInventory,
  listAdminInventory,
  listInventoryHistory,
  type InventoryAdjustmentHooks,
  type InventoryCommandContext,
} from './features/catalog/inventory-service.js';

export { CheckoutDomainError } from './features/checkout/errors.js';

export {
  computeOrderFilterDigest,
  decodeOrderCursor,
  encodeOrderCursor,
} from './features/checkout/cursor.js';

export {
  toOrderDetailDto,
  toOrderPaymentSummaryDto,
  toOrderSummaryDto,
  toOrderTimelineEntryDto,
} from './features/checkout/dto.js';

export {
  STAGE_07_ENABLED_PAYMENT_METHODS,
  buildCheckoutPolicyNotices,
  computeOrderQuoteFingerprint,
  evaluateCheckoutQuotePure,
  generateHumanOrderNumber,
  normalizeDeliveryAddress,
  type EvaluatedCheckoutInternalItem,
  type PureQuoteEvaluationInput,
  type PureQuoteEvaluationOutput,
  type QuoteFingerprintInput,
  type QuoteFingerprintLinePayload,
} from './features/checkout/rules.js';

export {
  RESERVATION_EXPIRY_REASON,
  createCheckoutOrder,
  createCodOrder,
  expireDueReservations,
  getCustomerOrderDetailService,
  listCustomerOrdersService,
  quoteCheckout,
  type CheckoutQuoteContext,
  type CreateCheckoutOrderContext,
  type CreateCodOrderContext,
  type CreateCodOrderHooks,
  type ReservationExpiryRunReport,
} from './features/checkout/service.js';

export { PaymentsDomainError } from './features/payments/errors.js';

export {
  computePaymentFilterDigest,
  decodePaymentCursor,
  encodePaymentCursor,
} from './features/payments/cursor.js';

export {
  toPaymentViewDto,
  toRefundViewDto,
  type PaymentViewDtoOptions,
} from './features/payments/dto.js';

export {
  createStripeCheckoutSessionForAttempt,
  getOrderPaymentStatusService,
  ingestStripeWebhookService,
  listAdminPaymentsService,
  listAdminRefundsService,
  processNextWebhookEvent,
  processWebhookEventRecord,
  reconcileAdminPaymentService,
  retryAdminRefundService,
  retryOrderPaymentService,
  runPaymentReconcileJob,
  runPaymentSessionCreateJob,
  runRefundReconcileJob,
  runRefundSubmitJob,
  runWebhookLeaseRecoverySweep,
  verifyAndSettleStripeAttempt,
  type AdminPaymentCommandContext,
  type IngestStripeWebhookResult,
  type PaymentCommandContext,
  type VerifyAndSettleOutcome,
} from './features/payments/service.js';

export { OrderOperationsDomainError } from './features/orders/errors.js';

export {
  ADMIN_CUSTODY_HELD_STATUSES,
  ADMIN_PRE_PICKUP_CANCELLABLE_STATUSES,
  ADMIN_TERMINAL_UNMODIFIABLE_STATUSES,
  CUSTOMER_CANCELLABLE_STATUSES,
  DEFAULT_CUSTOMER_CANCEL_REASON,
  deriveAdminAllowedActions,
  deriveCustomerAllowedActions,
  evaluateAdminCancelRule,
  evaluateConfirmCodOrderRule,
  evaluateCustomerCancelRule,
  evaluatePrepareOrderRule,
  evaluateReadyOrderRule,
  hasCourierAssignmentLock,
  isPaymentClearedForPreparation,
  resolveCancellationStockAction,
  type CancellationStockAction,
  type OrderActionEligibilityInput,
  type OrderTransitionEvaluation,
} from './features/orders/rules.js';

export {
  toAdminOrderDetailBundleDto,
  toAdminOrderSummaryDto,
  toOrderCommandResultDto,
} from './features/orders/dto.js';

export {
  cancelAdminOrderService,
  cancelCustomerOrderService,
  confirmAdminOrderService,
  getAdminOrderDetailService,
  listAdminOrdersService,
  prepareAdminOrderService,
  readyAdminOrderService,
  type OrderDispatchCancellationHook,
  type OrderOperationsCommandContext,
  type OrderOperationsCommandHooks,
} from './features/orders/service.js';

export { RealtimeDomainError } from './features/realtime/errors.js';

export {
  derivePublicVerifyKeyIfPrivatePem,
  generateEd25519SocketKeyPair,
  mintSocketToken,
  resolveSocketKeyMaterial,
  verifySocketTokenClaims,
  type MintSocketTokenInput,
  type MintedSocketTokenResult,
  type VerifySocketTokenOptions,
} from './features/realtime/tokens.js';

export {
  computeAuthorizedSocketBaseRooms,
  evaluateConnectedSocketSessionValidity,
  evaluateCourierClaimEligibility,
  isSocketOriginAllowed,
  normalizeOriginString,
  resolveOrderRoomParticipants,
  type SocketIdentitySnapshot,
  type SocketSessionSnapshot,
  type SocketSessionValidityResult,
} from './features/realtime/rules.js';

export {
  STAGE_10_ORDER_OUTBOX_EVENT_TYPES,
  STAGE_11_DISPATCH_OUTBOX_EVENT_TYPES,
  STAGE_12_ORDER_OUTBOX_EVENT_TYPES,
  STAGE_13_CHAT_OUTBOX_EVENT_TYPES,
  STAGE_15_NOTIFICATION_OUTBOX_EVENT_TYPES,
  mapOutboxEventToSocketDispatch,
  type MapOutboxEventResult,
  type MappedSocketOutboxDispatch,
  type Stage10OrderOutboxEventType,
  type Stage11DispatchOutboxEventType,
  type Stage12OrderOutboxEventType,
  type Stage13ChatOutboxEventType,
  type Stage15NotificationOutboxEventType,
} from './features/realtime/outbox.js';

export {
  authenticateSocketConnectionService,
  authorizeJoinOrderRoomService,
  authorizeSubscribeTrackingService,
  issueSocketTokenService,
  processDriverLocationUpdateService,
  processSocketChatSendService,
  processSocketHeartbeatService,
  revalidateConnectedSocketSessionService,
  type AuthenticatedSocketContext,
  type ProcessDriverLocationUpdateResult,
  type ProcessSocketChatSendResult,
  type RealtimeAuthStores,
} from './features/realtime/service.js';

export { DispatchDomainError } from './features/dispatch/errors.js';

export {
  computeDispatchFilterDigest,
  decodeAdminDispatchCursor,
  decodeOfferCursor,
  encodeAdminDispatchCursor,
  encodeOfferCursor,
} from './features/dispatch/cursor.js';

export {
  computeOrderItemCount,
  deriveDispatchAllowedActions,
  formatCoarseArea,
  toAdminDispatchEntryDto,
  toAssignmentDetailDto,
  toAssignmentSummaryDto,
  toDeliveryOfferDto,
} from './features/dispatch/dto.js';

export {
  evaluateAdminDispatchRule,
  evaluateAdminResolveFailureRule,
  evaluateAdminRevokeRule,
  evaluateCourierFailRule,
  evaluateCourierOperationalEligibility,
  evaluateCourierPickupRule,
  evaluateCourierStartTripRule,
  evaluateOfferClaimability,
  type CourierEligibilityCheckResult,
  type CourierOperationalEligibilityInput,
  type DispatchAssignmentLike,
  type DispatchOrderLike,
  type DispatchRuleEvaluation,
  type Stage12AssignmentTransitionErrorCode,
  type Stage12RuleEvaluation,
} from './features/dispatch/rules.js';

export {
  DEFAULT_OTP_ENCRYPTION_KEY_ID,
  DEFAULT_OTP_HMAC_KEY_ID,
  assertOtpCryptoKeysConfigured,
  computeDeliveryOtpVerifier,
  decryptDeliveryOtpCode,
  deriveOtpAes256Key,
  encryptAndProtectDeliveryOtp,
  generateSixDigitDeliveryOtp,
  resolveEncryptionKeyForId,
  resolveHmacKeyForId,
  verifyDeliveryOtpCode,
  type EncryptedOtpPayload,
  type OtpEncryptionKeyringInput,
  type OtpHmacKeyringInput,
} from './features/dispatch/otp-crypto.js';

export {
  DEFAULT_DELIVERY_OTP_MAX_REGENERATIONS,
  DEFAULT_DELIVERY_OTP_MAX_TOTAL_FAILED_ATTEMPTS,
  DEFAULT_DELIVERY_OTP_RESEND_COOLDOWN_SECONDS,
  evaluateDeliveryPaymentSettlementRule,
  evaluateOtpLifecyclePolicy,
  type CodOrPrepaidValidationResult,
  type OtpLifecycleEvaluation,
  type OtpLifecyclePolicySnapshot,
  type OtpRecordPolicyState,
} from './features/dispatch/otp-rules.js';

export {
  getCustomerOrderOtpService,
  regenerateCustomerOrderOtpService,
  verifyDeliveryOtpAndCompleteService,
} from './features/dispatch/otp-service.js';

export {
  DEFAULT_GPS_VALIDATION_POLICY,
  calculateGeoDistanceMeters,
  deriveTrackingConnectionState,
  evaluateDriverLocationSample,
  evaluateOrderTrackingViewerAccess,
  isTrackingLocationStale,
  reconcileFailureResolutionItems,
  shouldEmitGpsSample,
  type GeoCoordinates,
  type GpsSampleEvaluationResult,
  type GpsValidationPolicy,
  type LastAcceptedLocationMeta,
  type ReconcileFailureItemsResult,
  type ReconciledFailureItem,
  type TrackingOrderAccessContext,
} from './features/dispatch/tracking-rules.js';

export {
  DEFAULT_DELIVERY_OTP_MAX_ATTEMPTS,
  DEFAULT_DELIVERY_OTP_TTL_MINUTES,
  DEFAULT_HEARTBEAT_CUTOFF_SECONDS,
  cancelActiveDispatchForOrderInTx,
  claimCourierAssignmentService,
  declineCourierAssignmentService,
  dispatchAdminOrderService,
  expireDueDeliveryOffers,
  failCourierDeliveryService,
  getCourierActiveOrderService,
  getCourierAvailabilityService,
  getOrderTrackingService,
  listAdminDispatchService,
  listCourierOffersService,
  listOrderAssignmentsSummaryForOrderDetail,
  pickupCourierAssignmentService,
  resolveAdminFailureService,
  revokeAdminAssignmentService,
  startCourierTripService,
  updateCourierAvailabilityService,
  type DispatchCommandContext,
  type DispatchCommandHooks,
  type OfferExpiryRunReport,
} from './features/dispatch/service.js';

export { ChatDomainError } from './features/chat/errors.js';

export {
  compareChatCursors,
  decodeChatHistoryCursor,
  encodeChatHistoryCursor,
  type DecodedChatHistoryCursor,
} from './features/chat/cursor.js';

export {
  toChatHistoryResponseDto,
  toChatMessageDto,
  toChatThreadSummaryDto,
  toMarkChatReadResultDto,
} from './features/chat/dto.js';

export {
  computeChatPurgeAt,
  computeChatRetentionCutoff,
  deriveChatReadOnlyReason,
  evaluateChatAccessRule,
  isAssignmentLiveChatEligible,
  isWithinChatRetention,
  type AssignmentLiveEligibilityInput,
  type ChatAccessEvaluationInput,
  type ChatAccessEvaluationResult,
} from './features/chat/rules.js';

export {
  getChatHistoryService,
  getCustomerOrderChatThreadsService,
  markChatReadService,
  sendChatMessageService,
  type ChatActorSnapshot,
  type ChatPolicyOptions,
  type ChatServiceStores,
  type ChatUserSummarySnapshot,
  type MarkChatReadServiceOutcome,
  type SendChatMessageServiceOutcome,
} from './features/chat/service.js';

export {
  NotificationsDomainError,
  assertActiveNotificationActor,
  assertSafeNotificationText,
  computeNotificationsFilterDigest,
  createPersistentNotificationWithOutbox,
  decodeNotificationsCursor,
  encodeNotificationsCursor,
  getUserUnreadNotificationCountService,
  hasForbiddenNotificationText,
  listUserNotificationsService,
  markUserNotificationReadService,
  notifyActiveAdminsWithOutbox,
  toNoticeDto,
  type CreatePersistentNotificationInput,
  type NotificationActorSnapshot,
} from './features/notifications/index.js';

export {
  ReportingDomainError,
  addDaysToCalendarDate,
  assertActiveReportingActor,
  buildAdminDashboardReportDto,
  buildContinuousCalendarDates,
  buildCourierEarningsReportDto,
  calendarDateToUtcEpochDayMs,
  computeNetReceiptsMinor,
  computeReportingFilterDigest,
  decodeAdminCourierEarningsCursor,
  decodeCourierHistoryCursor,
  encodeAdminCourierEarningsCursor,
  encodeCourierHistoryCursor,
  formatInstantToCalendarDateInTimeZone,
  getAdminDashboardReportService,
  getCourierEarningsReportService,
  isValidGregorianCalendarDate,
  listAdminCourierEarningsService,
  resolveReportingDateRange,
  resolveReportingLocalMidnightUtc,
  toAdminCourierEarningsRowDto,
  type ReportingActorSnapshot,
  type ReportingServiceContext,
  type ResolvedReportingDateRange,
} from './features/reporting/index.js';

export {
  InMemoryOperationalMetrics,
  createStructuredLogger,
  evaluateOperationalAlerts,
  redactLogMeta,
  redactSensitiveString,
  sharedOperationalMetrics,
  type LogLevel as StructuredLogLevel,
  type OperationalAlertCondition,
  type OperationalMetricsSnapshot,
  type StructuredLogEntry,
  type StructuredLogger,
} from './observability.js';

export {
  AuditRecoveryDomainError,
  SAFE_STAGE_16_RETENTION_COLLECTIONS,
  assertActiveAdminForAuditRecovery,
  buildRecoveryItemsFromSnapshot,
  computeAuditFilterDigest,
  computeRecoveryFilterDigest,
  createRedactedAuditSnapshot,
  decodeAuditCursor,
  decodeRecoveryCursor,
  detectInventoryInvariantAnomalies,
  encodeAuditCursor,
  encodeRecoveryCursor,
  evaluateRecoveryWorkRetryEligibility,
  evaluateRetentionCollectionEligibility,
  getAllowedAuditKeysForEntity,
  listAdminAuditLogsService,
  listAdminRecoveryQueueService,
  redactAuditSnapshot,
  resolveUtcBoundsForCalendarRange,
  retryAdminRecoveryWorkService,
  runOperationalReconciliationChecks,
  runRetentionCleanupJob,
  sortAndPaginateRecoveryItems,
  type DecodedAuditCursor,
  type DecodedRecoveryCursor,
  type ReconciliationCheckOptions,
  type RecoveryCommandContext,
  type RetentionCleanupResult,
  type RetryEligibilityEvaluation,
} from './features/audit-recovery/index.js';

export { OffersDomainError } from './features/offers/errors.js';

export {
  calculateStackedDiscountsPure,
  computeCappedDiscountMinor,
  evaluateCouponEligibility,
  evaluateProductOfferPrice,
  formatOfferBadgeText,
  getUserCouponUsageCount,
  isDateWindowActive,
  isGlobalCampaignLive,
  type CartOfferLineInput,
  type CouponEligibilityFailureCode,
  type CouponEligibilityResult,
  type ProductOfferEvaluation,
} from './features/offers/rules.js';

export {
  bulkUpdateAdminProductOffers,
  createAdminCoupon,
  createAdminGlobalCampaign,
  deleteAdminCoupon,
  deleteAdminGlobalCampaign,
  getActiveGlobalCampaignPublic,
  getAdminCouponById,
  listAdminCoupons,
  listAdminGlobalCampaigns,
  listAvailableCouponsForUser,
  toActiveGlobalCampaignPublicDto,
  toAvailableCouponDto,
  toCouponDto,
  toGlobalCampaignDto,
  updateAdminCoupon,
  updateAdminGlobalCampaign,
  validateCouponForCart,
} from './features/offers/service.js';

export { RefundRequestDomainError } from './features/refund-requests/errors.js';

export {
  canTransitionRefundRequestStatus,
  computeServerRequestedRefundAmount,
  evaluateRefundRequestEligibilityPure,
} from './features/refund-requests/rules.js';

export {
  approveOrRefundManualRequest,
  createCustomerRefundRequest,
  getCustomerOrderRefundContext,
  listAdminRefundRequests,
  rejectManualRefundRequest,
  toRefundRequestDto,
  type RefundRequestServiceContext,
  type StripeRefundAdapter,
} from './features/refund-requests/service.js';
