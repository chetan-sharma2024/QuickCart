import {
  DeliveryServiceabilityEvaluationSchema,
  EvaluateServiceabilityInputSchema,
  ObjectIdSchema,
  UpdateStoreSettingsInputSchema,
  type CorrelationId,
  type DeliveryServiceabilityEvaluation,
  type EvaluateServiceabilityInput,
  type PublicStoreSettings,
  type StoreSettingsView,
  type UpdateStoreSettingsInput,
} from '@quickcart/contracts';
import {
  appendAuditLog,
  findUserByIdLean,
  getStoreSettings,
  getStoreSettingsLean,
  inspectStoreActivityLocks,
  updateStoreSettingsWithExpectedVersion,
  withTransaction,
  type PersistenceSession,
  type StoreActivityLockStatus,
} from '@quickcart/persistence';
import {
  buildStoreSettingsAuditSnapshot,
  toPublicStoreSettingsDto,
  toStoreSettingsViewDto,
} from './dto.js';
import { StoreSettingsDomainError } from './errors.js';
import {
  calculateOrderPricingForSubtotal,
  collectMergedStoreSettingsValidationErrors,
  evaluateDeliveryRadius,
  evaluateStoreOpenState,
} from './rules.js';

export interface StoreSettingsRuntimeConfig {
  stripeSecretKey?: string;
  stripeWebhookSecret?: string;
}

export interface StoreSettingsServiceContext {
  config: StoreSettingsRuntimeConfig;
  correlationId: CorrelationId;
  now?: Date;
}

export interface StoreSettingsUpdateHooks {
  inspectActivityLocks?: (session: PersistenceSession) => Promise<StoreActivityLockStatus>;
  beforeAuditCommit?: (session: PersistenceSession) => Promise<void>;
}

export function isStripeProviderReady(config: StoreSettingsRuntimeConfig): boolean {
  const secretKey = config.stripeSecretKey?.trim() ?? '';
  const webhookSecret = config.stripeWebhookSecret?.trim() ?? '';
  return secretKey.length > 0 && webhookSecret.length > 0;
}

/**
 * API-022: Public store settings with server-derived `isAcceptingOrders`.
 * Returns 503 STORE_UNCONFIGURED if the singleton record or store location is not configured.
 */
export async function getPublicStoreSettings(
  options: { now?: Date } = {},
): Promise<PublicStoreSettings> {
  const now = options.now ?? new Date();
  const settings = await getStoreSettingsLean();
  if (!settings || !settings.location) {
    throw new StoreSettingsDomainError({
      httpStatus: 503,
      code: 'STORE_UNCONFIGURED',
      message: 'Store configuration is not yet complete.',
    });
  }

  return toPublicStoreSettingsDto(settings, now);
}

/**
 * Safe server loader for storefront status banners when the store may still be unconfigured.
 */
export async function getOptionalPublicStoreStatus(options: { now?: Date } = {}): Promise<{
  configured: boolean;
  settings: PublicStoreSettings | null;
}> {
  const now = options.now ?? new Date();
  const settings = await getStoreSettingsLean();
  if (!settings || !settings.location) {
    return {
      configured: false,
      settings: null,
    };
  }

  return {
    configured: true,
    settings: toPublicStoreSettingsDto(settings, now),
  };
}

/**
 * API-079: Admin full StoreSettingsView projection.
 * Allows reading the seeded ordering-disabled singleton so an admin can complete setup.
 * Throws 503 STORE_UNCONFIGURED only if the singleton document is missing.
 */
export async function getAdminStoreSettings(): Promise<StoreSettingsView> {
  const settings = await getStoreSettingsLean();
  if (!settings) {
    throw new StoreSettingsDomainError({
      httpStatus: 503,
      code: 'STORE_UNCONFIGURED',
      message: 'Store settings singleton is missing. Run database seeding before editing settings.',
    });
  }

  return toStoreSettingsViewDto(settings);
}

/**
 * API-080: Versioned, audited transactional StoreSettings update.
 */
