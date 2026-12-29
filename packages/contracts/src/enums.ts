import { z } from 'zod';

export const USER_ROLES = ['customer', 'admin', 'delivery'] as const;
export const UserRoleSchema = z.enum(USER_ROLES);
export type UserRole = z.infer<typeof UserRoleSchema>;

export const USER_STATUSES = ['PendingActivation', 'Active', 'Suspended'] as const;
export const UserStatusSchema = z.enum(USER_STATUSES);
export type UserStatus = z.infer<typeof UserStatusSchema>;

export const ACCOUNT_TOKEN_PURPOSES = [
  'EmailVerify',
  'PhoneVerify',
  'PasswordReset',
  'StaffInvite',
] as const;
export const AccountTokenPurposeSchema = z.enum(ACCOUNT_TOKEN_PURPOSES);
export type AccountTokenPurpose = z.infer<typeof AccountTokenPurposeSchema>;

export const ORDER_STATUSES = [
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
export const OrderStatusSchema = z.enum(ORDER_STATUSES);
export type OrderStatus = z.infer<typeof OrderStatusSchema>;

export const PAYMENT_METHODS = ['cod', 'stripe'] as const;
export const PaymentMethodSchema = z.enum(PAYMENT_METHODS);
export type PaymentMethod = z.infer<typeof PaymentMethodSchema>;

export const PAYMENT_STATUSES = [
  'Pending',
  'Processing',
  'Paid',
  'Failed',
  'RefundPending',
  'Refunded',
  'RefundFailed',
] as const;
export const PaymentStatusSchema = z.enum(PAYMENT_STATUSES);
export type PaymentStatus = z.infer<typeof PaymentStatusSchema>;

export const ATTEMPT_STATUSES = [
  'Pending',
  'Processing',
  'Paid',
  'Failed',
  'Expired',
  'Superseded',
] as const;
export const AttemptStatusSchema = z.enum(ATTEMPT_STATUSES);
export type AttemptStatus = z.infer<typeof AttemptStatusSchema>;

export const ASSIGNMENT_STATUSES = [
  'Open',
  'Assigned',
  'Completed',
  'Expired',
  'Cancelled',
  'Failed',
] as const;
export const AssignmentStatusSchema = z.enum(ASSIGNMENT_STATUSES);
export type AssignmentStatus = z.infer<typeof AssignmentStatusSchema>;

export const CUSTODY_STATUSES = ['None', 'Held', 'Returned', 'Resolved'] as const;
export const CustodyStatusSchema = z.enum(CUSTODY_STATUSES);
export type CustodyStatus = z.infer<typeof CustodyStatusSchema>;

export const JOB_STATUSES = ['Pending', 'Processing', 'Retry', 'Completed', 'DeadLetter'] as const;
export const JobStatusSchema = z.enum(JOB_STATUSES);
export type JobStatus = z.infer<typeof JobStatusSchema>;

export const REFUND_STATUSES = ['RefundPending', 'Refunded', 'RefundFailed'] as const;
export const RefundStatusSchema = z.enum(REFUND_STATUSES);
export type RefundStatus = z.infer<typeof RefundStatusSchema>;

export const REFUND_REASON_TYPES = [
  'Cancellation',
  'ExcessPayment',
  'LatePayment',
  'FailedDelivery',
] as const;
export const RefundReasonTypeSchema = z.enum(REFUND_REASON_TYPES);
export type RefundReasonType = z.infer<typeof RefundReasonTypeSchema>;

export const FAILURE_REASON_TYPES = [
  'CustomerUnavailable',
  'WrongAddress',
  'VehicleIssue',
  'Other',
] as const;
export const FailureReasonTypeSchema = z.enum(FAILURE_REASON_TYPES);
export type FailureReasonType = z.infer<typeof FailureReasonTypeSchema>;

export const INVENTORY_MOVEMENT_TYPES = [
  'Receipt',
  'Adjustment',
  'Reserve',
  'Release',
  'Commit',
  'Return',
  'Damage',
] as const;
export const InventoryMovementTypeSchema = z.enum(INVENTORY_MOVEMENT_TYPES);
export type InventoryMovementType = z.infer<typeof InventoryMovementTypeSchema>;

export const STOCK_STATUSES = ['in_stock', 'out_of_stock'] as const;
export const StockStatusSchema = z.enum(STOCK_STATUSES);
export type StockStatus = z.infer<typeof StockStatusSchema>;

export const CONNECTION_STATES = ['connecting', 'connected', 'reconnecting', 'offline'] as const;
export const ConnectionStateSchema = z.enum(CONNECTION_STATES);
export type ConnectionState = z.infer<typeof ConnectionStateSchema>;

export const ENVIRONMENTS = ['local', 'test', 'preview', 'staging', 'production'] as const;
export const EnvironmentSchema = z.enum(ENVIRONMENTS);
export type DeploymentEnvironment = z.infer<typeof EnvironmentSchema>;

export const LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const;
export const LogLevelSchema = z.enum(LOG_LEVELS);
export type LogLevel = z.infer<typeof LogLevelSchema>;

export const OPERATION_JOB_TYPES = [
  'PaymentSessionCreate',
  'PaymentReconcile',
  'RefundSubmit',
  'RefundReconcile',
  'AccountMessage',
  'MediaCleanup',
  'Retention',
] as const;
export const OperationJobTypeSchema = z.enum(OPERATION_JOB_TYPES);
export type OperationJobType = z.infer<typeof OperationJobTypeSchema>;

export const AUDIT_ACTOR_TYPES = ['User', 'System'] as const;
export const AuditActorTypeSchema = z.enum(AUDIT_ACTOR_TYPES);
export type AuditActorType = z.infer<typeof AuditActorTypeSchema>;

export const EVENT_AUDIENCE_KINDS = [
  'user',
  'users',
  'assignment',
  'role',
  'admin_operations',
] as const;
export const EventAudienceKindSchema = z.enum(EVENT_AUDIENCE_KINDS);
export type EventAudienceKind = z.infer<typeof EventAudienceKindSchema>;

export const AGGREGATE_TYPES = [
  'User',
  'StoreSettings',
  'Category',
  'GroceryItem',
  'InventoryReservation',
  'Order',
  'PaymentAttempt',
  'Refund',
  'RefundRequest',
  'WebhookEvent',
  'DeliveryAssignment',
  'DeliveryOtp',
  'ChatMessage',
  'Notification',
  'OperationJob',
  'EventOutbox',
] as const;
export const AggregateTypeSchema = z.enum(AGGREGATE_TYPES);
export type AggregateType = z.infer<typeof AggregateTypeSchema>;

export const NOTIFICATION_RESOURCE_TYPES = [
  'Order',
  'DeliveryAssignment',
  'PaymentAttempt',
  'Refund',
  'StoreSettings',
  'OperationJob',
] as const;
export const NotificationResourceTypeSchema = z.enum(NOTIFICATION_RESOURCE_TYPES);
export type NotificationResourceType = z.infer<typeof NotificationResourceTypeSchema>;

export const RESERVATION_STATUSES = ['Active', 'Committed', 'Released', 'Expired'] as const;
export const ReservationStatusSchema = z.enum(RESERVATION_STATUSES);
export type ReservationStatus = z.infer<typeof ReservationStatusSchema>;

export const STAGE_02_COLLECTION_NAMES = [
  'storesettings',
  'notifications',
  'eventoutboxes',
  'auditlogs',
  'operationjobs',
] as const;
export const Stage02CollectionNameSchema = z.enum(STAGE_02_COLLECTION_NAMES);
export type Stage02CollectionName = z.infer<typeof Stage02CollectionNameSchema>;

export const STAGE_03_COLLECTION_NAMES = [
  'users',
  'accountlinks',
  'accounttokens',
  'usersessions',
] as const;
export const Stage03CollectionNameSchema = z.enum(STAGE_03_COLLECTION_NAMES);
export type Stage03CollectionName = z.infer<typeof Stage03CollectionNameSchema>;

export const STAGE_05_COLLECTION_NAMES = [
  'categories',
  'groceryitems',
  'inventorymovements',
] as const;
export const Stage05CollectionNameSchema = z.enum(STAGE_05_COLLECTION_NAMES);
export type Stage05CollectionName = z.infer<typeof Stage05CollectionNameSchema>;

export const STAGE_07_COLLECTION_NAMES = [
  'orders',
  'orderstatushistories',
  'inventoryreservations',
  'paymentattempts',
] as const;
export const Stage07CollectionNameSchema = z.enum(STAGE_07_COLLECTION_NAMES);
export type Stage07CollectionName = z.infer<typeof Stage07CollectionNameSchema>;

export const STAGE_08_COLLECTION_NAMES = ['refunds', 'webhookevents'] as const;
export const Stage08CollectionNameSchema = z.enum(STAGE_08_COLLECTION_NAMES);
export type Stage08CollectionName = z.infer<typeof Stage08CollectionNameSchema>;

export const STAGE_11_COLLECTION_NAMES = ['deliveryassignments', 'assignmentdeclines'] as const;
export const Stage11CollectionNameSchema = z.enum(STAGE_11_COLLECTION_NAMES);
export type Stage11CollectionName = z.infer<typeof Stage11CollectionNameSchema>;

export const STAGE_12_COLLECTION_NAMES = ['deliveryotps'] as const;
export const Stage12CollectionNameSchema = z.enum(STAGE_12_COLLECTION_NAMES);
export type Stage12CollectionName = z.infer<typeof Stage12CollectionNameSchema>;

export const STAGE_13_COLLECTION_NAMES = ['chatmessages', 'chatreadstates'] as const;
export const Stage13CollectionNameSchema = z.enum(STAGE_13_COLLECTION_NAMES);
export type Stage13CollectionName = z.infer<typeof Stage13CollectionNameSchema>;

export const IMPLEMENTED_COLLECTION_NAMES = [
  ...STAGE_02_COLLECTION_NAMES,
  ...STAGE_03_COLLECTION_NAMES,
  ...STAGE_05_COLLECTION_NAMES,
  ...STAGE_07_COLLECTION_NAMES,
  ...STAGE_08_COLLECTION_NAMES,
  ...STAGE_11_COLLECTION_NAMES,
  ...STAGE_12_COLLECTION_NAMES,
  ...STAGE_13_COLLECTION_NAMES,
] as const;
export const ImplementedCollectionNameSchema = z.enum(IMPLEMENTED_COLLECTION_NAMES);
export type ImplementedCollectionName = z.infer<typeof ImplementedCollectionNameSchema>;

export const ACCOUNT_LINK_PROVIDERS = ['google'] as const;
export const AccountLinkProviderSchema = z.enum(ACCOUNT_LINK_PROVIDERS);
export type AccountLinkProvider = z.infer<typeof AccountLinkProviderSchema>;

export const STAFF_ROLES = ['admin', 'delivery'] as const;
export const StaffRoleSchema = z.enum(STAFF_ROLES);
export type StaffRole = z.infer<typeof StaffRoleSchema>;

export const MODIFIABLE_USER_STATUSES = ['Active', 'Suspended'] as const;
export const ModifiableUserStatusSchema = z.enum(MODIFIABLE_USER_STATUSES);
export type ModifiableUserStatus = z.infer<typeof ModifiableUserStatusSchema>;

export const MEDIA_PURPOSES = ['avatar', 'product', 'refund_evidence'] as const;
export const MediaPurposeSchema = z.enum(MEDIA_PURPOSES);
export type MediaPurpose = z.infer<typeof MediaPurposeSchema>;

export const PUBLIC_PRODUCT_SORTS = ['newest', 'name', 'priceAsc', 'priceDesc'] as const;
export const PublicProductSortSchema = z.enum(PUBLIC_PRODUCT_SORTS);
export type PublicProductSort = z.infer<typeof PublicProductSortSchema>;

export const ADMIN_PRODUCT_SORTS = [
  'created_desc',
  'name_asc',
  'price_asc',
  'price_desc',
  'stock_asc',
] as const;
export const AdminProductSortSchema = z.enum(ADMIN_PRODUCT_SORTS);
export type AdminProductSort = z.infer<typeof AdminProductSortSchema>;
