import crypto from 'node:crypto';
import {
  AccountMessageDecryptedPayloadSchema,
  type AccountMessageDecryptedPayload,
  type AccountTokenPurpose,
  type CorrelationId,
  type DeploymentEnvironment,
} from '@quickcart/contracts';

export interface AccountMessageCipherConfig {
  encryptionKey?: string;
  keyId?: string;
  environment: DeploymentEnvironment;
}

export interface EncryptedAccountMessage {
  ciphertext: string;
  keyId: string;
}

export interface EmailDispatchRequest {
  to: string;
  from: string;
  subject: string;
  text: string;
  correlationId: CorrelationId;
  idempotencyKey: string;
  purpose: AccountTokenPurpose;
}

export interface SmsDispatchRequest {
  to: string;
  body: string;
  correlationId: CorrelationId;
  idempotencyKey: string;
  purpose: AccountTokenPurpose;
}

export interface CapturedOutboxMessage {
  channel: 'email' | 'sms';
  recipient: string;
  subject?: string;
  body: string;
  purpose: AccountTokenPurpose;
  idempotencyKey: string;
  capturedAt: Date;
}

export interface AccountMessageProviderConfig {
  environment: DeploymentEnvironment;
  emailProviderKey?: string;
  emailFrom: string;
  smsProviderKey?: string;
  fetchImpl?: typeof fetch;
}

export class AccountMessagingError extends Error {
  public readonly code: string;
  public readonly retryable: boolean;

  public constructor(message: string, code: string, retryable: boolean) {
    super(message);
    this.name = 'AccountMessagingError';
    this.code = code;
    this.retryable = retryable;
  }
}

const LOCAL_FALLBACK_KEY_ID = 'local-dev-aead-v1';
const LOCAL_FALLBACK_KEY_MATERIAL = 'quickcart-local-test-only-account-message-key-material-v1';

const capturedLocalMessages: CapturedOutboxMessage[] = [];

export function getCapturedAccountMessages(): readonly CapturedOutboxMessage[] {
  return [...capturedLocalMessages];
}

export function clearCapturedAccountMessages(): void {
  capturedLocalMessages.length = 0;
}

function deriveAes256Key(config: AccountMessageCipherConfig): { key: Buffer; keyId: string } {
  const configured = config.encryptionKey?.trim();
  if (configured && configured.length > 0) {
    if (/^[0-9a-fA-F]{64}$/.test(configured)) {
      return {
        key: Buffer.from(configured, 'hex'),
        keyId: config.keyId ?? 'env-primary-v1',
      };
    }
    return {
      key: crypto.createHash('sha256').update(configured, 'utf8').digest(),
      keyId: config.keyId ?? 'env-primary-v1',
    };
  }

  if (config.environment !== 'local' && config.environment !== 'test') {
    throw new AccountMessagingError(
      'ACCOUNT_MESSAGE_ENCRYPTION_KEY is required outside local/test environments',
      'ENCRYPTION_KEY_MISSING',
      false,
    );
  }

  return {
    key: crypto.createHash('sha256').update(LOCAL_FALLBACK_KEY_MATERIAL, 'utf8').digest(),
    keyId: config.keyId ?? LOCAL_FALLBACK_KEY_ID,
  };
}

export function encryptAccountMessagePayload(
  payload: AccountMessageDecryptedPayload,
  config: AccountMessageCipherConfig,
): EncryptedAccountMessage {
  const validated = AccountMessageDecryptedPayloadSchema.parse(payload);
  const { key, keyId } = deriveAes256Key(config);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(validated), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  const packed = [
    'v1',
    iv.toString('base64url'),
    authTag.toString('base64url'),
    encrypted.toString('base64url'),
  ].join('.');
  return {
    ciphertext: packed,
    keyId,
  };
}

