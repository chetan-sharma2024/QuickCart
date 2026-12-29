import 'server-only';
import {
  resolveCorrelationId,
  type PublicStoreSettings,
  type StoreSettingsView,
  type UserSelf,
} from '@quickcart/contracts';
import {
  StoreSettingsDomainError,
  getAdminStoreSettings,
  getOptionalPublicStoreStatus,
  getOwnProfile,
  isStripeProviderReady,
} from '@quickcart/domain';
import { ensureIdentityDbAndContext, getWebRuntimeEnv } from './identity-context';

export type PublicStoreStatusLoadResult =
  | {
      kind: 'configured';
      settings: PublicStoreSettings;
    }
  | {
      kind: 'unconfigured';
      settings: null;
    }
  | {
      kind: 'unavailable';
      settings: null;
    };

export async function loadPublicStoreStatusSafe(): Promise<PublicStoreStatusLoadResult> {
  try {
    await ensureIdentityDbAndContext(resolveCorrelationId(undefined));
    const result = await getOptionalPublicStoreStatus({ now: new Date() });
    if (!result.configured || !result.settings) {
      return { kind: 'unconfigured', settings: null };
    }
    return { kind: 'configured', settings: result.settings };
  } catch {
    return { kind: 'unavailable', settings: null };
  }
}

export type AdminStoreSettingsLoadResult =
  | {
      kind: 'ok';
      settings: StoreSettingsView;
      stripeProviderReady: boolean;
    }
  | {
      kind: 'unconfigured' | 'unavailable';
      message: string;
      stripeProviderReady: boolean;
    };

export async function loadAdminStoreSettingsPage(): Promise<AdminStoreSettingsLoadResult> {
  const env = getWebRuntimeEnv();
  const stripeProviderReady = isStripeProviderReady({
    ...(env.STRIPE_SECRET_KEY ? { stripeSecretKey: env.STRIPE_SECRET_KEY } : {}),
    ...(env.STRIPE_WEBHOOK_SECRET ? { stripeWebhookSecret: env.STRIPE_WEBHOOK_SECRET } : {}),
  });

  try {
    await ensureIdentityDbAndContext(resolveCorrelationId(undefined));
    const settings = await getAdminStoreSettings();
    return {
      kind: 'ok',
      settings,
      stripeProviderReady,
    };
  } catch (error: unknown) {
    if (error instanceof StoreSettingsDomainError && error.code === 'STORE_UNCONFIGURED') {
      return {
        kind: 'unconfigured',
        message: error.message,
        stripeProviderReady,
      };
    }
    return {
      kind: 'unavailable',
      message: 'Store settings could not be loaded from the database right now.',
      stripeProviderReady,
    };
  }
}

export async function loadCheckoutPageContext(userId: string): Promise<{
  profile: UserSelf | null;
  storeStatus: PublicStoreStatusLoadResult;
  stripeProviderReady: boolean;
}> {
  const env = getWebRuntimeEnv();
  const stripeProviderReady = isStripeProviderReady({
    ...(env.STRIPE_SECRET_KEY ? { stripeSecretKey: env.STRIPE_SECRET_KEY } : {}),
    ...(env.STRIPE_WEBHOOK_SECRET ? { stripeWebhookSecret: env.STRIPE_WEBHOOK_SECRET } : {}),
  });

  try {
    await ensureIdentityDbAndContext(resolveCorrelationId(undefined));
    const [profile, publicResult] = await Promise.all([
      getOwnProfile(userId),
      getOptionalPublicStoreStatus({ now: new Date() }),
    ]);

    return {
      profile,
      storeStatus:
        publicResult.configured && publicResult.settings
          ? { kind: 'configured', settings: publicResult.settings }
          : { kind: 'unconfigured', settings: null },
      stripeProviderReady,
    };
  } catch {
    return {
      profile: null,
      storeStatus: { kind: 'unavailable', settings: null },
      stripeProviderReady,
    };
  }
}
