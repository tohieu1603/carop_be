import { z } from 'zod';

const MAX_AMOUNT = 100_000_000_000;

export const CreateOfferDto = z
  .object({
    amount: z.number().int().min(1).max(MAX_AMOUNT),
    message: z.string().trim().max(500).optional(),
  })
  .strict();
export type CreateOfferInput = z.infer<typeof CreateOfferDto>;

export const ListMyOffersQuery = z
  .object({
    cursor: z.coerce.number().int().min(1).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  })
  .strict();
export type ListMyOffersInput = z.infer<typeof ListMyOffersQuery>;

export const ListListingOffersQuery = z
  .object({
    cursor: z.coerce.number().int().min(1).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  })
  .strict();
export type ListListingOffersInput = z.infer<typeof ListListingOffersQuery>;

export const WithdrawOfferDto = z.object({}).strict();

export const AdminAcceptOfferDto = z
  .object({
    note: z.string().trim().max(500).optional(),
  })
  .strict();
export type AdminAcceptOfferInput = z.infer<typeof AdminAcceptOfferDto>;

export const AdminRejectOfferDto = z
  .object({
    reason: z
      .string({ required_error: 'reason_required' })
      .trim()
      .min(10, 'reason_too_short')
      .max(2000, 'reason_too_long'),
  })
  .strict();
export type AdminRejectOfferInput = z.infer<typeof AdminRejectOfferDto>;