export function decryptAccountMessagePayload(
  ciphertext: string,
  config: AccountMessageCipherConfig,
): AccountMessageDecryptedPayload {
  const parts = ciphertext.split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new AccountMessagingError(
      'Encrypted account message payload format is invalid',
      'PAYLOAD_CIPHER_INVALID',
      false,
    );
  }

  const [, ivB64, tagB64, bodyB64] = parts;
  if (!ivB64 || !tagB64 || !bodyB64) {
    throw new AccountMessagingError(
      'Encrypted account message payload is incomplete',
      'PAYLOAD_CIPHER_INVALID',
      false,
    );
  }

  const { key } = deriveAes256Key(config);
  try {
    const iv = Buffer.from(ivB64, 'base64url');
    const authTag = Buffer.from(tagB64, 'base64url');
    const encrypted = Buffer.from(bodyB64, 'base64url');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]).toString(
      'utf8',
    );
    const parsedJson: unknown = JSON.parse(decrypted);
    return AccountMessageDecryptedPayloadSchema.parse(parsedJson);
  } catch {
    throw new AccountMessagingError(
      'Failed to decrypt or validate account message payload',
      'PAYLOAD_DECRYPT_FAILED',
      false,
    );
  }
}

export function renderAccountMessageContent(payload: AccountMessageDecryptedPayload): {
  channel: 'email' | 'sms';
  subject?: string;
  body: string;
} {
  switch (payload.purpose) {
    case 'EmailVerify':
      return {
        channel: 'email',
        subject: 'Verify your QuickCart email address',
        body: `Hello ${payload.recipientName},\n\nVerify your QuickCart email address using this link before ${payload.expiresAtIso}:\n${payload.actionUrl ?? ''}\n\nIf you did not create a QuickCart account, you can safely ignore this email.`,
      };
    case 'PasswordReset':
      return {
        channel: 'email',
        subject: 'Reset your QuickCart password',
        body: `Hello ${payload.recipientName},\n\nReset your QuickCart password using this single-use link before ${payload.expiresAtIso}:\n${payload.actionUrl ?? ''}\n\nIf you did not request a password reset, you can safely ignore this email.`,
      };
    case 'StaffInvite':
      return {
        channel: 'email',
        subject: 'You are invited to QuickCart Staff',
        body: `Hello ${payload.recipientName},\n\nYou have been invited to join QuickCart as ${payload.invitedRole ?? 'staff'}. Activate your account before ${payload.expiresAtIso}:\n${payload.actionUrl ?? ''}\n\nThis invitation is single-use and tied to your invited email.`,
      };
    case 'PhoneVerify':
      return {
        channel: 'sms',
        body: `QuickCart verification code: ${payload.otpCode ?? ''}. Valid until ${payload.expiresAtIso}. Never share this code.`,
      };
  }
}

async function dispatchEmailViaResend(
  request: EmailDispatchRequest,
  apiKey: string,
  fetchImpl: typeof fetch,
): Promise<void> {
  const response = await fetchImpl('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'Idempotency-Key': request.idempotencyKey,
      'X-Correlation-Id': request.correlationId,
    },
    body: JSON.stringify({
      from: request.from,
      to: [request.to],
      subject: request.subject,
      text: request.text,
    }),
  });

  if (!response.ok) {
    const retryable = response.status === 429 || response.status >= 500;
    throw new AccountMessagingError(
      `Email provider responded with status ${response.status}`,
      retryable ? 'EMAIL_PROVIDER_TEMP_FAIL' : 'EMAIL_PROVIDER_REJECTED',
      retryable,
    );
  }
}

