import { revalidatePath } from 'next/cache';
import { NextResponse, type NextRequest } from 'next/server';
import { CORRELATION_ID_HEADER, resolveCorrelationId } from '@quickcart/contracts';
import { ingestStripeWebhookService, processNextWebhookEvent } from '@quickcart/domain';
import {
  buildIdentityErrorResponse,
  buildStripePaymentGateway,
  ensureIdentityDbAndContext,
} from '@/lib/server/identity-context';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * API-040 POST /api/webhooks/stripe
 * Public Stripe webhook callback. Verifies signature over raw request bytes, requires test-mode
 * (`livemode === false`), inserts durable deduplicated WebhookEvent inbox row, and kicks off
 * best-effort leased inbox processing while `apps/realtime` guarantees durable retries.
 * Intentionally returns native `{ received: true }` JSON on HTTP 200.
 */
export async function POST(request: NextRequest) {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  try {
    const { env } = await ensureIdentityDbAndContext(correlationId);
    const rawBuffer = new Uint8Array(await request.arrayBuffer());
    const signatureHeader = request.headers.get('stripe-signature') ?? '';
    const gateway = buildStripePaymentGateway(env);

    const result = await ingestStripeWebhookService({
      rawBody: rawBuffer,
      signatureHeader,
      gateway,
    });

    if (!result.deduplicated) {
      await processNextWebhookEvent({
        gateway,
        correlationId,
      }).catch(() => undefined);

      revalidatePath('/orders');
      revalidatePath('/admin/payments');
      revalidatePath('/admin/refunds');
    }

    return NextResponse.json(
      { received: result.ack.received },
      {
        status: 200,
        headers: {
          [CORRELATION_ID_HEADER]: correlationId,
          'Cache-Control': 'no-store',
        },
      },
    );
  } catch (error: unknown) {
    return buildIdentityErrorResponse(error, correlationId);
  }
}
