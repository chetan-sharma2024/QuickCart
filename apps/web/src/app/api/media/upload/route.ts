import type { NextRequest } from 'next/server';
import {
  CORRELATION_ID_HEADER,
  MediaPurposeSchema,
  resolveCorrelationId,
} from '@quickcart/contracts';
import { MediaDomainError, uploadValidatedMedia } from '@quickcart/domain';
import {
  assertSameOriginRequest,
  buildIdentityErrorResponse,
  buildIdentityJsonResponse,
  buildMediaUploadContext,
  getWebRuntimeEnv,
} from '@/lib/server/identity-context';
import { requireVerifiedApiSession } from '@/lib/server/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * API-018: Validated binary raster upload to Cloudinary returning a signed `uploadRef`
 * for profile avatars (`purpose=avatar`), catalog products (`purpose=product`),
 * or manual refund photo evidence (`purpose=refund_evidence`).
 */
export async function POST(request: NextRequest) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const env = getWebRuntimeEnv();
    assertSameOriginRequest(request, env.APP_ORIGIN);

    const { session } = await requireVerifiedApiSession(request, {
      allowPendingActivation: true,
    });

    const contentType = request.headers.get('content-type') ?? '';
    if (!contentType.toLowerCase().includes('multipart/form-data')) {
      throw new MediaDomainError({
        httpStatus: 415,
        code: 'VALIDATION_ERROR',
        message: 'Upload requests must use multipart/form-data.',
      });
    }

    let formData: FormData;
    try {
      formData = await request.formData();
    } catch {
      throw new MediaDomainError({
        httpStatus: 400,
        code: 'VALIDATION_ERROR',
        message: 'Could not read uploaded form data.',
      });
    }

    const rawPurpose = formData.get('purpose');
    const parsedPurpose = MediaPurposeSchema.safeParse(
      typeof rawPurpose === 'string' ? rawPurpose.trim() : '',
    );
    if (!parsedPurpose.success) {
      throw new MediaDomainError({
        httpStatus: 400,
        code: 'VALIDATION_ERROR',
        message: 'Upload purpose must be "avatar", "product", or "refund_evidence".',
        details: [
          {
            field: 'purpose',
            code: 'VALIDATION_ERROR',
            message: 'Specify purpose as "avatar", "product", or "refund_evidence".',
          },
        ],
      });
    }

    const rawFile = formData.get('file');
    if (!rawFile || typeof rawFile === 'string') {
      throw new MediaDomainError({
        httpStatus: 400,
        code: 'INVALID_IMAGE',
        message: 'An image file is required in the "file" field.',
        details: [
          {
            field: 'file',
            code: 'INVALID_IMAGE',
            message: 'Attach a valid JPEG, PNG, or WebP image file.',
          },
        ],
      });
    }

    if (rawFile.size > env.MEDIA_MAX_UPLOAD_BYTES) {
      throw new MediaDomainError({
        httpStatus: 413,
        code: 'PAYLOAD_TOO_LARGE',
        message: `Image exceeds the maximum allowed upload size of ${Math.floor(env.MEDIA_MAX_UPLOAD_BYTES / (1024 * 1024))} MB.`,
        details: [
          {
            field: 'file',
            code: 'PAYLOAD_TOO_LARGE',
            message: `Maximum upload size is ${env.MEDIA_MAX_UPLOAD_BYTES} bytes.`,
          },
        ],
      });
    }

    const bytes = new Uint8Array(await rawFile.arrayBuffer());
    const result = await uploadValidatedMedia(
      {
        actorId: session.userId,
        purpose: parsedPurpose.data,
        bytes,
        ...(rawFile.type ? { declaredMimeType: rawFile.type } : {}),
        ...(rawFile.name ? { fileName: rawFile.name } : {}),
      },
      buildMediaUploadContext(env, correlationId),
    );

    return buildIdentityJsonResponse(result, correlationId, 201);
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