export async function updateAdminStoreSettings(
  actorId: string,
  rawInput: UpdateStoreSettingsInput,
  ctx: StoreSettingsServiceContext,
  hooks: StoreSettingsUpdateHooks = {},
): Promise<StoreSettingsView> {
  const parsedInput = UpdateStoreSettingsInputSchema.parse(rawInput);
  const parsedActorId = ObjectIdSchema.safeParse(actorId);
  if (!parsedActorId.success) {
    throw new StoreSettingsDomainError({
      httpStatus: 401,
      code: 'UNAUTHENTICATED',
      message: 'Authentication is required.',
    });
  }

  const now = ctx.now ?? new Date();
  let updatedView: StoreSettingsView | undefined;

  await withTransaction(async (session) => {
    const actor = await findUserByIdLean(parsedActorId.data, session);
    if (!actor) {
      throw new StoreSettingsDomainError({
        httpStatus: 401,
        code: 'UNAUTHENTICATED',
        message: 'Authentication is required.',
      });
    }
    if (actor.status === 'Suspended') {
      throw new StoreSettingsDomainError({
        httpStatus: 403,
        code: 'ACCOUNT_SUSPENDED',
        message: 'Account has been suspended.',
      });
    }
    if (actor.role !== 'admin' || actor.status !== 'Active') {
      throw new StoreSettingsDomainError({
        httpStatus: 403,
        code: 'FORBIDDEN',
        message: 'Active administrator access is required.',
      });
    }

    const existing = await getStoreSettings(session);
    if (!existing) {
      throw new StoreSettingsDomainError({
        httpStatus: 503,
        code: 'STORE_UNCONFIGURED',
        message: 'Store settings singleton is missing. Run database seeding first.',
      });
    }

    if (existing.version !== parsedInput.expectedVersion) {
      throw new StoreSettingsDomainError({
        httpStatus: 409,
        code: 'VERSION_CONFLICT',
        message: `Store settings changed concurrently (current version ${existing.version}). Reload latest settings before retrying.`,
        currentVersion: existing.version,
        details: [
          {
            field: 'expectedVersion',
            code: 'VERSION_CONFLICT',
            message: `Expected version ${parsedInput.expectedVersion}, but store settings is now at version ${existing.version}.`,
          },
        ],
      });
    }

    const nextEnabledMethods = parsedInput.enabledPaymentMethods ?? existing.enabledPaymentMethods;
    if (nextEnabledMethods.includes('stripe') && !isStripeProviderReady(ctx.config)) {
      throw new StoreSettingsDomainError({
        httpStatus: 409,
        code: 'PROVIDER_NOT_READY',
        message:
          'Stripe cannot be enabled until STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET are configured on the server.',
        details: [
          {
            field: 'enabledPaymentMethods',
            code: 'PROVIDER_NOT_READY',
            message: 'Stripe payment method requires server Stripe API and webhook credentials.',
          },
        ],
      });
    }

    const nextCurrency = parsedInput.currency ?? existing.currency;
    const nextTimeZone = parsedInput.timeZone ?? existing.timeZone;
    const currencyChanged = nextCurrency !== existing.currency;
    const timeZoneChanged = nextTimeZone !== existing.timeZone;

    if (currencyChanged || timeZoneChanged) {
      const lockStatus = hooks.inspectActivityLocks
        ? await hooks.inspectActivityLocks(session)
        : await inspectStoreActivityLocks(session);

      if (currencyChanged) {
        if (!lockStatus.verified) {
          throw new StoreSettingsDomainError({
            httpStatus: 409,
            code: 'CURRENCY_LOCKED',
            message:
              'Currency changes are blocked because existing catalog/financial record locks could not be verified.',
            details: [
              {
                field: 'currency',
                code: 'CURRENCY_LOCKED',
                message: 'Failed closed while checking existing catalog or financial records.',
              },
            ],
          });
        }
        if (lockStatus.hasCatalogRecords || lockStatus.hasFinancialRecords) {
          throw new StoreSettingsDomainError({
            httpStatus: 409,
            code: 'CURRENCY_LOCKED',
            message:
              'Store currency cannot be switched while catalog items or financial records exist without an approved migration.',
            details: [
              {
                field: 'currency',
                code: 'CURRENCY_LOCKED',
                message: 'Existing catalog or financial records lock the current store currency.',
              },
            ],
          });
        }
      }

      if (timeZoneChanged) {
        if (!lockStatus.verified || lockStatus.hasFinancialRecords) {
          throw new StoreSettingsDomainError({
            httpStatus: 409,
            code: 'SETTINGS_INVALID',
            message: !lockStatus.verified
              ? 'Time zone changes are blocked because existing financial activity could not be verified.'
              : 'Store time zone cannot be changed after financial activity exists without an approved migration.',
            details: [
              {
                field: 'timeZone',
                code: 'TIMEZONE_LOCKED',
                message: 'Store time zone is locked once financial/order history exists.',
              },
            ],
          });
        }
      }
    }

    const mergedState = {
      name: parsedInput.name ?? existing.name,
      contactPhone:
        parsedInput.contactPhone === null
          ? undefined
          : (parsedInput.contactPhone ?? existing.contactPhone),
      contactEmail:
        parsedInput.contactEmail === null
          ? undefined
          : (parsedInput.contactEmail ?? existing.contactEmail),
      location: parsedInput.location ?? existing.location,
      deliveryRadiusMeters: parsedInput.deliveryRadiusMeters ?? existing.deliveryRadiusMeters,
      currency: nextCurrency,
      timeZone: nextTimeZone,
      businessHours: parsedInput.businessHours ?? existing.businessHours,
      isOrderingEnabled: parsedInput.isOrderingEnabled ?? existing.isOrderingEnabled,
      closedReason:
        parsedInput.closedReason === null
          ? undefined
          : (parsedInput.closedReason ?? existing.closedReason),
      minimumSubtotalMinor: parsedInput.minimumSubtotalMinor ?? existing.minimumSubtotalMinor,
      deliveryFeeMinor: parsedInput.deliveryFeeMinor ?? existing.deliveryFeeMinor,
      freeDeliveryThresholdMinor:
        parsedInput.freeDeliveryThresholdMinor ?? existing.freeDeliveryThresholdMinor,
      enabledPaymentMethods: nextEnabledMethods,
      courierPayoutMinor: parsedInput.courierPayoutMinor ?? existing.courierPayoutMinor,
      reservationMinutes: parsedInput.reservationMinutes ?? existing.reservationMinutes,
      offerMinutes: parsedInput.offerMinutes ?? existing.offerMinutes,
      staleLocationSeconds: parsedInput.staleLocationSeconds ?? existing.staleLocationSeconds,
    };

    const validationDetails = collectMergedStoreSettingsValidationErrors(mergedState);
    if (validationDetails.length > 0) {
      throw new StoreSettingsDomainError({
        httpStatus: 409,
        code: 'SETTINGS_INVALID',
        message: validationDetails[0]?.message ?? 'Store settings configuration is invalid.',
        details: validationDetails,
      });
    }

    const beforeSnapshot = buildStoreSettingsAuditSnapshot(existing.toObject());
    const updateResult = await updateStoreSettingsWithExpectedVersion({
      expectedVersion: parsedInput.expectedVersion,
      updates: {
        ...(parsedInput.name !== undefined ? { name: parsedInput.name } : {}),
        ...(parsedInput.contactPhone !== undefined
          ? { contactPhone: parsedInput.contactPhone }
          : {}),
        ...(parsedInput.contactEmail !== undefined
          ? { contactEmail: parsedInput.contactEmail }
          : {}),
        ...(parsedInput.location !== undefined ? { location: parsedInput.location } : {}),
        ...(parsedInput.deliveryRadiusMeters !== undefined
          ? { deliveryRadiusMeters: parsedInput.deliveryRadiusMeters }
          : {}),
        ...(parsedInput.currency !== undefined ? { currency: parsedInput.currency } : {}),
        ...(parsedInput.timeZone !== undefined ? { timeZone: parsedInput.timeZone } : {}),
        ...(parsedInput.businessHours !== undefined
          ? { businessHours: parsedInput.businessHours }
          : {}),
        ...(parsedInput.isOrderingEnabled !== undefined
          ? { isOrderingEnabled: parsedInput.isOrderingEnabled }
          : {}),
        ...(parsedInput.closedReason !== undefined
          ? { closedReason: parsedInput.closedReason }
          : {}),
        ...(parsedInput.minimumSubtotalMinor !== undefined
          ? { minimumSubtotalMinor: parsedInput.minimumSubtotalMinor }
          : {}),
        ...(parsedInput.deliveryFeeMinor !== undefined
          ? { deliveryFeeMinor: parsedInput.deliveryFeeMinor }
          : {}),
        ...(parsedInput.freeDeliveryThresholdMinor !== undefined
          ? { freeDeliveryThresholdMinor: parsedInput.freeDeliveryThresholdMinor }
          : {}),
        ...(parsedInput.enabledPaymentMethods !== undefined
          ? { enabledPaymentMethods: parsedInput.enabledPaymentMethods }
          : {}),
        ...(parsedInput.courierPayoutMinor !== undefined
          ? { courierPayoutMinor: parsedInput.courierPayoutMinor }
          : {}),
        ...(parsedInput.reservationMinutes !== undefined
          ? { reservationMinutes: parsedInput.reservationMinutes }
          : {}),
        ...(parsedInput.offerMinutes !== undefined
          ? { offerMinutes: parsedInput.offerMinutes }
          : {}),
        ...(parsedInput.staleLocationSeconds !== undefined
          ? { staleLocationSeconds: parsedInput.staleLocationSeconds }
          : {}),
      },
      updatedBy: actor._id,
      session,
    });

    if (!updateResult.updated) {
      if (updateResult.reason === 'NOT_FOUND') {
        throw new StoreSettingsDomainError({
          httpStatus: 503,
          code: 'STORE_UNCONFIGURED',
          message: 'Store settings singleton was not found.',
        });
      }
      throw new StoreSettingsDomainError({
        httpStatus: 409,
        code: 'VERSION_CONFLICT',
        message: `Store settings changed concurrently (current version ${updateResult.currentVersion}). Reload latest settings before retrying.`,
        currentVersion: updateResult.currentVersion,
        details: [
          {
            field: 'expectedVersion',
            code: 'VERSION_CONFLICT',
            message: `Expected version ${parsedInput.expectedVersion}, current version is ${updateResult.currentVersion}.`,
          },
        ],
      });
    }

    if (hooks.beforeAuditCommit) {
      await hooks.beforeAuditCommit(session);
    }

    const updatedObj = updateResult.settings.toObject();
    await appendAuditLog(
      {
        actorType: 'User',
        actorId: actor._id.toHexString(),
        action: 'store.settings.updated',
        entityType: 'StoreSettings',
        entityId: updateResult.settings._id.toHexString(),
        before: beforeSnapshot,
        after: buildStoreSettingsAuditSnapshot(updatedObj),
        correlationId: ctx.correlationId,
        operationKey: `store-settings:${updateResult.settings._id.toHexString()}:v${updateResult.settings.version}:${ctx.correlationId}`,
        occurredAt: now,
      },
      session,
    );

    updatedView = toStoreSettingsViewDto(updatedObj);
  });

  if (!updatedView) {
    throw new Error('Store settings transaction completed without producing a result.');
  }
  return updatedView;
}

