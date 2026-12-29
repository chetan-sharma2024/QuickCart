import crypto from 'node:crypto';
import {
  DEFAULT_MEDIA_MAX_UPLOAD_BYTES,
  type MediaAllowedMimeType,
  type MediaPurpose,
} from '@quickcart/contracts';

export interface CloudinaryMediaConfig {
  cloudName?: string;
  apiKey?: string;
  apiSecret?: string;
  uploadFolder?: string;
  maxUploadBytes?: number;
}

export interface InspectedRasterImage {
  mimeType: MediaAllowedMimeType;
  format: 'jpeg' | 'png' | 'webp';
  bytes: number;
}

export interface UploadedCloudinaryAsset {
  publicId: string;
  secureUrl: string;
  optimizedUrl: string;
  width: number;
  height: number;
  bytes: number;
  format: 'jpeg' | 'png' | 'webp';
  mimeType: MediaAllowedMimeType;
}

export interface CloudinaryDestroyResult {
  publicId: string;
  outcome: 'deleted' | 'not_found';
}

export interface CloudinaryMediaTransport {
  uploadImage(input: {
    cloudName: string;
    apiKey: string;
    apiSecret: string;
    folder: string;
    publicId: string;
    bytes: Uint8Array;
    mimeType: MediaAllowedMimeType;
    fileName?: string;
    timestampSeconds: number;
    fetchImpl?: typeof fetch;
  }): Promise<UploadedCloudinaryAsset>;
  destroyImage(input: {
    cloudName: string;
    apiKey: string;
    apiSecret: string;
    publicId: string;
    timestampSeconds: number;
    fetchImpl?: typeof fetch;
  }): Promise<CloudinaryDestroyResult>;
}

export class CloudinaryMediaError extends Error {
  public readonly code: 'MEDIA_UNAVAILABLE' | 'INVALID_IMAGE' | 'PAYLOAD_TOO_LARGE';
  public readonly httpStatus: number;
  public readonly retryable: boolean;

  public constructor(options: {
    code: 'MEDIA_UNAVAILABLE' | 'INVALID_IMAGE' | 'PAYLOAD_TOO_LARGE';
    httpStatus: number;
    retryable: boolean;
    message: string;
  }) {
    super(options.message);
    this.name = 'CloudinaryMediaError';
    this.code = options.code;
    this.httpStatus = options.httpStatus;
    this.retryable = options.retryable;
  }
}

export function isCloudinaryConfigured(config: CloudinaryMediaConfig): boolean {
  return Boolean(config.cloudName?.trim() && config.apiKey?.trim() && config.apiSecret?.trim());
}

function normalizeDeclaredMimeType(raw?: string): string | undefined {
  if (!raw) {
    return undefined;
  }
  const base = raw.split(';')[0]?.trim().toLowerCase();
  if (!base || base === 'application/octet-stream') {
    return undefined;
  }
  if (base === 'image/jpg') {
    return 'image/jpeg';
  }
  return base;
}

/**
 * Inspects leading binary magic bytes so spoofed MIME headers, SVGs, HTML, PDFs,
 * or polyglot text payloads are rejected regardless of filename or Content-Type.
 */
