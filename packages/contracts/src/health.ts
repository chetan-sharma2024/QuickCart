import { z } from 'zod';
import { createSuccessEnvelopeSchema, ErrorEnvelopeSchema } from './envelopes.js';

export const LiveHealthDataSchema = z.strictObject({
  status: z.literal('ok'),
});
export type LiveHealthData = z.infer<typeof LiveHealthDataSchema>;

export const ReadyHealthDataSchema = z.strictObject({
  status: z.literal('ready'),
});
export type ReadyHealthData = z.infer<typeof ReadyHealthDataSchema>;

export const LiveHealthEnvelopeSchema = createSuccessEnvelopeSchema(LiveHealthDataSchema);
export type LiveHealthEnvelope = z.infer<typeof LiveHealthEnvelopeSchema>;

export const ReadyHealthEnvelopeSchema = createSuccessEnvelopeSchema(ReadyHealthDataSchema);
export type ReadyHealthEnvelope = z.infer<typeof ReadyHealthEnvelopeSchema>;

export const HealthFailureEnvelopeSchema = ErrorEnvelopeSchema;
export type HealthFailureEnvelope = z.infer<typeof HealthFailureEnvelopeSchema>;
