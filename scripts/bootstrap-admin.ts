import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import {
  EmailSchema,
  PASSWORD_POLICY,
  PasswordSchema,
  PhoneE164Schema,
  parseWebEnv,
  resolveCorrelationId,
  trimmedStringSchema,
} from '@quickcart/contracts';
import { bootstrapInitialAdmin, type IdentityRuntimeConfig } from '@quickcart/domain';
import {
  assertReplicaSetTopology,
  connectToDatabase,
  disconnectFromDatabase,
  seedDevelopmentStoreSettings,
  StoreSettingsModel,
} from '@quickcart/persistence';

function loadEnvFileInto(filePath: string, target: Record<string, string | undefined>): void {
  if (!fs.existsSync(filePath)) {
    return;
  }

  const content = fs.readFileSync(filePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) {
      continue;
    }

    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }

    const key = line.slice(0, eqIndex).trim();
    if (!key || target[key] !== undefined) {
      continue;
    }

    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    target[key] = value;
  }
}

function parseCliArgs(argv: readonly string[]): Record<string, string> {
  const result: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token || !token.startsWith('--')) {
      continue;
    }
    const eqIndex = token.indexOf('=');
    if (eqIndex > 2) {
      result[token.slice(2, eqIndex)] = token.slice(eqIndex + 1);
      continue;
    }
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) {
      result[key] = next;
      i += 1;
    }
  }
  return result;
}

async function resolveInputValue(
  cliValue: string | undefined,
  envValue: string | undefined,
  promptLabel: string,
  rl: readline.Interface | null,
): Promise<string> {
  const direct = cliValue?.trim() || envValue?.trim();
  if (direct) {
    return direct;
  }
  if (!rl || !process.stdin.isTTY) {
    throw new Error(
      `Missing required bootstrap input for ${promptLabel}. Provide via CLI flag or env.`,
    );
  }
  const answer = await rl.question(`${promptLabel}: `);
  return answer.trim();
}

