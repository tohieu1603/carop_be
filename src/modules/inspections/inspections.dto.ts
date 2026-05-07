import { z } from 'zod';

// Inspection evidence S3 keys are folder=inspection — server presigned PUT only.
const evidenceKey = z
  .string()
  .regex(
    /^inspection\/\d{6}\/[0-9A-HJKMNP-TV-Z]{26}\.(jpg|png|webp|pdf)$/,
    'evidenceKey không hợp lệ',
  );

export const SubmitReportDto = z
  .object({
    score: z.number().int().min(0).max(100),
    damage: z.record(z.string(), z.unknown()).default({}),
    repairs: z.array(z.string().trim().min(1).max(120)).max(50).default([]),
    approved: z.boolean(),
    notes: z.string().trim().max(2000).optional(),
    evidenceKeys: z.array(evidenceKey).max(30).default([]),
  })
  .strict();

export type SubmitReportInput = z.infer<typeof SubmitReportDto>;

export const ListPendingQuery = z
  .object({
    location: z.string().trim().max(80).optional(),
    cursor: z.coerce.number().int().min(1).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  })
  .strict();

export type ListPendingInput = z.infer<typeof ListPendingQuery>;
