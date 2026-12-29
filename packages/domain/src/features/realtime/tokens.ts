import crypto from 'node:crypto';
import {
  DEFAULT_SOCKET_TOKEN_TTL_SECONDS,
  SOCKET_TOKEN_AUDIENCE,
  SOCKET_TOKEN_ISSUER,
  SocketTokenClaimsSchema,
  type SocketTokenClaims,
  type SocketTokenResponseDto,
  type UserRole,
} from '@quickcart/contracts';
import { RealtimeDomainError } from './errors.js';

const CLOCK_SKEW_LEEWAY_SECONDS = 30;
const PEM_PRIVATE_PREFIX = '-----BEGIN PRIVATE KEY-----';
const PEM_PUBLIC_PREFIX = '-----BEGIN PUBLIC KEY-----';

export interface MintSocketTokenInput {
  userId: string;
  sessionId: string;
  sessionVersion: number;
  role: UserRole;
  signingKey: string;
  ttlSeconds?: number;
  now?: Date;
}

export interface MintedSocketTokenResult extends SocketTokenResponseDto {
  claims: SocketTokenClaims;
}

export interface VerifySocketTokenOptions {
  verifyKey: string;
  now?: Date;
}

interface JwtHeader {
  alg?: unknown;
  typ?: unknown;
}

function encodeBase64Url(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buf.toString('base64url');
}

function decodeBase64UrlToBuffer(segment: string): Buffer {
  if (!/^[A-Za-z0-9_-]+$/.test(segment)) {
    throw new RealtimeDomainError({
      httpStatus: 401,
      code: 'INVALID_SOCKET_TOKEN',
      message: 'Socket token contains invalid characters.',
    });
  }
  return Buffer.from(segment, 'base64url');
}

function decodeBase64UrlJson(segment: string): unknown {
  const raw = decodeBase64UrlToBuffer(segment).toString('utf8');
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new RealtimeDomainError({
      httpStatus: 401,
      code: 'INVALID_SOCKET_TOKEN',
      message: 'Socket token payload is malformed.',
    });
  }
}

function isEd25519PrivateKeyPem(key: string): boolean {
  return key.trimStart().startsWith(PEM_PRIVATE_PREFIX);
}

function isEd25519PublicKeyPem(key: string): boolean {
  return key.trimStart().startsWith(PEM_PUBLIC_PREFIX);
}

function assertMinimumKeyMaterial(key: string, label: string): string {
  const trimmed = key.trim();
  if (trimmed.length < 32) {
    throw new Error(`${label} must be configured with at least 32 characters.`);
  }
  return trimmed;
}

/**
 * Derive an ephemeral Ed25519 verification key or pass through an HMAC secret.
 * Used when `apps/realtime` needs to extract a public verification key from a PEM
 * or accept a standalone public key / symmetric secret.
 */
export function derivePublicVerifyKeyIfPrivatePem(key: string): string {
  const trimmed = key.trim();
  if (!isEd25519PrivateKeyPem(trimmed)) {
    return trimmed;
  }
  const privateKeyObj = crypto.createPrivateKey(trimmed);
  const publicKeyObj = crypto.createPublicKey(privateKeyObj);
  return publicKeyObj.export({ type: 'spki', format: 'pem' }).toString();
}

export function generateEd25519SocketKeyPair(): { privateKeyPem: string; publicKeyPem: string } {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519', {
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  return {
    privateKeyPem: privateKey,
    publicKeyPem: publicKey,
  };
}

const LOCAL_TEST_ONLY_SOCKET_KEY = 'quickcart-local-test-only-socket-token-hmac-key-v1';

export function resolveSocketKeyMaterial(
  configuredKey: string | undefined,
  environment: string,
  label: 'SOCKET_TOKEN_SIGNING_KEY' | 'SOCKET_TOKEN_VERIFY_KEY',
): string {
  const trimmed = configuredKey?.trim();
  if (trimmed && trimmed.length >= 32) {
    return trimmed;
  }
  if (environment !== 'local' && environment !== 'test') {
    throw new Error(`${label} (>= 32 chars) is required outside local/test environments.`);
  }
  return LOCAL_TEST_ONLY_SOCKET_KEY;
}

export function mintSocketToken(input: MintSocketTokenInput): MintedSocketTokenResult {
  const signingKey = assertMinimumKeyMaterial(input.signingKey, 'SOCKET_TOKEN_SIGNING_KEY');
  const now = input.now ?? new Date();
  const ttlSeconds = Math.max(
    30,
    Math.min(900, Math.floor(input.ttlSeconds ?? DEFAULT_SOCKET_TOKEN_TTL_SECONDS)),
  );
  const iat = Math.floor(now.getTime() / 1000);
  const exp = iat + ttlSeconds;

  const claims = SocketTokenClaimsSchema.parse({
    iss: SOCKET_TOKEN_ISSUER,
    aud: SOCKET_TOKEN_AUDIENCE,
    sub: input.userId,
    sid: input.sessionId,
    sv: input.sessionVersion,
    role: input.role,
    jti: crypto.randomUUID(),
    iat,
    exp,
  });

  const isEdDsa = isEd25519PrivateKeyPem(signingKey);
  const headerSegment = encodeBase64Url(
    JSON.stringify({
      alg: isEdDsa ? 'EdDSA' : 'HS256',
      typ: 'JWT',
    }),
  );
  const payloadSegment = encodeBase64Url(JSON.stringify(claims));
  const signingInput = `${headerSegment}.${payloadSegment}`;

  let signatureSegment: string;
  if (isEdDsa) {
    const keyObject = crypto.createPrivateKey(signingKey);
    if (keyObject.asymmetricKeyType !== 'ed25519') {
      throw new Error('SOCKET_TOKEN_SIGNING_KEY PEM must use an Ed25519 private key.');
    }
    const sigBuffer = crypto.sign(null, Buffer.from(signingInput, 'utf8'), keyObject);
    signatureSegment = encodeBase64Url(sigBuffer);
  } else {
    const mac = crypto.createHmac('sha256', signingKey).update(signingInput, 'utf8').digest();
    signatureSegment = encodeBase64Url(mac);
  }

  return {
    token: `${signingInput}.${signatureSegment}`,
    expiresAt: new Date(exp * 1000).toISOString(),
    claims,
  };
}

