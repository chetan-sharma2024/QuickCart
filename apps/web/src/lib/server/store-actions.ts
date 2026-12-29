'use server';

import {
  EvaluateServiceabilityInputSchema,
  resolveCorrelationId,
  type DeliveryServiceabilityEvaluation,
  type EvaluateServiceabilityInput,
} from '@quickcart/contracts';
import {
  IdentityDomainError,
  StoreSettingsDomainError,
  evaluateCheckoutServiceability,
  validateActiveSessionFromDb,
} from '@quickcart/domain';
import { auth } from '@/auth';
import { ensureIdentityDbAndContext } from './identity-context';

export type EvaluateServiceabilityActionResult =
  | {
      ok: true;
      data: DeliveryServiceabilityEvaluation;
      correlationId: string;
    }
  | {
      ok: false;
      code: string;
      message: string;
      correlationId: string;
    };

/**
 * Authoritative Next.js Server Action for C05 checkout serviceability & pricing preview.
 * Requires an active verified user session and never exposes private store pin coordinates.
 */
export async function evaluateCheckoutServiceabilityAction(
  rawInput: EvaluateServiceabilityInput,
): Promise<EvaluateServiceabilityActionResult> {
  const correlationId = resolveCorrelationId(undefined);

  try {
    const authSession = await auth();
    if (!authSession?.user?.id || !authSession.user.sid) {
      return {
        ok: false,
        code: 'UNAUTHENTICATED',
        message: 'Sign in to check delivery serviceability for your pin.',
        correlationId,
      };
    }

    const parsedInput = EvaluateServiceabilityInputSchema.safeParse(rawInput);
    if (!parsedInput.success) {
      return {
        ok: false,
        code: 'VALIDATION_ERROR',
        message:
          parsedInput.error.issues[0]?.message ??
          'Provide valid delivery coordinates and a non-negative subtotal.',
        correlationId,
      };
    }

    await ensureIdentityDbAndContext(correlationId);
    await validateActiveSessionFromDb(
      {
        userId: authSession.user.id,
        sessionId: authSession.user.sid,
        sessionVersion: authSession.user.sessionVersion,
      },
      {
        allowPendingActivation: true,
        now: new Date(),
      },
    );

    const evaluation = await evaluateCheckoutServiceability(parsedInput.data, {
      now: new Date(),
    });

    return {
      ok: true,
      data: evaluation,
      correlationId,
    };
  } catch (error: unknown) {
    if (error instanceof StoreSettingsDomainError || error instanceof IdentityDomainError) {
      return {
        ok: false,
        code: error.code,
        message: error.message,
        correlationId,
      };
    }
    return {
      ok: false,
      code: 'INTERNAL_ERROR',
      message:
        'Unable to evaluate delivery serviceability right now. Reference the correlation ID.',
      correlationId,
    };
  }
}