export function inspectRasterImageBytes(
  bytes: Uint8Array,
  options: { declaredMimeType?: string; maxBytes?: number } = {},
): InspectedRasterImage {
  const maxBytes = options.maxBytes ?? DEFAULT_MEDIA_MAX_UPLOAD_BYTES;
  if (bytes.byteLength === 0) {
    throw new CloudinaryMediaError({
      code: 'INVALID_IMAGE',
      httpStatus: 400,
      retryable: false,
      message: 'Image file cannot be empty.',
    });
  }
  if (bytes.byteLength > maxBytes) {
    throw new CloudinaryMediaError({
      code: 'PAYLOAD_TOO_LARGE',
      httpStatus: 413,
      retryable: false,
      message: `Image exceeds the maximum allowed upload size of ${Math.floor(maxBytes / (1024 * 1024))} MB.`,
    });
  }

  let detected: { format: 'jpeg' | 'png' | 'webp'; mimeType: MediaAllowedMimeType } | null = null;

  // JPEG: FF D8 FF
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    detected = { format: 'jpeg', mimeType: 'image/jpeg' };
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  else if (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    detected = { format: 'png', mimeType: 'image/png' };
  }
  // WebP: RIFF....WEBP
  else if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    detected = { format: 'webp', mimeType: 'image/webp' };
  }

  if (!detected) {
    throw new CloudinaryMediaError({
      code: 'INVALID_IMAGE',
      httpStatus: 400,
      retryable: false,
      message: 'Unsupported image content. Only valid JPEG, PNG, and WebP images are accepted.',
    });
  }

  const normalizedDeclared = normalizeDeclaredMimeType(options.declaredMimeType);
  if (normalizedDeclared && normalizedDeclared !== detected.mimeType) {
    throw new CloudinaryMediaError({
      code: 'INVALID_IMAGE',
      httpStatus: 400,
      retryable: false,
      message: 'Declared image MIME type does not match the inspected image bytes.',
    });
  }

  return {
    mimeType: detected.mimeType,
    format: detected.format,
    bytes: bytes.byteLength,
  };
}

/**
 * Generates Cloudinary's required REST API SHA-1 signature string.
 */
export function buildCloudinarySignature(
  params: Record<string, string | number | boolean | undefined>,
  apiSecret: string,
): string {
  const sortedEntries = Object.entries(params)
    .filter(([, value]) => value !== undefined && value !== '')
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${String(value)}`);
  const baseString = `${sortedEntries.join('&')}${apiSecret}`;
  return crypto.createHash('sha1').update(baseString, 'utf8').digest('hex');
}

export function buildOptimizedCloudinaryDeliveryUrl(
  secureUrl: string,
  cloudName?: string,
  publicId?: string,
  version?: string | number,
): string {
  const trimmed = secureUrl.trim();
  if (trimmed.startsWith('https://') && trimmed.includes('/image/upload/')) {
    if (trimmed.includes('/image/upload/f_auto,q_auto/')) {
      return trimmed;
    }
    return trimmed.replace('/image/upload/', '/image/upload/f_auto,q_auto/');
  }

  if (cloudName && publicId) {
    const versionSegment = version !== undefined ? `v${String(version)}/` : '';
    return `https://res.cloudinary.com/${encodeURIComponent(cloudName)}/image/upload/f_auto,q_auto/${versionSegment}${publicId}`;
  }

  if (!trimmed.startsWith('https://')) {
    throw new CloudinaryMediaError({
      code: 'MEDIA_UNAVAILABLE',
      httpStatus: 503,
      retryable: true,
      message: 'Media provider returned an invalid non-HTTPS asset URL.',
    });
  }
  return trimmed;
}

function mapFormatToMimeType(format: string, fallback: MediaAllowedMimeType): MediaAllowedMimeType {
  const lower = format.trim().toLowerCase();
  if (lower === 'jpg' || lower === 'jpeg') {
    return 'image/jpeg';
  }
  if (lower === 'png') {
    return 'image/png';
  }
  if (lower === 'webp') {
    return 'image/webp';
  }
  return fallback;
}

