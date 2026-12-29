import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import {
  ObjectIdSchema,
  type AccountTokenPurpose,
  type DeploymentEnvironment,
  type UserRole,
  type UserStatus,
} from '@quickcart/contracts';

const LOCAL_TOKEN_HMAC_KEY = 'quickcart-local-test-only-account-token-hmac-key-v1';
const LOCAL_TOKEN_KEY_ID = 'local-hmac-v1';

// Valid bcrypt hash of a non-secret random string used purely for constant-time missing-user compare.
export const DUMMY_BCRYPT_HASH = '$2b$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy';

export interface TokenHmacConfig {
  environment: DeploymentEnvironment;
  hmacKey?: string;
  keyId?: string;
}

export async function hashPassword(password: string, cost: number): Promise<string> {
  return bcrypt.hash(password, cost);
}

export async function verifyPassword(password: string, passwordHash: string): Promise<boolean> {
  return bcrypt.compare(password, passwordHash);
}

export async function verifyPasswordConstantTime(
  password: string,
  passwordHash: string | undefined,
): Promise<boolean> {
  if (!passwordHash) {
    await bcrypt.compare(password, DUMMY_BCRYPT_HASH);
    return false;
  }
  return bcrypt.compare(password, passwordHash);
}

export function generateOpaqueToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function generateSessionId(): string {
  return `${crypto.randomUUID()}.${crypto.randomBytes(16).toString('base64url')}`;
}

export function generateNumericOtp(): string {
  return crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');
}

function resolveHmacKey(config: TokenHmacConfig): { key: string; keyId: string } {
  const configured = config.hmacKey?.trim();
  if (configured && configured.length > 0) {
    return {
      key: configured,
      keyId: config.keyId ?? 'env-hmac-v1',
    };
  }
  if (config.environment !== 'local' && config.environment !== 'test') {
    throw new Error('ACCOUNT_TOKEN_HMAC_KEY is required outside local/test environments');
  }
  return {
    key: LOCAL_TOKEN_HMAC_KEY,
    keyId: config.keyId ?? LOCAL_TOKEN_KEY_ID,
  };
}

export function computeAccountTokenDigest(
  input: {
    secret: string;
    purpose: AccountTokenPurpose;
    userId?: string;
    targetKey?: string;
  },
  config: TokenHmacConfig,
): { digest: string; keyId: string } {
  const { key, keyId } = resolveHmacKey(config);
  const hmac = crypto.createHmac('sha256', key);
  const canonicalScope = [
    'qc-account-token-v1',
    input.purpose,
    input.purpose === 'PhoneVerify' ? (input.userId ?? '') : '',
    input.purpose === 'PhoneVerify' ? (input.targetKey ?? '') : '',
    input.secret,
  ].join('|');
  hmac.update(canonicalScope);
  return {
    digest: hmac.digest('hex'),
    keyId,
  };
}

export function timingSafeCompareStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

export interface AdminUsersCursorPayload {
  createdAtIso: string;
  id: string;
  filterDigest: string;
}

export function computeAdminFilterDigest(filters: {
  role?: UserRole;
  status?: UserStatus;
  q?: string;
}): string {
  return crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        role: filters.role ?? null,
        status: filters.status ?? null,
        q: filters.q?.trim() ?? null,
      }),
    )
    .digest('hex')
    .slice(0, 16);
}

export function encodeAdminUsersCursor(payload: AdminUsersCursorPayload): string {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

export function decodeAdminUsersCursor(
  cursor: string,
  expectedFilterDigest: string,
): { createdAt: Date; id: string } | null {
  try {
    const raw = Buffer.from(cursor, 'base64url').toString('utf8');
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) {
      return null;
    }
    const obj = parsed as Record<string, unknown>;
    if (
      typeof obj.createdAtIso !== 'string' ||
      typeof obj.id !== 'string' ||
      typeof obj.filterDigest !== 'string'
    ) {
      return null;
    }
    if (obj.filterDigest !== expectedFilterDigest) {
      return null;
    }
    const idParsed = ObjectIdSchema.safeParse(obj.id);
    if (!idParsed.success) {
      return null;
    }
    const date = new Date(obj.createdAtIso);
    if (Number.isNaN(date.getTime())) {
      return null;
    }
    return {
      createdAt: date,
      id: idParsed.data,
    };
  } catch {
    return null;
  }
}
