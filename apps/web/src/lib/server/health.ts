import 'server-only';
import {
  buildErrorEnvelope,
  buildSuccessEnvelope,
  type ErrorEnvelope,
  type LiveHealthEnvelope,
  type ReadyHealthEnvelope,
  resolveCorrelationId,
} from '@quickcart/contracts';
import { checkReadiness, getLivenessStatus, sharedOperationalMetrics } from '@quickcart/domain';

export function buildWebLiveHealthResponse(inboundCorrelationHeader?: string | null): {
  status: number;
  correlationId: string;
  body: LiveHealthEnvelope | ErrorEnvelope;
} {
  const correlationId = resolveCorrelationId(inboundCorrelationHeader);
  try {
    const statusData = getLivenessStatus();
    return {
      status: 200,
      correlationId,
      body: buildSuccessEnvelope(statusData, correlationId),
    };
  } catch {
    return {
      status: 503,
      correlationId,
      body: buildErrorEnvelope('UNAVAILABLE', 'Service process is unavailable.', correlationId),
    };
  }
}

export async function buildWebReadyHealthResponse(
  inboundCorrelationHeader?: string | null,
  rawEnv: Record<string, string | undefined> = process.env,
): Promise<{
  status: number;
  correlationId: string;
  body: ReadyHealthEnvelope | ErrorEnvelope;
}> {
  const correlationId = resolveCorrelationId(inboundCorrelationHeader);

  try {
    const result = await checkReadiness({
      rawEnv,
      target: 'web',
    });

    if (result.ready) {
      return {
        status: 200,
        correlationId,
        body: buildSuccessEnvelope(result.data, correlationId),
      };
    }

    sharedOperationalMetrics.recordReadinessFailure();
    return {
      status: 503,
      correlationId,
      body: buildErrorEnvelope('NOT_READY', result.safeMessage, correlationId),
    };
  } catch {
    sharedOperationalMetrics.recordReadinessFailure();
    return {
      status: 503,
      correlationId,
      body: buildErrorEnvelope('NOT_READY', 'Service dependencies are not ready.', correlationId),
    };
  }
}
