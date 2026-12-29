'use client';

import { ImageUp, Loader2, Trash2, X } from 'lucide-react';
import { useId, useRef, useState, type ChangeEvent } from 'react';
import type {
  ErrorEnvelope,
  MediaPurpose,
  MediaUploadResponse,
  SuccessEnvelope,
} from '@quickcart/contracts';
import type { MediaUploadPolicy } from '@/lib/server/catalog-loaders';
import { ProductMediaImage, UserAvatarImage } from '@/components/catalog/ProductMediaImage';

interface MediaImageUploaderProps {
  purpose: MediaPurpose;
  label: string;
  entityName: string;
  policy: MediaUploadPolicy;
  committedImageUrl: string | null;
  pendingUpload: MediaUploadResponse | null;
  pendingRemoval?: boolean;
  disabled?: boolean;
  onUploaded: (uploaded: MediaUploadResponse) => void;
  onClearPending: () => void;
  onToggleRemoveCommitted?: () => void;
}

function formatByteLimit(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) {
    return `${mb % 1 === 0 ? mb.toFixed(0) : mb.toFixed(1)} MB`;
  }
  return `${Math.round(bytes / 1024)} KB`;
}

export function MediaImageUploader({
  purpose,
  label,
  entityName,
  policy,
  committedImageUrl,
  pendingUpload,
  pendingRemoval = false,
  disabled = false,
  onUploaded,
  onClearPending,
  onToggleRemoveCommitted,
}: MediaImageUploaderProps) {
  const inputId = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [uploading, setUploading] = useState(false);
  const [selectedFileName, setSelectedFileName] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const effectivePreviewUrl = pendingRemoval
    ? null
    : (pendingUpload?.imageUrl ?? pendingUpload?.previewUrl ?? committedImageUrl);

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0];
    if (!file) {
      return;
    }

    setUploadError(null);
    setSelectedFileName(file.name);

    const allowedSet = new Set<string>(policy.allowedMimeTypes);
    if (file.type && !allowedSet.has(file.type)) {
      setUploadError('Unsupported file type. Select a JPEG, PNG, or WebP image.');
      event.target.value = '';
      return;
    }

    if (file.size <= 0) {
      setUploadError('Selected image file is empty.');
      event.target.value = '';
      return;
    }

    if (file.size > policy.maxUploadBytes) {
      setUploadError(
        `Image exceeds the server upload limit of ${formatByteLimit(policy.maxUploadBytes)}.`,
      );
      event.target.value = '';
      return;
    }

    setUploading(true);
    try {
      const formData = new FormData();
      formData.set('purpose', purpose);
      formData.set('file', file);

      const response = await fetch('/api/media/upload', {
        method: 'POST',
        body: formData,
        credentials: 'same-origin',
        cache: 'no-store',
      });

      const payload = (await response.json().catch(() => null)) as
        SuccessEnvelope<MediaUploadResponse> | ErrorEnvelope | null;

      if (!response.ok || !payload || !payload.success) {
        const message =
          payload && !payload.success
            ? payload.error.message
            : 'Image upload could not be completed. Previously saved media was preserved.';
        setUploadError(message);
        return;
      }

      onUploaded(payload.data);
    } catch {
      setUploadError(
        'Network error while uploading image. Previously committed image remains intact.',
      );
    } finally {
      setUploading(false);
      event.target.value = '';
    }
  };

  return (
    <div className="space-y-3 rounded-xl border border-[#D8E4DE] bg-[#F7FAF8] p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <label htmlFor={inputId} className="block text-sm font-semibold text-[#142B26]">
            {label}
          </label>
          <p className="mt-0.5 text-xs text-[#3C5750]">
            JPEG, PNG, or WebP up to {formatByteLimit(policy.maxUploadBytes)}. Signed server upload
            metadata expires cleanly if you discard changes.
          </p>
        </div>
        {pendingUpload ? (
          <span className="rounded-md border border-[#B7E4C7] bg-[#ECFDF3] px-2 py-0.5 text-xs font-semibold text-[#16794B]">
            Ready to save
          </span>
        ) : null}
      </div>

      {!policy.configured ? (
        <p
          role="note"
          className="rounded-lg border border-[#F6D3A8] bg-[#FEF6EE] px-3 py-2 text-xs text-[#7C4100]"
        >
          Cloudinary media upload credentials are not configured in this environment. Set{' '}
          <code className="font-mono">CLOUDINARY_CLOUD_NAME</code>,{' '}
          <code className="font-mono">CLOUDINARY_API_KEY</code>, and{' '}
          <code className="font-mono">CLOUDINARY_API_SECRET</code> on the server to enable direct
          uploads.
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-4">
        {purpose === 'avatar' ? (
          <UserAvatarImage src={effectivePreviewUrl} name={entityName || 'Account'} size="lg" />
        ) : (
          <div className="w-28 shrink-0">
            <ProductMediaImage src={effectivePreviewUrl} alt={entityName || 'Product photo'} />
          </div>
        )}

        <div className="min-w-0 flex-1 space-y-2">
          <input
            ref={fileInputRef}
            id={inputId}
            type="file"
            accept={policy.allowedMimeTypes.join(',')}
            onChange={(event) => void handleFileChange(event)}
            disabled={disabled || uploading || !policy.configured}
            className="sr-only"
          />

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={disabled || uploading || !policy.configured}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-[#075E46] bg-white px-3.5 text-sm font-semibold text-[#075E46] hover:bg-[#EBF5F0] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {uploading ? (
                <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
              ) : (
                <ImageUp aria-hidden="true" className="h-4 w-4" />
              )}
              <span>
                {uploading
                  ? 'Uploading...'
                  : effectivePreviewUrl
                    ? 'Replace image'
                    : 'Upload image'}
              </span>
            </button>

            {pendingUpload ? (
              <button
                type="button"
                onClick={() => {
                  setSelectedFileName(null);
                  setUploadError(null);
                  onClearPending();
                }}
                disabled={disabled || uploading}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-[#D8E4DE] bg-white px-3 text-xs font-semibold text-[#3C5750] hover:border-[#B42318] hover:text-[#B42318]"
              >
                <X aria-hidden="true" className="h-3.5 w-3.5" />
                <span>Discard new upload</span>
              </button>
            ) : null}

            {purpose === 'avatar' &&
            committedImageUrl &&
            !pendingUpload &&
            onToggleRemoveCommitted ? (
              <button
                type="button"
                onClick={onToggleRemoveCommitted}
                disabled={disabled || uploading}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-[#D8E4DE] bg-white px-3 text-xs font-semibold text-[#B42318] hover:border-[#B42318]"
              >
                <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                <span>{pendingRemoval ? 'Keep existing photo' : 'Remove photo'}</span>
              </button>
            ) : null}
          </div>

          {selectedFileName || pendingUpload ? (
            <p className="qc-tabular text-xs text-[#3C5750]">
              {selectedFileName ? `File: ${selectedFileName}` : 'Signed upload prepared'}
              {pendingUpload
                ? ` · ${pendingUpload.width}×${pendingUpload.height}px · ${formatByteLimit(pendingUpload.bytes)}`
                : ''}
            </p>
          ) : committedImageUrl && !pendingRemoval ? (
            <p className="text-xs text-[#3C5750]">Using previously saved Cloudinary image.</p>
          ) : pendingRemoval ? (
            <p className="text-xs text-[#7C4100]">
              Photo will be removed when you save profile changes.
            </p>
          ) : (
            <p className="text-xs text-[#3C5750]">No image selected yet.</p>
          )}
        </div>
      </div>

      {uploadError ? (
        <p role="alert" className="text-xs font-medium text-[#B42318]">
          {uploadError}
        </p>
      ) : null}
    </div>
  );
}
