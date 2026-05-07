import { z } from 'zod';
import { Role, UserStatus, KycRequestStatus } from '@prisma/client';

// KYC keys: folder=kyc, ULID-based key shape (matches storage/key-utils.ts).
// Format: kyc/YYYYMM/<26-char ULID>.<ext>. The literal 'kyc/<id>.<ext>'
// shape from the phase brief is loosened to align with the bucket key
// convention already in use across phase 06.
const kycKey = z
  .string()
  .regex(
    /^kyc\/\d{6}\/[0-9A-HJKMNP-TV-Z]{26}\.(jpg|png|webp|pdf)$/,
    'kycKey không hợp lệ',
  );

const fullName = z.string().trim().min(2).max(80);
const email = z.string().trim().toLowerCase().email().max(160);
const avatarKey = z
  .string()
  .regex(
    /^avatar\/\d{6}\/[0-9A-HJKMNP-TV-Z]{26}\.(jpg|png|webp)$/,
    'avatarKey không hợp lệ',
  );

export const UpdateProfileDto = z
  .object({
    fullName: fullName.optional(),
    email: email.optional(),
    avatarKey: avatarKey.optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'no_fields' });

export type UpdateProfileInput = z.infer<typeof UpdateProfileDto>;

export const KycSubmitDto = z
  .object({
    frontKey: kycKey,
    backKey: kycKey,
    selfieKey: kycKey,
  })
  .strict();
export type KycSubmitInput = z.infer<typeof KycSubmitDto>;

export const KycDecisionDto = z
  .object({
    decision: z.enum(['APPROVE', 'REJECT']),
    reason: z.string().trim().min(10).max(500).optional(),
  })
  .strict()
  .refine((v) => v.decision !== 'REJECT' || !!v.reason, {
    message: 'reason_required_for_reject',
    path: ['reason'],
  });
export type KycDecisionInput = z.infer<typeof KycDecisionDto>;

export const BlockUserDto = z
  .object({
    reason: z.string().trim().min(10).max(500),
  })
  .strict();
export type BlockUserInput = z.infer<typeof BlockUserDto>;

export const ListUsersQuery = z
  .object({
    role: z.nativeEnum(Role).optional(),
    status: z.nativeEnum(UserStatus).optional(),
    q: z.string().trim().min(1).max(80).optional(),
    cursor: z
      .string()
      .regex(/^\d+_\d+$/, 'cursor format must be <ms>_<id>')
      .optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict();
export type ListUsersInput = z.infer<typeof ListUsersQuery>;

export const ListKycQuery = z
  .object({
    status: z.nativeEnum(KycRequestStatus).optional(),
    cursor: z
      .string()
      .regex(/^\d+_\d+$/, 'cursor format must be <ms>_<id>')
      .optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict();
export type ListKycInput = z.infer<typeof ListKycQuery>;