async function dispatchSmsViaTwilio(
  request: SmsDispatchRequest,
  providerKey: string,
  fetchImpl: typeof fetch,
): Promise<void> {
  // Format supported for configured Twilio credentials: "<accountSid>:<authToken>:<fromNumber>"
  const parts = providerKey.split(':');
  if (parts.length < 3 || !parts[0] || !parts[1] || !parts[2]) {
    throw new AccountMessagingError(
      'SMS_PROVIDER_KEY format must be accountSid:authToken:fromNumber',
      'SMS_PROVIDER_INVALID_CONFIG',
      false,
    );
  }
  const [accountSid, authToken, fromNumber] = parts;
  const authHeader = Buffer.from(`${accountSid}:${authToken}`, 'utf8').toString('base64');
  const form = new URLSearchParams({
    To: request.to,
    From: fromNumber,
    Body: request.body,
  });

  const response = await fetchImpl(
    `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Messages.json`,
    {
      method: 'POST',
      headers: {
        Authorization: `Basic ${authHeader}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
    },
  );

  if (!response.ok) {
    const retryable = response.status === 429 || response.status >= 500;
    throw new AccountMessagingError(
      `SMS provider responded with status ${response.status}`,
      retryable ? 'SMS_PROVIDER_TEMP_FAIL' : 'SMS_PROVIDER_REJECTED',
      retryable,
    );
  }
}

export async function dispatchAccountMessage(
  payload: AccountMessageDecryptedPayload,
  config: AccountMessageProviderConfig,
  meta: {
    correlationId: CorrelationId;
    idempotencyKey: string;
  },
): Promise<{ delivered: boolean; mode: 'provider' | 'local_capture' }> {
  const rendered = renderAccountMessageContent(payload);
  const fetchImpl = config.fetchImpl ?? globalThis.fetch;

  if (rendered.channel === 'email') {
    if (!payload.recipientEmail) {
      throw new AccountMessagingError(
        'Recipient email is required for email message dispatch',
        'RECIPIENT_EMAIL_MISSING',
        false,
      );
    }

    if (config.emailProviderKey) {
      await dispatchEmailViaResend(
        {
          to: payload.recipientEmail,
          from: config.emailFrom,
          subject: rendered.subject ?? 'QuickCart Account Notice',
          text: rendered.body,
          correlationId: meta.correlationId,
          idempotencyKey: meta.idempotencyKey,
          purpose: payload.purpose,
        },
        config.emailProviderKey,
        fetchImpl,
      );
      return { delivered: true, mode: 'provider' };
    }

    if (config.environment === 'local' || config.environment === 'test') {
      capturedLocalMessages.push({
        channel: 'email',
        recipient: payload.recipientEmail,
        subject: rendered.subject,
        body: rendered.body,
        purpose: payload.purpose,
        idempotencyKey: meta.idempotencyKey,
        capturedAt: new Date(),
      });
      return { delivered: true, mode: 'local_capture' };
    }

    throw new AccountMessagingError(
      'EMAIL_PROVIDER_KEY is required in this environment',
      'EMAIL_PROVIDER_NOT_CONFIGURED',
      true,
    );
  }

  if (!payload.recipientPhone) {
    throw new AccountMessagingError(
      'Recipient phone is required for SMS message dispatch',
      'RECIPIENT_PHONE_MISSING',
      false,
    );
  }

  if (config.smsProviderKey) {
    await dispatchSmsViaTwilio(
      {
        to: payload.recipientPhone,
        body: rendered.body,
        correlationId: meta.correlationId,
        idempotencyKey: meta.idempotencyKey,
        purpose: payload.purpose,
      },
      config.smsProviderKey,
      fetchImpl,
    );
    return { delivered: true, mode: 'provider' };
  }

  if (config.environment === 'local' || config.environment === 'test') {
    capturedLocalMessages.push({
      channel: 'sms',
      recipient: payload.recipientPhone,
      body: rendered.body,
      purpose: payload.purpose,
      idempotencyKey: meta.idempotencyKey,
      capturedAt: new Date(),
    });
    return { delivered: true, mode: 'local_capture' };
  }

  throw new AccountMessagingError(
    'SMS_PROVIDER_KEY is required in this environment',
    'SMS_PROVIDER_NOT_CONFIGURED',
    true,
  );
}