export function verifySocketTokenClaims(
  rawToken: unknown,
  options: VerifySocketTokenOptions,
): SocketTokenClaims {
  if (typeof rawToken !== 'string' || rawToken.trim().length < 32 || rawToken.length > 4096) {
    throw new RealtimeDomainError({
      httpStatus: 401,
      code: 'INVALID_SOCKET_TOKEN',
      message: 'A valid socket authentication token is required.',
    });
  }

  const trimmedToken = rawToken.trim();
  const segments = trimmedToken.split('.');
  if (segments.length !== 3 || !segments[0] || !segments[1] || !segments[2]) {
    throw new RealtimeDomainError({
      httpStatus: 401,
      code: 'INVALID_SOCKET_TOKEN',
      message: 'Socket token format is invalid.',
    });
  }

  const [headerSegment, payloadSegment, signatureSegment] = segments;
  const headerRaw = decodeBase64UrlJson(headerSegment);
  if (typeof headerRaw !== 'object' || headerRaw === null || Array.isArray(headerRaw)) {
    throw new RealtimeDomainError({
      httpStatus: 401,
      code: 'INVALID_SOCKET_TOKEN',
      message: 'Socket token header is invalid.',
    });
  }

  const header = headerRaw as JwtHeader;
  if (header.typ !== 'JWT') {
    throw new RealtimeDomainError({
      httpStatus: 401,
      code: 'INVALID_SOCKET_TOKEN',
      message: 'Socket token type is invalid.',
    });
  }

  const verifyKey = assertMinimumKeyMaterial(options.verifyKey, 'SOCKET_TOKEN_VERIFY_KEY');
  const signingInputBuffer = Buffer.from(`${headerSegment}.${payloadSegment}`, 'utf8');
  const signatureBytes = decodeBase64UrlToBuffer(signatureSegment);

  // Algorithm pinning by verification key material type prevents alg=none and key-confusion attacks.
  if (isEd25519PublicKeyPem(verifyKey) || isEd25519PrivateKeyPem(verifyKey)) {
    if (header.alg !== 'EdDSA') {
      throw new RealtimeDomainError({
        httpStatus: 401,
        code: 'INVALID_SOCKET_TOKEN',
        message: 'Socket token signing algorithm does not match verification key.',
      });
    }
    const normalizedPem = isEd25519PrivateKeyPem(verifyKey)
      ? derivePublicVerifyKeyIfPrivatePem(verifyKey)
      : verifyKey;
    const publicKey = crypto.createPublicKey(normalizedPem);
    if (publicKey.asymmetricKeyType !== 'ed25519') {
      throw new RealtimeDomainError({
        httpStatus: 401,
        code: 'INVALID_SOCKET_TOKEN',
        message: 'Socket verification key algorithm is unsupported.',
      });
    }
    const verified = crypto.verify(null, signingInputBuffer, publicKey, signatureBytes);
    if (!verified) {
      throw new RealtimeDomainError({
        httpStatus: 401,
        code: 'INVALID_SOCKET_TOKEN',
        message: 'Socket token signature is invalid.',
      });
    }
  } else {
    if (header.alg !== 'HS256') {
      throw new RealtimeDomainError({
        httpStatus: 401,
        code: 'INVALID_SOCKET_TOKEN',
        message: 'Socket token signing algorithm does not match verification key.',
      });
    }
    const expectedMac = crypto.createHmac('sha256', verifyKey).update(signingInputBuffer).digest();
    if (
      signatureBytes.length !== expectedMac.length ||
      !crypto.timingSafeEqual(signatureBytes, expectedMac)
    ) {
      throw new RealtimeDomainError({
        httpStatus: 401,
        code: 'INVALID_SOCKET_TOKEN',
        message: 'Socket token signature is invalid.',
      });
    }
  }

  const payloadRaw = decodeBase64UrlJson(payloadSegment);
  const parsedClaims = SocketTokenClaimsSchema.safeParse(payloadRaw);
  if (!parsedClaims.success) {
    throw new RealtimeDomainError({
      httpStatus: 401,
      code: 'INVALID_SOCKET_TOKEN',
      message: 'Socket token claims failed validation.',
    });
  }

  const claims = parsedClaims.data;
  const nowSec = Math.floor((options.now ?? new Date()).getTime() / 1000);

  if (claims.iat > nowSec + CLOCK_SKEW_LEEWAY_SECONDS) {
    throw new RealtimeDomainError({
      httpStatus: 401,
      code: 'INVALID_SOCKET_TOKEN',
      message: 'Socket token issued-at timestamp is not yet valid.',
    });
  }

  if (claims.exp <= nowSec) {
    throw new RealtimeDomainError({
      httpStatus: 401,
      code: 'TOKEN_EXPIRED',
      message: 'Socket token has expired.',
    });
  }

  return claims;
}
