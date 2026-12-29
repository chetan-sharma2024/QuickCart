import { describe, expect, it } from 'vitest';
import { parseRealtimeEnv, parseWebEnv } from '@quickcart/contracts';

describe('@quickcart/contracts environment validation', () => {
  it('accepts valid local Web and Realtime configs without provider secrets', () => {
    const web = parseWebEnv({
      ENVIRONMENT: 'local',
      NODE_ENV: 'development',
      APP_ORIGIN: 'http://localhost:3000',
      NEXT_PUBLIC_SOCKET_URL: 'http://localhost:4000',
    });
    expect(web.ENVIRONMENT).toBe('local');
    expect(web.MONGODB_URI).toBeUndefined();
    expect(web.NEXT_PUBLIC_MAP_TILE_URL).toBe('https://tile.openstreetmap.org/{z}/{x}/{y}.png');
    expect(web.NEXT_PUBLIC_MAP_TILE_ATTRIBUTION).toBe('© OpenStreetMap contributors');
    expect(web.STRIPE_SECRET_KEY).toBeUndefined();
    expect(web.STRIPE_WEBHOOK_SECRET).toBeUndefined();

    const customTilesWeb = parseWebEnv({
      ENVIRONMENT: 'local',
      NODE_ENV: 'development',
      NEXT_PUBLIC_MAP_TILE_URL: 'https://tiles.example.com/osm/{z}/{x}/{y}.png',
      NEXT_PUBLIC_MAP_TILE_ATTRIBUTION: 'Custom Tile Attribution',
      STRIPE_SECRET_KEY: 'sk_test_mock_value',
      STRIPE_WEBHOOK_SECRET: 'whsec_mock_value',
    });
    expect(customTilesWeb.NEXT_PUBLIC_MAP_TILE_URL).toBe(
      'https://tiles.example.com/osm/{z}/{x}/{y}.png',
    );
    expect(customTilesWeb.STRIPE_SECRET_KEY).toBe('sk_test_mock_value');
    expect(customTilesWeb.STRIPE_WEBHOOK_SECRET).toBe('whsec_mock_value');

    const containerWeb = parseWebEnv({
      ENVIRONMENT: 'development',
      NODE_ENV: 'development',
    });
    expect(containerWeb.ENVIRONMENT).toBe('local');

    const realtime = parseRealtimeEnv({
      ENVIRONMENT: 'local',
      NODE_ENV: 'development',
      PORT: '4000',
      SOCKET_ALLOWED_ORIGINS: 'http://localhost:3000,http://127.0.0.1:3000',
    });
    expect(realtime.PORT).toBe(4000);
    expect(realtime.SOCKET_ALLOWED_ORIGINS).toEqual([
      'http://localhost:3000',
      'http://127.0.0.1:3000',
    ]);
  });

  it('rejects cross-environment database leaks, invalid tile URLs, and wildcard CORS', () => {
    expect(() =>
      parseWebEnv({
        ENVIRONMENT: 'production',
        NODE_ENV: 'production',
        APP_ORIGIN: 'https://quickcart.example.com',
        NEXT_PUBLIC_SOCKET_URL: 'https://socket.quickcart.example.com',
        MONGODB_URI: 'mongodb://127.0.0.1:27017/quickcart_local',
      }),
    ).toThrow(/MONGODB_URI/);

    expect(() =>
      parseWebEnv({
        ENVIRONMENT: 'local',
        NODE_ENV: 'development',
        NEXT_PUBLIC_MAP_TILE_URL: 'not-a-valid-url',
      }),
    ).toThrow(/NEXT_PUBLIC_MAP_TILE_URL/);

    expect(() =>
      parseWebEnv({
        ENVIRONMENT: 'test',
        NODE_ENV: 'test',
        MONGODB_URI: 'mongodb://db.example.com:27017/quickcart_prod',
      }),
    ).toThrow(/MONGODB_URI/);

    expect(() =>
      parseRealtimeEnv({
        ENVIRONMENT: 'local',
        NODE_ENV: 'development',
        SOCKET_ALLOWED_ORIGINS: '*',
      }),
    ).toThrow(/Wildcard/);
  });

  it('redacts raw secrets and connection URIs in validation error messages', () => {
    const secretUri = 'invalid-scheme://admin:super_secret_pw@cluster.internal/db';
    let capturedMessage = '';
    try {
      parseWebEnv(
        {
          ENVIRONMENT: 'staging',
          NODE_ENV: 'production',
          APP_ORIGIN: 'https://staging.quickcart.example.com',
          NEXT_PUBLIC_SOCKET_URL: 'https://ws-staging.quickcart.example.com',
          MONGODB_URI: secretUri,
        },
        { requireDatabaseUri: true },
      );
    } catch (error: unknown) {
      capturedMessage = error instanceof Error ? error.message : String(error);
    }

    expect(capturedMessage).toContain('MONGODB_URI');
    expect(capturedMessage).not.toContain('super_secret_pw');
    expect(capturedMessage).not.toContain('cluster.internal');
    expect(capturedMessage).not.toContain(secretUri);
  });

  it('validates Stage 05 Cloudinary media environment triples and upload bounds', () => {
    const configuredWeb = parseWebEnv({
      ENVIRONMENT: 'local',
      NODE_ENV: 'development',
      CLOUDINARY_CLOUD_NAME: 'quickcart-dev',
      CLOUDINARY_API_KEY: '123456789012345',
      CLOUDINARY_API_SECRET: 'cloudinary_super_secret',
      CLOUDINARY_UPLOAD_FOLDER: 'quickcart_stage05',
      MEDIA_MAX_UPLOAD_BYTES: '2097152',
    });
    expect(configuredWeb.CLOUDINARY_CLOUD_NAME).toBe('quickcart-dev');
    expect(configuredWeb.CLOUDINARY_UPLOAD_FOLDER).toBe('quickcart_stage05');
    expect(configuredWeb.MEDIA_MAX_UPLOAD_BYTES).toBe(2_097_152);

    const configuredRealtime = parseRealtimeEnv({
      ENVIRONMENT: 'local',
      NODE_ENV: 'development',
      CLOUDINARY_CLOUD_NAME: 'quickcart-dev',
      CLOUDINARY_API_KEY: '123456789012345',
      CLOUDINARY_API_SECRET: 'cloudinary_super_secret',
    });
    expect(configuredRealtime.CLOUDINARY_CLOUD_NAME).toBe('quickcart-dev');

    // Partial Cloudinary configuration must fail explicitly
    expect(() =>
      parseWebEnv({
        ENVIRONMENT: 'local',
        NODE_ENV: 'development',
        CLOUDINARY_CLOUD_NAME: 'quickcart-dev',
        CLOUDINARY_API_KEY: '123456789012345',
      }),
    ).toThrow(/CLOUDINARY_API_SECRET/);

    // Out-of-bounds upload limit & invalid folder path must fail
    expect(() =>
      parseWebEnv({
        ENVIRONMENT: 'local',
        NODE_ENV: 'development',
        MEDIA_MAX_UPLOAD_BYTES: '999999999',
      }),
    ).toThrow(/MEDIA_MAX_UPLOAD_BYTES/);

    expect(() =>
      parseWebEnv({
        ENVIRONMENT: 'local',
        NODE_ENV: 'development',
        CLOUDINARY_UPLOAD_FOLDER: '../escape/path',
      }),
    ).toThrow(/CLOUDINARY_UPLOAD_FOLDER/);
  });

  it('validates Stage 10 socket signing/verification env vars and enforces staging/prod separation', () => {
    const prodSigningKey = 'web-only-ed25519-or-hmac-signing-key-32bytes-ok';
    const prodVerifyKey = 'realtime-only-public-verify-key-32bytes-ok';
    const stagingUri = 'mongodb+srv://user:pass@cluster.example.net/quickcart_staging';
    const sharedSecret = 'a'.repeat(32);
    const encKey = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

    const prodWeb = parseWebEnv({
      ENVIRONMENT: 'staging',
      NODE_ENV: 'production',
      APP_ORIGIN: 'https://staging.quickcart.example.com',
      NEXT_PUBLIC_SOCKET_URL: 'https://ws-staging.quickcart.example.com',
      MONGODB_URI: stagingUri,
      ACCOUNT_TOKEN_HMAC_KEY: sharedSecret,
      ACCOUNT_MESSAGE_ENCRYPTION_KEY: encKey,
      OTP_ENCRYPTION_KEY: encKey,
      OTP_HMAC_KEY: sharedSecret,
      AUTH_SECRET: sharedSecret,
      SOCKET_TOKEN_SIGNING_KEY: prodSigningKey,
      SOCKET_TOKEN_TTL_SECONDS: '90',
      SOCKET_HEARTBEAT_INTERVAL_MS: '25000',
      SOCKET_ACK_TIMEOUT_MS: '5000',
    });
    expect(prodWeb.SOCKET_TOKEN_SIGNING_KEY).toBe(prodSigningKey);
    expect(prodWeb.SOCKET_TOKEN_TTL_SECONDS).toBe(90);

    const prodRealtime = parseRealtimeEnv({
      ENVIRONMENT: 'staging',
      NODE_ENV: 'production',
      APP_ORIGIN: 'https://staging.quickcart.example.com',
      MONGODB_URI: stagingUri,
      ACCOUNT_TOKEN_HMAC_KEY: sharedSecret,
      ACCOUNT_MESSAGE_ENCRYPTION_KEY: encKey,
      OTP_ENCRYPTION_KEY: encKey,
      OTP_HMAC_KEY: sharedSecret,
      SOCKET_ALLOWED_ORIGINS: 'https://staging.quickcart.example.com',
      SOCKET_TOKEN_VERIFY_KEY: prodVerifyKey,
      SOCKET_HEARTBEAT_INTERVAL_MS: '25000',
      SOCKET_ACK_TIMEOUT_MS: '5000',
      SOCKET_SESSION_CHECK_INTERVAL_MS: '10000',
      OUTBOX_POLL_INTERVAL_MS: '1000',
    });
    expect(prodRealtime.SOCKET_TOKEN_VERIFY_KEY).toBe(prodVerifyKey);
    expect(prodRealtime.OUTBOX_POLL_INTERVAL_MS).toBe(1000);

    expect(() =>
      parseWebEnv({
        ENVIRONMENT: 'production',
        NODE_ENV: 'production',
        APP_ORIGIN: 'https://quickcart.example.com',
        NEXT_PUBLIC_SOCKET_URL: 'https://ws.quickcart.example.com',
        MONGODB_URI: 'mongodb+srv://user:pass@cluster.example.net/quickcart_prod',
        ACCOUNT_TOKEN_HMAC_KEY: sharedSecret,
        ACCOUNT_MESSAGE_ENCRYPTION_KEY: encKey,
        OTP_ENCRYPTION_KEY: encKey,
        OTP_HMAC_KEY: sharedSecret,
        AUTH_SECRET: sharedSecret,
      }),
    ).toThrow(/SOCKET_TOKEN_SIGNING_KEY/);

    expect(() =>
      parseRealtimeEnv({
        ENVIRONMENT: 'production',
        NODE_ENV: 'production',
        APP_ORIGIN: 'https://quickcart.example.com',
        MONGODB_URI: 'mongodb+srv://user:pass@cluster.example.net/quickcart_prod',
        ACCOUNT_TOKEN_HMAC_KEY: sharedSecret,
        ACCOUNT_MESSAGE_ENCRYPTION_KEY: encKey,
        OTP_ENCRYPTION_KEY: encKey,
        OTP_HMAC_KEY: sharedSecret,
        SOCKET_ALLOWED_ORIGINS: 'https://quickcart.example.com',
      }),
    ).toThrow(/SOCKET_TOKEN_VERIFY_KEY/);
  });

  it('validates Stage 14 dual-key OTP rotation pairs and policy limits', () => {
    const encKey = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    const prevEncKey = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
    const hmacKey = 'a'.repeat(32);
    const prevHmacKey = 'b'.repeat(32);

    const parsed = parseWebEnv({
      ENVIRONMENT: 'local',
      NODE_ENV: 'development',
      OTP_ENCRYPTION_KEY: encKey,
      OTP_ENCRYPTION_KEY_ID: 'enc-v2',
      OTP_PREVIOUS_ENCRYPTION_KEY: prevEncKey,
      OTP_PREVIOUS_ENCRYPTION_KEY_ID: 'enc-v1',
      OTP_HMAC_KEY: hmacKey,
      OTP_HMAC_KEY_ID: 'hmac-v2',
      OTP_PREVIOUS_HMAC_KEY: prevHmacKey,
      OTP_PREVIOUS_HMAC_KEY_ID: 'hmac-v1',
      OTP_TTL_MINUTES: '30',
      OTP_MAX_ATTEMPTS: '5',
      OTP_RESEND_COOLDOWN_SECONDS: '60',
      OTP_MAX_TOTAL_FAILED_ATTEMPTS: '15',
      OTP_MAX_REGENERATIONS: '3',
    });

    expect(parsed.OTP_ENCRYPTION_KEY_ID).toBe('enc-v2');
    expect(parsed.OTP_PREVIOUS_ENCRYPTION_KEY_ID).toBe('enc-v1');
    expect(parsed.OTP_HMAC_KEY_ID).toBe('hmac-v2');
    expect(parsed.OTP_PREVIOUS_HMAC_KEY_ID).toBe('hmac-v1');
    expect(parsed.OTP_MAX_TOTAL_FAILED_ATTEMPTS).toBe(15);
    expect(parsed.OTP_MAX_REGENERATIONS).toBe(3);

    // Unpaired previous key without key ID fails validation
    expect(() =>
      parseWebEnv({
        ENVIRONMENT: 'local',
        NODE_ENV: 'development',
        OTP_ENCRYPTION_KEY: encKey,
        OTP_ENCRYPTION_KEY_ID: 'enc-v2',
        OTP_PREVIOUS_ENCRYPTION_KEY: prevEncKey,
      }),
    ).toThrow(/OTP_PREVIOUS_ENCRYPTION_KEY_ID/);

    // Identical active and previous key IDs fail validation
    expect(() =>
      parseWebEnv({
        ENVIRONMENT: 'local',
        NODE_ENV: 'development',
        OTP_HMAC_KEY: hmacKey,
        OTP_HMAC_KEY_ID: 'hmac-v1',
        OTP_PREVIOUS_HMAC_KEY: prevHmacKey,
        OTP_PREVIOUS_HMAC_KEY_ID: 'hmac-v1',
      }),
    ).toThrow(/OTP_PREVIOUS_HMAC_KEY_ID/);
  });
});
