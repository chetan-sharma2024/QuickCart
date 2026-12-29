import crypto from 'node:crypto';
import { DispatchDomainError } from './errors.js';

export const DEFAULT_OTP_ENCRYPTION_KEY_ID = 'enc-v1';
export const DEFAULT_OTP_HMAC_KEY_ID = 'hmac-v1';

export interface EncryptedOtpPayload {
  ciphertext: string;
  nonce: string;
  authTag: string;
  verifier: string;
  encryptionKeyId: string;
  verifierKeyId: string;
  codeVersion: number;
}

export interface OtpEncryptionKeyringInput {
  otpEncryptionKey?: string | undefined;
  encryptionKeyId?: string | undefined;
  previousOtpEncryptionKey?: string | undefined;
  previousEncryptionKeyId?: string | undefined;
}

export interface OtpHmacKeyringInput {
  otpHmacKey?: string | undefined;
  verifierKeyId?: string | undefined;
  previousOtpHmacKey?: string | undefined;
  previousVerifierKeyId?: string | undefined;
}

export function generateSixDigitDeliveryOtp(): string {
  return crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');
}

export function assertOtpCryptoKeysConfigured(params: {
  otpEncryptionKey?: string | undefined;
  otpHmacKey?: string | undefined;
}): { otpEncryptionKey: string; otpHmacKey: string } {
  const encKey = params.otpEncryptionKey?.trim();
  const hmacKey = params.otpHmacKey?.trim();

  if (!encKey || encKey.length < 32 || !hmacKey || hmacKey.length < 32) {
    throw new DispatchDomainError({
      httpStatus: 503,
      code: 'UNAVAILABLE',
      message:
        'Delivery OTP key configuration (OTP_ENCRYPTION_KEY and OTP_HMAC_KEY) is unavailable.',
    });
  }

  return {
    otpEncryptionKey: encKey,
    otpHmacKey: hmacKey,
  };
}

export function resolveEncryptionKeyForId(
  keyring: OtpEncryptionKeyringInput,
  storedKeyId?: string,
): string {
  const targetKeyId = storedKeyId?.trim() || DEFAULT_OTP_ENCRYPTION_KEY_ID;
  const activeKeyId = keyring.encryptionKeyId?.trim() || DEFAULT_OTP_ENCRYPTION_KEY_ID;
  const activeKey = keyring.otpEncryptionKey?.trim();

  if (targetKeyId === activeKeyId) {
    if (!activeKey || activeKey.length < 32) {
      throw new DispatchDomainError({
        httpStatus: 503,
        code: 'UNAVAILABLE',
        message: 'Required OTP encryption key is not configured.',
      });
    }
    return activeKey;
  }

  const previousKeyId = keyring.previousEncryptionKeyId?.trim();
  const previousKey = keyring.previousOtpEncryptionKey?.trim();
  if (previousKeyId && targetKeyId === previousKeyId && previousKey && previousKey.length >= 32) {
    return previousKey;
  }

  throw new DispatchDomainError({
    httpStatus: 503,
    code: 'UNAVAILABLE',
    message: `Delivery OTP encryption key "${targetKeyId}" is unavailable in current keyring.`,
  });
}

export function resolveHmacKeyForId(keyring: OtpHmacKeyringInput, storedKeyId?: string): string {
  const targetKeyId = storedKeyId?.trim() || DEFAULT_OTP_HMAC_KEY_ID;
  const activeKeyId = keyring.verifierKeyId?.trim() || DEFAULT_OTP_HMAC_KEY_ID;
  const activeKey = keyring.otpHmacKey?.trim();

  if (targetKeyId === activeKeyId) {
    if (!activeKey || activeKey.length < 32) {
      throw new DispatchDomainError({
        httpStatus: 503,
        code: 'UNAVAILABLE',
        message: 'Required OTP HMAC key is not configured.',
      });
    }
    return activeKey;
  }

  const previousKeyId = keyring.previousVerifierKeyId?.trim();
  const previousKey = keyring.previousOtpHmacKey?.trim();
  if (previousKeyId && targetKeyId === previousKeyId && previousKey && previousKey.length >= 32) {
    return previousKey;
  }

  throw new DispatchDomainError({
    httpStatus: 503,
    code: 'UNAVAILABLE',
    message: `Delivery OTP HMAC verifier key "${targetKeyId}" is unavailable in current keyring.`,
  });
}

export function deriveOtpAes256Key(otpEncryptionKey: string): Buffer {
  const trimmed = otpEncryptionKey.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }
  return crypto.createHash('sha256').update(trimmed, 'utf8').digest();
}

function buildOtpAad(input: {
  orderId: string;
  assignmentId: string;
  customerId: string;
  codeVersion: number;
}): Buffer {
  return Buffer.from(
    `qc-delivery-otp-aad-v1|${input.orderId}|${input.assignmentId}|${input.customerId}|v${input.codeVersion}`,
    'utf8',
  );
}

