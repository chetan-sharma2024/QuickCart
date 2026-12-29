import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  HealthFailureEnvelopeSchema,
  LiveHealthEnvelopeSchema,
  ReadyHealthEnvelopeSchema,
  parseRealtimeEnv,
  parseWebEnv,
} from '@quickcart/contracts';
import { createRealtimeServer, type RealtimeServerHandle } from '../../apps/realtime/src/server.js';

function makeValidDeployedWebEnv(
  overrides: Record<string, string | undefined> = {},
): Record<string, string | undefined> {
  return {
    ENVIRONMENT: 'production',
    NODE_ENV: 'production',
    MONGODB_URI: 'mongodb+srv://appuser:secret@cluster.example.net/quickcart_prod',
    APP_ORIGIN: 'https://shop.quickcart.example',
    NEXT_PUBLIC_SOCKET_URL: 'https://realtime.quickcart.example',
    AUTH_URL: 'https://shop.quickcart.example',
    AUTH_SECRET: 'prod_auth_secret_at_least_32_characters_long_001',
    ACCOUNT_TOKEN_HMAC_KEY: 'prod_account_hmac_key_at_least_32_characters_002',
    ACCOUNT_MESSAGE_ENCRYPTION_KEY:
      '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    SOCKET_TOKEN_SIGNING_KEY: 'prod_socket_signing_key_at_least_32_characters_003',
    OTP_ENCRYPTION_KEY: 'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789',
    OTP_HMAC_KEY: 'prod_otp_hmac_key_at_least_32_characters_long_004',
    NEXT_PUBLIC_MAP_TILE_URL: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    ...overrides,
  };
}

function makeValidDeployedRealtimeEnv(
  overrides: Record<string, string | undefined> = {},
): Record<string, string | undefined> {
  return {
    ENVIRONMENT: 'production',
    NODE_ENV: 'production',
    PORT: '4000',
    MONGODB_URI: 'mongodb+srv://appuser:secret@cluster.example.net/quickcart_prod',
    APP_ORIGIN: 'https://shop.quickcart.example',
    SOCKET_ALLOWED_ORIGINS: 'https://shop.quickcart.example',
    ACCOUNT_TOKEN_HMAC_KEY: 'prod_account_hmac_key_at_least_32_characters_002',
    ACCOUNT_MESSAGE_ENCRYPTION_KEY:
      '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    SOCKET_TOKEN_VERIFY_KEY: 'prod_socket_verify_key_at_least_32_characters_003',
    OTP_ENCRYPTION_KEY: 'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789',
    OTP_HMAC_KEY: 'prod_otp_hmac_key_at_least_32_characters_long_004',
    ...overrides,
  };
}

