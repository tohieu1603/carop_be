import { z } from 'zod';

const BIGINT_RE = /^\d{1,20}$/;

const bigintString = z
  .string()
  .regex(BIGINT_RE, 'invalid_bigint')
  .refine((v) => {
    try {
      return BigInt(v) > 0n;
    } catch {
      return false;
    }
  }, 'must_be_positive');

export const CreateTransactionDto = z
  .object({
    offerId: bigintString,
    finalPrice: bigintString,
  })
  .strict();
export type CreateTransactionInput = z.infer<typeof CreateTransactionDto>;

export const PayBalanceDto = z.object({}).strict();
export type PayBalanceInput = z.infer<typeof PayBalanceDto>;

export const ConfirmReceiptDto = z
  .object({
    note: z.string().trim().max(500).optional(),
  })
  .strict();
export type ConfirmReceiptInput = z.infer<typeof ConfirmReceiptDto>;

export const OpenDisputeDto = z
  .object({
    reason: z
      .string({ required_error: 'reason_required' })
      .trim()
      .min(30, 'reason_too_short')
      .max(2000, 'reason_too_long'),
    evidence: z
      .array(z.string().trim().min(1).max(512))
      .max(10, 'too_many_evidence')
      .default([]),
  })
  .strict();
export type OpenDisputeInput = z.infer<typeof OpenDisputeDto>;

export const ResolveDisputeDto = z
  .object({
    decision: z.enum(['REFUND_BUYER', 'RELEASE_SELLER', 'SPLIT']),
    splitPct: z.number().int().min(1).max(99).optional(),
    rationale: z
      .string({ required_error: 'rationale_required' })
      .trim()
      .min(30, 'rationale_too_short')
      .max(2000, 'rationale_too_long'),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.decision === 'SPLIT' && val.splitPct === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'split_pct_required',
        path: ['splitPct'],
      });
    }
    if (val.decision !== 'SPLIT' && val.splitPct !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'split_pct_not_allowed',
        path: ['splitPct'],
      });
    }
  });
export type ResolveDisputeInput = z.infer<typeof ResolveDisputeDto>;

const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isUuidV4(s: string): boolean {
  return UUID_V4_RE.test(s);
}
