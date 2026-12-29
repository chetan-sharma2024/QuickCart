import {
  AccountMessageJobPayloadSchema,
  resolveCorrelationId,
  type ValidatedRealtimeEnv,
} from '@quickcart/contracts';
import { WorkExecutionError, type OperationJobHandler } from '@quickcart/domain';
import {
  AccountMessagingError,
  decryptAccountMessagePayload,
  dispatchAccountMessage,
} from '@quickcart/integrations';
import { findUserByIdLean, purgeAccountMessageSecretsFromJob } from '@quickcart/persistence';

export function createAccountMessageJobHandler(
  env: Pick<
    ValidatedRealtimeEnv,
    | 'ENVIRONMENT'
    | 'ACCOUNT_MESSAGE_ENCRYPTION_KEY'
    | 'EMAIL_PROVIDER_KEY'
    | 'EMAIL_FROM'
    | 'SMS_PROVIDER_KEY'
  >,
): OperationJobHandler {
  return async (job) => {
    if (job.jobType !== 'AccountMessage') {
      throw new WorkExecutionError(
        `Unsupported OperationJob type "${job.jobType}"`,
        'UNSUPPORTED_JOB_TYPE',
        false,
      );
    }

    const parsedPayload = AccountMessageJobPayloadSchema.safeParse(job.payload);
    if (!parsedPayload.success) {
      throw new WorkExecutionError('Invalid AccountMessage payload', 'INVALID_JOB_PAYLOAD', false);
    }

    const { encryptedMessageCiphertext, encryptedMessageKeyId, userId, purpose } =
      parsedPayload.data;
    if (!encryptedMessageCiphertext) {
      return;
    }

    const user = await findUserByIdLean(userId);
    if (!user || user.status === 'Suspended') {
      await purgeAccountMessageSecretsFromJob(job._id);
      return;
    }

    let decrypted;
    try {
      decrypted = decryptAccountMessagePayload(encryptedMessageCiphertext, {
        environment: env.ENVIRONMENT,
        encryptionKey: env.ACCOUNT_MESSAGE_ENCRYPTION_KEY,
        ...(encryptedMessageKeyId ? { keyId: encryptedMessageKeyId } : {}),
      });
    } catch (error: unknown) {
      if (error instanceof AccountMessagingError) {
        if (!error.retryable) {
          await purgeAccountMessageSecretsFromJob(job._id);
        }
        throw new WorkExecutionError(error.message, error.code, error.retryable);
      }
      throw new WorkExecutionError(
        'Account message decryption failed',
        'PAYLOAD_DECRYPT_FAILED',
        false,
      );
    }

    if (decrypted.purpose !== purpose) {
      await purgeAccountMessageSecretsFromJob(job._id);
      throw new WorkExecutionError('Account message purpose mismatch', 'PURPOSE_MISMATCH', false);
    }

    try {
      await dispatchAccountMessage(
        decrypted,
        {
          environment: env.ENVIRONMENT,
          emailProviderKey: env.EMAIL_PROVIDER_KEY,
          emailFrom: env.EMAIL_FROM,
          smsProviderKey: env.SMS_PROVIDER_KEY,
        },
        {
          correlationId: resolveCorrelationId(null),
          idempotencyKey: job.operationKey,
        },
      );
      await purgeAccountMessageSecretsFromJob(job._id);
    } catch (error: unknown) {
      if (error instanceof AccountMessagingError) {
        if (!error.retryable) {
          await purgeAccountMessageSecretsFromJob(job._id);
        }
        throw new WorkExecutionError(error.message, error.code, error.retryable);
      }
      throw error;
    }
  };
}
