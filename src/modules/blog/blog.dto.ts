import { z } from 'zod';

// Cover key uploaded via /api/upload/sign with folder=blog. Storage layer
// validates the literal shape — repeat the regex here so DTO rejects bad input early.
const coverKey = z
  .string()
  .regex(
    /^blog\/\d{6}\/[0-9A-HJKMNP-TV-Z]{26}\.(jpg|png|webp|gif)$/,
    'coverKey không hợp lệ',
  );

const slugRegex = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export const CreatePostDto = z
  .object({
    title: z.string().trim().min(5).max(200),
    excerpt: z.string().trim().max(500).optional(),
    content: z.string().min(1).max(200_000),
    category: z.string().trim().max(40).optional(),
    coverKey: coverKey.optional(),
    featured: z.boolean().default(false),
    published: z.boolean().default(false),
    slug: z.string().trim().min(3).max(120).regex(slugRegex).optional(),
  })
  .strict();

export type CreatePostInput = z.infer<typeof CreatePostDto>;

export const UpdatePostDto = z
  .object({
    title: z.string().trim().min(5).max(200).optional(),
    excerpt: z.string().trim().max(500).optional().nullable(),
    content: z.string().min(1).max(200_000).optional(),
    category: z.string().trim().max(40).optional().nullable(),
    coverKey: coverKey.optional().nullable(),
    featured: z.boolean().optional(),
    published: z.boolean().optional(),
  })
  .strict();

export type UpdatePostInput = z.infer<typeof UpdatePostDto>;

export const BlogQuery = z
  .object({
    category: z.string().trim().max(40).optional(),
    featured: z
      .union([z.literal('true'), z.literal('false'), z.literal('1'), z.literal('0')])
      .optional()
      .transform((v) => (v === undefined ? undefined : v === 'true' || v === '1')),
    q: z.string().trim().max(80).optional(),
    cursor: z
      .string()
      .regex(/^\d+$/)
      .optional(),
    limit: z.coerce.number().int().min(1).max(20).default(20),
  })
  .strict();

export type BlogQueryInput = z.infer<typeof BlogQuery>;