async function main(): Promise<void> {
  const rootDir = path.resolve(import.meta.dirname, '..');
  const mergedEnv: Record<string, string | undefined> = { ...process.env };
  loadEnvFileInto(path.join(rootDir, '.env.local'), mergedEnv);
  loadEnvFileInto(path.join(rootDir, '.env'), mergedEnv);

  const env = parseWebEnv(mergedEnv, { requireDatabaseUri: true });
  const mongodbUri = env.MONGODB_URI;
  if (!mongodbUri) {
    throw new Error('MONGODB_URI is required to run admin bootstrap.');
  }

  const args = parseCliArgs(process.argv.slice(2));
  const rl = process.stdin.isTTY
    ? readline.createInterface({ input: process.stdin, output: process.stdout })
    : null;

  let rawEmail: string;
  let rawName: string;
  let rawPhone: string;
  let rawPassword: string;

  try {
    rawEmail = await resolveInputValue(
      args['email'],
      mergedEnv['BOOTSTRAP_ADMIN_EMAIL'],
      'Admin email',
      rl,
    );
    rawName = await resolveInputValue(
      args['name'],
      mergedEnv['BOOTSTRAP_ADMIN_NAME'],
      'Admin full name',
      rl,
    );
    rawPhone = await resolveInputValue(
      args['phone'],
      mergedEnv['BOOTSTRAP_ADMIN_PHONE'],
      'Admin E.164 phone (e.g. +919876543210)',
      rl,
    );
    rawPassword = await resolveInputValue(
      args['password'],
      mergedEnv['BOOTSTRAP_ADMIN_PASSWORD'],
      `Admin password (${PASSWORD_POLICY.description})`,
      rl,
    );
  } finally {
    rl?.close();
  }

  const email = EmailSchema.parse(rawEmail);
  const name = trimmedStringSchema(2, 80, 'Full name').parse(rawName);
  const phone = PhoneE164Schema.parse(rawPhone);
  const password = PasswordSchema.parse(rawPassword);

  const runtimeConfig: IdentityRuntimeConfig = {
    environment: env.ENVIRONMENT,
    appOrigin: env.APP_ORIGIN,
    ...(env.ACCOUNT_TOKEN_HMAC_KEY ? { accountTokenHmacKey: env.ACCOUNT_TOKEN_HMAC_KEY } : {}),
    ...(env.ACCOUNT_MESSAGE_ENCRYPTION_KEY
      ? { accountMessageEncryptionKey: env.ACCOUNT_MESSAGE_ENCRYPTION_KEY }
      : {}),
    ...(env.EMAIL_PROVIDER_KEY ? { emailProviderKey: env.EMAIL_PROVIDER_KEY } : {}),
    emailFrom: env.EMAIL_FROM,
    ...(env.SMS_PROVIDER_KEY ? { smsProviderKey: env.SMS_PROVIDER_KEY } : {}),
    bcryptCost: env.AUTH_BCRYPT_COST,
    sessionMaxAgeSeconds: env.AUTH_SESSION_MAX_AGE_SECONDS,
    heartbeatCutoffSeconds: env.AUTH_HEARTBEAT_CUTOFF_SECONDS,
    emailVerifyTtlMinutes: env.EMAIL_VERIFY_TTL_MINUTES,
    passwordResetTtlMinutes: env.PASSWORD_RESET_TTL_MINUTES,
    staffInviteTtlHours: env.STAFF_INVITE_TTL_HOURS,
    otpTtlMinutes: env.OTP_TTL_MINUTES,
    otpMaxAttempts: env.OTP_MAX_ATTEMPTS,
    otpResendCooldownSeconds: env.OTP_RESEND_COOLDOWN_SECONDS,
  };

  try {
    const mongooseInstance = await connectToDatabase(mongodbUri, 5000);
    await assertReplicaSetTopology(mongooseInstance.connection);

    // Ensure singleton StoreSettings exists so DSS §9 adminGuardVersion lock is always present.
    const existingSettings = await StoreSettingsModel.exists({ storeKey: 'default' });
    if (!existingSettings) {
      if (env.ENVIRONMENT === 'production') {
        await StoreSettingsModel.updateOne(
          { storeKey: 'default' },
          {
            $setOnInsert: {
              storeKey: 'default',
              name: 'QuickCart Store',
              deliveryRadiusMeters: 5000,
              currency: 'INR',
              timeZone: 'Asia/Kolkata',
              businessHours: [],
              isOrderingEnabled: false,
              closedReason: 'Store configuration pending initial setup',
              minimumSubtotalMinor: 10000,
              deliveryFeeMinor: 3000,
              freeDeliveryThresholdMinor: 50000,
              enabledPaymentMethods: [],
              courierPayoutMinor: 4000,
              reservationMinutes: 30,
              offerMinutes: 5,
              staleLocationSeconds: 30,
              version: 0,
              adminGuardVersion: 0,
              updatedBy: null,
            },
          },
          { upsert: true },
        ).exec();
      } else {
        await seedDevelopmentStoreSettings(mergedEnv, {
          connection: mongooseInstance.connection,
        });
      }
    }

    const result = await bootstrapInitialAdmin({
      email,
      name,
      phone,
      password,
      config: runtimeConfig,
      correlationId: resolveCorrelationId(undefined),
    });

    process.stdout.write(
      `${JSON.stringify({
        ok: true,
        created: result.created,
        skippedReason: result.skippedReason ?? null,
        userId: result.userId,
        email: result.email,
      })}\n`,
    );
  } finally {
    await disconnectFromDatabase().catch(() => undefined);
  }
}

main().catch((error: unknown) => {
  const message =
    error instanceof Error
      ? error.message.replace(/mongodb(?:\+srv)?:\/\/\S+/gi, '[REDACTED_URI]')
      : 'Admin bootstrap failed.';
  process.stderr.write(`${message}\n`);
  process.exit(1);
});
