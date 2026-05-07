import { z } from 'zod';

export const SignUploadDto = z
  .object({
    folder: z.string(),
    mime: z.string(),
    size: z.number().int().positive(),
  })
  .strict();

export type SignUploadInput = z.infer<typeof SignUploadDto>;
