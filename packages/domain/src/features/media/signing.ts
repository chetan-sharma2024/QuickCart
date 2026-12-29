import crypto from 'node:crypto';
import { z } from 'zod';
import { MediaPurposeSchema, ObjectIdSchema, type MediaPurpose } from '@quickcart/contracts';
import { MediaDomainError } from './errors.js';

export const DEFAULT_UPLOAD_REF_TTL_SECONDS = 15 * 60;

const UploadRefClaimsSchema = z.strictObject({
  v: z.literal(1),
  actorId: ObjectIdSchema,
  purpose: MediaPurposeSchema,
  imagePublicId: z.string().trim().min(2).max(256),
  imageUrl: z
    .string()
    .trim()
    .min(12)
    .max(1024)
    .refine((val) => val.startsWith('https://'), 'Must be HTTPS'),
  expiresAtMs: z.number().int().positive(),
});

export type SignedUploadRefClaims = z.infer<typeof UploadRefClaimsSchema>;

function signEncodedPayload(encodedPayload: string, hmacKey: string): string {
  return crypto
    .createHmac('sha256', hmacKey)
    .update(`quickcart:upload-ref:v1:${encodedPayload}`, 'utf8')
    .digest('base64url');
}

export function createSignedUploadRef(
  claims: Omit<SignedUploadRefClaims, 'v'>,
  hmacKey: string,
): string {
  const normalized = UploadRefClaimsSchema.parse({
    v: 1,
    ...claims,
  });
  const encoded = Buffer.from(JSON.stringify(normalized), 'utf8').toString('base64url');
  const signature = signEncodedPayload(encoded, hmacKey);
  return `${encoded}.${signature}`;
}

export function verifySignedUploadRef(
  uploadRef: string,
  options: {
    expectedActorId: string;
    expectedPurpose: MediaPurpose;
    hmacKey: string;
    now?: Date;
  },
): SignedUploadRefClaims {
  const trimmed = uploadRef.trim();
  const dotIndex = trimmed.indexOf('.');
  if (dotIndex <= 0 || trimmed.indexOf('.', dotIndex + 1) !== -1) {
    throw new MediaDomainError({
      httpStatus: 400,
      code: 'UPLOAD_REF_INVALID',
      message: 'The uploaded media reference is malformed. Upload the image again.',
    });
  }

  const encoded = trimmed.slice(0, dotIndex);
  const suppliedSig = trimmed.slice(dotIndex + 1);
  const expectedSig = signEncodedPayload(encoded, options.hmacKey);

  const suppliedBuf = Buffer.from(suppliedSig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (
    suppliedBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(suppliedBuf, expectedBuf)
  ) {
    throw new MediaDomainError({
      httpStatus: 400,
      code: 'UPLOAD_REF_INVALID',
      message: 'The uploaded media reference failed verification. Upload the image again.',
    });
  }

  let rawJson: unknown;
  try {
    rawJson = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
  } catch {
    throw new MediaDomainError({
      httpStatus: 400,
      code: 'UPLOAD_REF_INVALID',
      message: 'The uploaded media reference could not be decoded. Upload the image again.',
    });
  }

  const parsed = UploadRefClaimsSchema.safeParse(rawJson);
  if (!parsed.success) {
    throw new MediaDomainError({
      httpStatus: 400,
      code: 'UPLOAD_REF_INVALID',
      message: 'The uploaded media reference is invalid. Upload the image again.',
    });
  }

  if (
    parsed.data.actorId !== options.expectedActorId ||
    parsed.data.purpose !== options.expectedPurpose
  ) {
    throw new MediaDomainError({
      httpStatus: 400,
      code: 'UPLOAD_REF_INVALID',
      message: 'The uploaded media reference does not match this account or upload purpose.',
    });
  }

  const nowMs = (options.now ?? new Date()).getTime();
  if (parsed.data.expiresAtMs <= nowMs) {
    throw new MediaDomainError({
      httpStatus: 409,
      code: 'UPLOAD_REF_EXPIRED',
      message: 'The uploaded media reference expired before saving. Please upload the image again.',
    });
  }

  return parsed.data;
}
