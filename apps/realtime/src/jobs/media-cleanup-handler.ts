import type { ValidatedRealtimeEnv } from '@quickcart/contracts';
import {
  WorkExecutionError,
  processMediaCleanupJob,
  withPeriodicLeaseRenewal,
  type OperationJobHandler,
} from '@quickcart/domain';
import type { CloudinaryMediaConfig, CloudinaryMediaTransport } from '@quickcart/integrations';

export function createMediaCleanupJobHandler(
  env: Pick<
    ValidatedRealtimeEnv,
    | 'CLOUDINARY_CLOUD_NAME'
    | 'CLOUDINARY_API_KEY'
    | 'CLOUDINARY_API_SECRET'
    | 'CLOUDINARY_UPLOAD_FOLDER'
    | 'MEDIA_MAX_UPLOAD_BYTES'
  >,
  options: {
    transport?: CloudinaryMediaTransport;
    fetchImpl?: typeof fetch;
  } = {},
): OperationJobHandler {
  const cloudinaryConfig: CloudinaryMediaConfig = {
    ...(env.CLOUDINARY_CLOUD_NAME ? { cloudName: env.CLOUDINARY_CLOUD_NAME } : {}),
    ...(env.CLOUDINARY_API_KEY ? { apiKey: env.CLOUDINARY_API_KEY } : {}),
    ...(env.CLOUDINARY_API_SECRET ? { apiSecret: env.CLOUDINARY_API_SECRET } : {}),
    uploadFolder: env.CLOUDINARY_UPLOAD_FOLDER,
    maxUploadBytes: env.MEDIA_MAX_UPLOAD_BYTES,
  };

  return async (job, context) => {
    if (job.jobType !== 'MediaCleanup') {
      throw new WorkExecutionError(
        `Unsupported OperationJob type "${job.jobType}"`,
        'UNSUPPORTED_JOB_TYPE',
        false,
      );
    }

    await withPeriodicLeaseRenewal(context, 10_000, () =>
      processMediaCleanupJob(job, cloudinaryConfig, options),
    );
  };
}
