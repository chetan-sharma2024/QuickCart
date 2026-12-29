import { resolveCorrelationId, type ValidatedRealtimeEnv } from '@quickcart/contracts';
import {
  WorkExecutionError,
  runRetentionCleanupJob,
  withPeriodicLeaseRenewal,
  type OperationJobHandler,
} from '@quickcart/domain';

export function createRetentionOperationJobHandler(
  env: Pick<
    ValidatedRealtimeEnv,
    'ENVIRONMENT' | 'RETENTION_CLEANUP_ENABLED' | 'D04_RETENTION_POLICY_APPROVED'
  >,
): OperationJobHandler {
  return async (job, context) => {
    if (job.jobType !== 'Retention') {
      throw new WorkExecutionError(
        `Unsupported OperationJob type "${job.jobType}" for retention handler`,
        'UNSUPPORTED_JOB_TYPE',
        false,
      );
    }

    const correlationId = resolveCorrelationId(`retention-${job._id.toHexString()}`);
    await withPeriodicLeaseRenewal(context, 10_000, () =>
      runRetentionCleanupJob(job, {
        correlationId,
        allowApprovedExtendedRetention:
          env.RETENTION_CLEANUP_ENABLED &&
          env.D04_RETENTION_POLICY_APPROVED &&
          (env.ENVIRONMENT !== 'production' ||
            process.env['QUICKCART_ENABLE_APPROVED_RETENTION_TTL'] === 'true'),
      }),
    );
  };
}