export const defaultCloudinaryMediaTransport: CloudinaryMediaTransport = {
  async uploadImage(input) {
    const fetchFn = input.fetchImpl ?? globalThis.fetch;
    if (typeof fetchFn !== 'function') {
      throw new CloudinaryMediaError({
        code: 'MEDIA_UNAVAILABLE',
        httpStatus: 503,
        retryable: true,
        message: 'Media upload transport is unavailable.',
      });
    }

    const signature = buildCloudinarySignature(
      {
        folder: input.folder,
        public_id: input.publicId,
        timestamp: input.timestampSeconds,
      },
      input.apiSecret,
    );

    const formData = new FormData();
    const copyBuffer = Uint8Array.from(input.bytes);
    formData.append(
      'file',
      new Blob([copyBuffer], { type: input.mimeType }),
      input.fileName?.trim() || `${input.publicId}.${input.mimeType.split('/')[1] ?? 'img'}`,
    );
    formData.append('api_key', input.apiKey);
    formData.append('timestamp', String(input.timestampSeconds));
    formData.append('folder', input.folder);
    formData.append('public_id', input.publicId);
    formData.append('signature', signature);

    let response: Response;
    try {
      response = await fetchFn(
        `https://api.cloudinary.com/v1_1/${encodeURIComponent(input.cloudName)}/image/upload`,
        {
          method: 'POST',
          body: formData,
          signal: AbortSignal.timeout(15_000),
        },
      );
    } catch {
      throw new CloudinaryMediaError({
        code: 'MEDIA_UNAVAILABLE',
        httpStatus: 503,
        retryable: true,
        message: 'Media storage service could not be reached. Please try again.',
      });
    }

    if (!response.ok) {
      const retryable = response.status >= 500 || response.status === 429;
      if (response.status === 400) {
        throw new CloudinaryMediaError({
          code: 'INVALID_IMAGE',
          httpStatus: 400,
          retryable: false,
          message: 'Media storage rejected the uploaded image file.',
        });
      }
      throw new CloudinaryMediaError({
        code: 'MEDIA_UNAVAILABLE',
        httpStatus: 503,
        retryable,
        message: 'Media storage service is temporarily unavailable.',
      });
    }

    const body = (await response.json()) as {
      public_id?: unknown;
      secure_url?: unknown;
      version?: unknown;
      width?: unknown;
      height?: unknown;
      bytes?: unknown;
      format?: unknown;
    };

    const resolvedPublicId =
      typeof body.public_id === 'string' && body.public_id.trim().length > 0
        ? body.public_id.trim()
        : '';
    const secureUrl =
      typeof body.secure_url === 'string' && body.secure_url.startsWith('https://')
        ? body.secure_url
        : '';

    if (!resolvedPublicId || !secureUrl) {
      throw new CloudinaryMediaError({
        code: 'MEDIA_UNAVAILABLE',
        httpStatus: 503,
        retryable: true,
        message: 'Media storage returned an incomplete asset response.',
      });
    }

    const formatStr = typeof body.format === 'string' ? body.format.toLowerCase() : 'png';
    const format: 'jpeg' | 'png' | 'webp' =
      formatStr === 'jpg' || formatStr === 'jpeg' ? 'jpeg' : formatStr === 'webp' ? 'webp' : 'png';

    return {
      publicId: resolvedPublicId,
      secureUrl,
      optimizedUrl: buildOptimizedCloudinaryDeliveryUrl(
        secureUrl,
        input.cloudName,
        resolvedPublicId,
        typeof body.version === 'number' || typeof body.version === 'string'
          ? body.version
          : undefined,
      ),
      width: typeof body.width === 'number' && body.width > 0 ? Math.trunc(body.width) : 1,
      height: typeof body.height === 'number' && body.height > 0 ? Math.trunc(body.height) : 1,
      bytes:
        typeof body.bytes === 'number' && body.bytes > 0
          ? Math.trunc(body.bytes)
          : input.bytes.byteLength,
      format,
      mimeType: mapFormatToMimeType(format, input.mimeType),
    };
  },

  async destroyImage(input) {
    const fetchFn = input.fetchImpl ?? globalThis.fetch;
    if (typeof fetchFn !== 'function') {
      throw new CloudinaryMediaError({
        code: 'MEDIA_UNAVAILABLE',
        httpStatus: 503,
        retryable: true,
        message: 'Media cleanup transport is unavailable.',
      });
    }

    const signature = buildCloudinarySignature(
      {
        invalidate: true,
        public_id: input.publicId,
        timestamp: input.timestampSeconds,
      },
      input.apiSecret,
    );

    const formBody = new URLSearchParams();
    formBody.set('public_id', input.publicId);
    formBody.set('invalidate', 'true');
    formBody.set('timestamp', String(input.timestampSeconds));
    formBody.set('api_key', input.apiKey);
    formDataAppendSafe(formBody, 'signature', signature);

    let response: Response;
    try {
      response = await fetchFn(
        `https://api.cloudinary.com/v1_1/${encodeURIComponent(input.cloudName)}/image/destroy`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8',
          },
          body: formBody.toString(),
          signal: AbortSignal.timeout(15_000),
        },
      );
    } catch {
      throw new CloudinaryMediaError({
        code: 'MEDIA_UNAVAILABLE',
        httpStatus: 503,
        retryable: true,
        message: 'Media cleanup service could not be reached.',
      });
    }

    if (!response.ok) {
      const retryable = response.status >= 500 || response.status === 429;
      throw new CloudinaryMediaError({
        code: 'MEDIA_UNAVAILABLE',
        httpStatus: 503,
        retryable,
        message: 'Media cleanup service returned an error.',
      });
    }

    const body = (await response.json()) as { result?: unknown };
    const resultStr = typeof body.result === 'string' ? body.result.toLowerCase() : 'ok';
    return {
      publicId: input.publicId,
      outcome: resultStr === 'not found' ? 'not_found' : 'deleted',
    };
  },
};