export function computeDeliveryOtpVerifier(input: {
  code: string;
  orderId: string;
  assignmentId: string;
  codeVersion: number;
  otpHmacKey: string;
}): string {
  return crypto
    .createHmac('sha256', input.otpHmacKey.trim())
    .update(
      `qc-delivery-otp-verifier-v1|${input.orderId}|${input.assignmentId}|v${input.codeVersion}|${input.code}`,
      'utf8',
    )
    .digest('hex');
}

export function encryptAndProtectDeliveryOtp(input: {
  code: string;
  orderId: string;
  assignmentId: string;
  customerId: string;
  otpEncryptionKey: string;
  otpHmacKey: string;
  encryptionKeyId?: string;
  verifierKeyId?: string;
  codeVersion?: number;
}): EncryptedOtpPayload {
  const codeVersion = input.codeVersion ?? 1;
  const encryptionKeyId = input.encryptionKeyId?.trim() || DEFAULT_OTP_ENCRYPTION_KEY_ID;
  const verifierKeyId = input.verifierKeyId?.trim() || DEFAULT_OTP_HMAC_KEY_ID;
  const key = deriveOtpAes256Key(input.otpEncryptionKey);
  const nonce = crypto.randomBytes(12);
  const aad = buildOtpAad({
    orderId: input.orderId,
    assignmentId: input.assignmentId,
    customerId: input.customerId,
    codeVersion,
  });

  const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(aad);
  const encrypted = Buffer.concat([cipher.update(input.code, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  const verifier = computeDeliveryOtpVerifier({
    code: input.code,
    orderId: input.orderId,
    assignmentId: input.assignmentId,
    codeVersion,
    otpHmacKey: input.otpHmacKey,
  });

  return {
    ciphertext: encrypted.toString('base64url'),
    nonce: nonce.toString('base64url'),
    authTag: authTag.toString('base64url'),
    verifier,
    encryptionKeyId,
    verifierKeyId,
    codeVersion,
  };
}

export function decryptDeliveryOtpCode(input: {
  ciphertext: string;
  nonce: string;
  authTag: string;
  orderId: string;
  assignmentId: string;
  customerId: string;
  codeVersion: number;
  storedEncryptionKeyId?: string;
  otpEncryptionKey?: string;
  activeEncryptionKeyId?: string;
  previousOtpEncryptionKey?: string;
  previousEncryptionKeyId?: string;
}): string {
  const resolvedKey = resolveEncryptionKeyForId(
    {
      otpEncryptionKey: input.otpEncryptionKey,
      encryptionKeyId: input.activeEncryptionKeyId ?? input.storedEncryptionKeyId,
      previousOtpEncryptionKey: input.previousOtpEncryptionKey,
      previousEncryptionKeyId: input.previousEncryptionKeyId,
    },
    input.storedEncryptionKeyId,
  );
  const key = deriveOtpAes256Key(resolvedKey);
  const nonce = Buffer.from(input.nonce, 'base64url');
  const authTag = Buffer.from(input.authTag, 'base64url');
  const ciphertext = Buffer.from(input.ciphertext, 'base64url');
  const aad = buildOtpAad({
    orderId: input.orderId,
    assignmentId: input.assignmentId,
    customerId: input.customerId,
    codeVersion: input.codeVersion,
  });

  const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce);
  decipher.setAAD(aad);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString('utf8');
}

export function verifyDeliveryOtpCode(input: {
  candidateCode: string;
  orderId: string;
  assignmentId: string;
  codeVersion: number;
  expectedVerifier: string;
  storedVerifierKeyId?: string;
  otpHmacKey?: string;
  activeVerifierKeyId?: string;
  previousOtpHmacKey?: string;
  previousVerifierKeyId?: string;
}): boolean {
  const resolvedKey = resolveHmacKeyForId(
    {
      otpHmacKey: input.otpHmacKey,
      verifierKeyId: input.activeVerifierKeyId ?? input.storedVerifierKeyId,
      previousOtpHmacKey: input.previousOtpHmacKey,
      previousVerifierKeyId: input.previousVerifierKeyId,
    },
    input.storedVerifierKeyId,
  );
  const computed = computeDeliveryOtpVerifier({
    code: input.candidateCode.trim(),
    orderId: input.orderId,
    assignmentId: input.assignmentId,
    codeVersion: input.codeVersion,
    otpHmacKey: resolvedKey,
  });
  const left = Buffer.from(computed, 'utf8');
  const right = Buffer.from(input.expectedVerifier, 'utf8');
  if (left.length !== right.length) {
    return false;
  }
  return crypto.timingSafeEqual(left, right);
}
