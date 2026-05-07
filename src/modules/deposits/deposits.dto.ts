import { z } from 'zod';

// Body is intentionally empty — Idempotency-Key arrives in the header.
export const InitiateDepositDto = z.object({}).strict();
export type InitiateDepositInput = z.infer<typeof InitiateDepositDto>;

export const RefundDepositDto = z
  .object({
    reason: z
      .string({ required_error: 'reason_required' })
      .trim()
      .min(10, 'reason_too_short')
      .max(500, 'reason_too_long'),
  })
  .strict();
export type RefundDepositInput = z.infer<typeof RefundDepositDto>;

const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isUuidV4(s: string): boolean {
  return UUID_V4_RE.test(s);
}