describe('Stage 18 deployment readiness environment validation', () => {
  it('accepts hardened staging/production Web and Realtime configs when all required env vars are valid', () => {
    const web = parseWebEnv(
      makeValidDeployedWebEnv({
        STRIPE_SECRET_KEY: 'sk_test_example_key_value_001',
        STRIPE_WEBHOOK_SECRET: 'whsec_example_webhook_value_001',
        SMS_PROVIDER_KEY: 'AC00000000000000000000000000000001:twilio_token:+15005550006',
        ERROR_REPORTING_DSN: 'https://errors.quickcart.example/123',
        OTEL_EXPORTER_OTLP_ENDPOINT: 'https://otel.quickcart.example/v1/traces',
      }),
    );
    expect(web.ENVIRONMENT).toBe('production');
    expect(web.STRIPE_LIVE_MODE_APPROVED).toBe(false);
    expect(web.RETENTION_CLEANUP_ENABLED).toBe(false);
    expect(web.D04_RETENTION_POLICY_APPROVED).toBe(false);

    const realtime = parseRealtimeEnv(makeValidDeployedRealtimeEnv());
    expect(realtime.ENVIRONMENT).toBe('production');
    expect(realtime.SOCKET_ALLOWED_ORIGINS).toEqual(['https://shop.quickcart.example']);
  });

  it('rejects non-HTTPS origins/endpoints, loopback URLs, and invalid AUTH_SECRET in staging/production', () => {
    expect(() =>
      parseWebEnv(
        makeValidDeployedWebEnv({
          APP_ORIGIN: 'http://shop.quickcart.example',
        }),
      ),
    ).toThrow(/https:\/\//);

    expect(() =>
      parseWebEnv(
        makeValidDeployedWebEnv({
          NEXT_PUBLIC_SOCKET_URL: 'http://realtime.quickcart.example',
        }),
      ),
    ).toThrow(/https:\/\//);

    expect(() =>
      parseWebEnv(
        makeValidDeployedWebEnv({
          AUTH_URL: 'http://shop.quickcart.example',
        }),
      ),
    ).toThrow(/https:\/\//);

    expect(() =>
      parseWebEnv(
        makeValidDeployedWebEnv({
          NEXT_PUBLIC_MAP_TILE_URL: 'http://tiles.quickcart.example/{z}/{x}/{y}.png',
        }),
      ),
    ).toThrow(/https:\/\//);

    expect(() =>
      parseWebEnv(
        makeValidDeployedWebEnv({
          AUTH_SECRET: 'too_short_secret',
        }),
      ),
    ).toThrow(/AUTH_SECRET/);

    expect(() =>
      parseRealtimeEnv(
        makeValidDeployedRealtimeEnv({
          SOCKET_ALLOWED_ORIGINS: 'http://shop.quickcart.example',
        }),
      ),
    ).toThrow(/https:\/\//);

    expect(() =>
      parseRealtimeEnv(
        makeValidDeployedRealtimeEnv({
          SOCKET_ALLOWED_ORIGINS: 'https://localhost:3000',
        }),
      ),
    ).toThrow(/loopback/);
  });

  it('rejects identical OTP encryption & HMAC keys, live Stripe keys without explicit approval, and malformed pairs', () => {
    const identicalKey = 'same_key_value_0123456789abcdef0123456789abcdef';
    expect(() =>
      parseWebEnv(
        makeValidDeployedWebEnv({
          OTP_ENCRYPTION_KEY: identicalKey,
          OTP_HMAC_KEY: identicalKey,
        }),
      ),
    ).toThrow(/OTP_HMAC_KEY/);

    expect(() =>
      parseWebEnv(
        makeValidDeployedWebEnv({
          ENVIRONMENT: 'staging',
          MONGODB_URI: 'mongodb+srv://appuser:secret@cluster.example.net/quickcart_staging',
          STRIPE_SECRET_KEY: 'sk_live_forbidden_in_staging_001',
          STRIPE_WEBHOOK_SECRET: 'whsec_test_value_001',
        }),
      ),
    ).toThrow(/Live Stripe keys are forbidden/);

    expect(() =>
      parseWebEnv(
        makeValidDeployedWebEnv({
          STRIPE_SECRET_KEY: 'sk_live_unapproved_prod_key_001',
          STRIPE_WEBHOOK_SECRET: 'whsec_prod_value_001',
        }),
      ),
    ).toThrow(/STRIPE_LIVE_MODE_APPROVED/);

    expect(() =>
      parseWebEnv(
        makeValidDeployedWebEnv({
          STRIPE_SECRET_KEY: 'sk_test_missing_webhook_secret_001',
        }),
      ),
    ).toThrow(/STRIPE_WEBHOOK_SECRET/);

    expect(() =>
      parseWebEnv(
        makeValidDeployedWebEnv({
          SMS_PROVIDER_KEY: 'missing-colons-format',
        }),
      ),
    ).toThrow(/SMS_PROVIDER_KEY/);

    expect(() =>
      parseRealtimeEnv(
        makeValidDeployedRealtimeEnv({
          D04_RETENTION_POLICY_APPROVED: 'true',
          RETENTION_CLEANUP_ENABLED: 'false',
        }),
      ),
    ).toThrow(/RETENTION_CLEANUP_ENABLED/);

    expect(() =>
      parseRealtimeEnv(
        makeValidDeployedRealtimeEnv({
          OUTBOX_POLL_INTERVAL_MS: '10',
        }),
      ),
    ).toThrow(/OUTBOX_POLL_INTERVAL_MS/);
  });

  it('redacts sensitive values when reporting validation failures', () => {
    const secretPassword = 'ultra_secret_password_987654321';
    let message = '';
    try {
      parseWebEnv(
        makeValidDeployedWebEnv({
          AUTH_SECRET: secretPassword.slice(0, 10),
          STRIPE_WEBHOOK_SECRET: `bad_${secretPassword}`,
        }),
      );
    } catch (error: unknown) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toContain('STRIPE_WEBHOOK_SECRET');
    expect(message).not.toContain(secretPassword);
  });
});

describe('Stage 18 realtime startup & graceful shutdown readiness lifecycle', () => {
  const handles: RealtimeServerHandle[] = [];

  afterEach(async () => {
    while (handles.length > 0) {
      const handle = handles.pop();
      if (handle) {
        await handle.shutdown('TEST_CLEANUP');
      }
    }
  });

  it('fails fast on startup in staging/production when MONGODB_URI is missing', () => {
    expect(() =>
      createRealtimeServer({
        rawEnv: makeValidDeployedRealtimeEnv({
          MONGODB_URI: undefined,
        }),
      }),
    ).toThrow(/MONGODB_URI/);
  });

  it('serves live & ready probes cleanly and switches /health/ready to 503 immediately on shutdown', async () => {
    const disconnectSpy = vi.fn(() => Promise.resolve(undefined));
    let resolveReadyGate: (() => void) | undefined;
    let slowReadyStarted = false;

    const handle = createRealtimeServer({
      listenPort: 0,
      enableDurableWorker: false,
      enableWebhookWorker: false,
      disconnectDb: disconnectSpy,
      checkReady: async () => {
        if (slowReadyStarted) {
          await new Promise<void>((resolve) => {
            resolveReadyGate = resolve;
          });
        }
        return {
          ready: true,
          data: { status: 'ready' },
        };
      },
      rawEnv: {
        ENVIRONMENT: 'test',
        NODE_ENV: 'test',
        PORT: '4000',
        SOCKET_ALLOWED_ORIGINS: 'http://127.0.0.1:3000',
      },
    });
    handles.push(handle);

    const { port } = await handle.start();
    const baseUrl = `http://127.0.0.1:${port}`;
    expect(handle.isShuttingDown()).toBe(false);

    const liveRes = await fetch(`${baseUrl}/health/live`);
    expect(liveRes.status).toBe(200);
    expect(LiveHealthEnvelopeSchema.parse(await liveRes.json()).data.status).toBe('ok');

    const readyRes = await fetch(`${baseUrl}/health/ready`);
    expect(readyRes.status).toBe(200);
    expect(ReadyHealthEnvelopeSchema.parse(await readyRes.json()).data.status).toBe('ready');

    // Trigger an in-flight readiness probe, then initiate shutdown before it resolves
    slowReadyStarted = true;
    const inFlightReady = fetch(`${baseUrl}/health/ready`);
    await new Promise<void>((resolve) => setTimeout(resolve, 25));

    const shutdownPromise = handle.shutdown('SIGTERM');
    expect(handle.isShuttingDown()).toBe(true);
    if (resolveReadyGate) {
      resolveReadyGate();
    }

    const postShutdownReadyRes = await inFlightReady;
    expect(postShutdownReadyRes.status).toBe(503);
    expect(postShutdownReadyRes.headers.get('cache-control')).toBe('no-store');
    const parsedFailure = HealthFailureEnvelopeSchema.parse(await postShutdownReadyRes.json());
    expect(parsedFailure.error.code).toBe('NOT_READY');

    await shutdownPromise;
    expect(disconnectSpy).toHaveBeenCalledTimes(1);
  });
});