/**
 * Authoritative server-side delivery pin & optional subtotal check used by Stage 04
 * checkout serviceability verification (and reusable by Stage 07 quote computation).
 * Never leaks private store `location` coordinates.
 */
export async function evaluateCheckoutServiceability(
  rawInput: EvaluateServiceabilityInput,
  options: { now?: Date } = {},
): Promise<DeliveryServiceabilityEvaluation> {
  const input = EvaluateServiceabilityInputSchema.parse(rawInput);
  const now = options.now ?? new Date();
  const settings = await getStoreSettingsLean();
  if (!settings || !settings.location) {
    throw new StoreSettingsDomainError({
      httpStatus: 503,
      code: 'STORE_UNCONFIGURED',
      message: 'Store delivery location and configuration are not yet completed.',
    });
  }

  const openState = evaluateStoreOpenState(
    {
      location: settings.location,
      isOrderingEnabled: settings.isOrderingEnabled,
      closedReason: settings.closedReason,
      businessHours: settings.businessHours,
      timeZone: settings.timeZone,
      enabledPaymentMethods: settings.enabledPaymentMethods,
    },
    now,
  );

  const radiusEval = evaluateDeliveryRadius(
    settings.location,
    input.deliveryLocation,
    settings.deliveryRadiusMeters,
  );

  const pricing =
    input.subtotalMinor !== undefined
      ? calculateOrderPricingForSubtotal(settings, input.subtotalMinor)
      : undefined;

  return DeliveryServiceabilityEvaluationSchema.parse({
    settingsVersion: settings.version,
    storeStatus: openState.storeStatus,
    isAcceptingOrders: openState.isAcceptingOrders,
    ...(openState.closedReason !== undefined ? { closedReason: openState.closedReason } : {}),
    serviceable: radiusEval.serviceable,
    distanceMeters: radiusEval.distanceMeters,
    radiusMeters: radiusEval.radiusMeters,
    currency: settings.currency,
    timeZone: settings.timeZone,
    enabledPaymentMethods: settings.enabledPaymentMethods,
    ...(pricing !== undefined ? { pricing } : {}),
  });
}
