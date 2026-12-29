import {
  type LiveHealthData,
  type ReadyHealthData,
  parseRealtimeEnv,
  parseWebEnv,
} from '@quickcart/contracts';
import {
  type DatabaseReadinessReason,
  type DatabaseReadinessResult,
  probeDatabaseReadiness,
} from '@quickcart/persistence';

export type ReadinessTarget = 'web' | 'realtime';

export type ReadinessFailureReason = 'ENV_INVALID' | DatabaseReadinessReason;

export interface ReadinessCheckSuccess {
  ready: true;
  data: ReadyHealthData;
}

export interface ReadinessCheckFailure {
  ready: false;
  reasonCode: ReadinessFailureReason;
  safeMessage: string;
}

export type ReadinessCheckResult = ReadinessCheckSuccess | ReadinessCheckFailure;

export interface CheckReadinessInput {
  rawEnv: Record<string, string | undefined>;
  target: ReadinessTarget;
  probeTimeoutMs?: number;
  probeDatabase?: (uri: string | undefined, timeoutMs?: number) => Promise<DatabaseReadinessResult>;
}

const GENERIC_NOT_READY_MESSAGE = 'Service dependencies are not ready.';

/**
 * API-081 liveness result. Must remain database-independent and synchronous.
 */
export function getLivenessStatus(): LiveHealthData {
  return { status: 'ok' };
}

/**
 * API-082 readiness orchestration. Performs an uncached env validation and
 * bounded read-only database probe on every call, redacting internal details.
 */
export async function checkReadiness(input: CheckReadinessInput): Promise<ReadinessCheckResult> {
  let mongodbUri: string | undefined;

  try {
    if (input.target === 'web') {
      const parsed = parseWebEnv(input.rawEnv, { requireDatabaseUri: true });
      mongodbUri = parsed.MONGODB_URI;
    } else {
      const parsed = parseRealtimeEnv(input.rawEnv, { requireDatabaseUri: true });
      mongodbUri = parsed.MONGODB_URI;
    }
  } catch {
    return {
      ready: false,
      reasonCode: 'ENV_INVALID',
      safeMessage: GENERIC_NOT_READY_MESSAGE,
    };
  }

  const probe = input.probeDatabase ?? probeDatabaseReadiness;
  const dbResult = await probe(mongodbUri, input.probeTimeoutMs ?? 2000);

  if (!dbResult.ready) {
    return {
      ready: false,
      reasonCode: dbResult.reasonCode ?? 'DB_UNAVAILABLE',
      safeMessage: GENERIC_NOT_READY_MESSAGE,
    };
  }

  return {
    ready: true,
    data: { status: 'ready' },
  };
}
