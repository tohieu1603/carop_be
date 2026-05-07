import { z } from 'zod';

export const SummaryQuery = z.object({
  range: z.enum(['7d', '30d', '90d']).default('30d'),
});

export const AdminListingsQuery = z
  .object({
    status: z.string().max(40).optional(),
    severity: z.enum(['low', 'medium', 'high']).optional(),
    q: z.string().trim().min(1).max(80).optional(),
    cursor: z
      .string()
      .max(32)
      .regex(/^[A-Za-z0-9-]+$/)
      .optional(),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  })
  .strict();

const dateOnly = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');

export const FunnelQuery = z
  .object({
    from: dateOnly,
    to: dateOnly,
  })
  .strict()
  .refine((v) => v.from <= v.to, { message: 'from_after_to' });

export const IngestEventBody = z
  .object({
    type: z.string().min(1).max(40),
    refType: z.string().max(40).optional(),
    refId: z.string().max(80).optional(),
    meta: z.record(z.unknown()).optional(),
  })
  .strict();

export type SummaryQueryInput = z.infer<typeof SummaryQuery>;
export type AdminListingsQueryInput = z.infer<typeof AdminListingsQuery>;
export type FunnelQueryInput = z.infer<typeof FunnelQuery>;
export type IngestEventBodyInput = z.infer<typeof IngestEventBody>;