function formDataAppendSafe(params: URLSearchParams, key: string, value: string): void {
  params.set(key, value);
}

export async function uploadImageToCloudinary(
  input: {
    purpose: MediaPurpose;
    bytes: Uint8Array;
    declaredMimeType?: string;
    fileName?: string;
    now?: Date;
  },
  config: CloudinaryMediaConfig,
  options: {
    transport?: CloudinaryMediaTransport;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<UploadedCloudinaryAsset> {
  const inspected = inspectRasterImageBytes(input.bytes, {
    ...(input.declaredMimeType ? { declaredMimeType: input.declaredMimeType } : {}),
    ...(config.maxUploadBytes ? { maxBytes: config.maxUploadBytes } : {}),
  });

  if (!isCloudinaryConfigured(config)) {
    throw new CloudinaryMediaError({
      code: 'MEDIA_UNAVAILABLE',
      httpStatus: 503,
      retryable: true,
      message:
        'Media uploads are unavailable because Cloudinary credentials are not configured on the server.',
    });
  }

  const rootFolder = (config.uploadFolder?.trim() || 'quickcart').replace(/[^a-zA-Z0-9_-]/g, '');
  const folder = `${rootFolder}/${input.purpose}`;
  const leafId = crypto.randomUUID();
  const timestampSeconds = Math.floor((input.now ?? new Date()).getTime() / 1000);
  const transport = options.transport ?? defaultCloudinaryMediaTransport;

  return transport.uploadImage({
    cloudName: config.cloudName!.trim(),
    apiKey: config.apiKey!.trim(),
    apiSecret: config.apiSecret!.trim(),
    folder,
    publicId: leafId,
    bytes: input.bytes,
    mimeType: inspected.mimeType,
    ...(input.fileName ? { fileName: input.fileName } : {}),
    timestampSeconds,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });
}

export async function destroyImageFromCloudinary(
  publicId: string,
  config: CloudinaryMediaConfig,
  options: {
    now?: Date;
    transport?: CloudinaryMediaTransport;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<CloudinaryDestroyResult> {
  const trimmedPublicId = publicId.trim();
  if (!trimmedPublicId) {
    throw new CloudinaryMediaError({
      code: 'INVALID_IMAGE',
      httpStatus: 400,
      retryable: false,
      message: 'Media public ID is required for cleanup.',
    });
  }

  if (!isCloudinaryConfigured(config)) {
    throw new CloudinaryMediaError({
      code: 'MEDIA_UNAVAILABLE',
      httpStatus: 503,
      retryable: true,
      message: 'Cloudinary credentials are not configured for media cleanup.',
    });
  }

  const timestampSeconds = Math.floor((options.now ?? new Date()).getTime() / 1000);
  const transport = options.transport ?? defaultCloudinaryMediaTransport;

  return transport.destroyImage({
    cloudName: config.cloudName!.trim(),
    apiKey: config.apiKey!.trim(),
    apiSecret: config.apiSecret!.trim(),
    publicId: trimmedPublicId,
    timestampSeconds,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });
}
