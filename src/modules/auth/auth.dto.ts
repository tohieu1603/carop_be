import { z } from 'zod';

const phone = z
  .string()
  .trim()
  .regex(/^84[0-9]{9}$/, 'phone must be E.164 form 84xxxxxxxxx');

const password = z
  .string()
  .min(8, 'password must be ≥8 chars')
  .max(72)
  .regex(/[A-Za-z]/, 'password must contain a letter')
  .regex(/[0-9]/, 'password must contain a digit');

const otp = z.string().regex(/^\d{6}$/, 'otp must be 6 digits');
const fullName = z.string().trim().min(2).max(80);
const deviceId = z.string().trim().min(1).max(128).optional();

export const RegisterDto = z
  .object({
    phone,
    password,
    fullName,
  })
  .strict();
export type RegisterInput = z.infer<typeof RegisterDto>;

export const VerifyOtpDto = z
  .object({
    phone,
    otp,
    deviceId,
  })
  .strict();
export type VerifyOtpInput = z.infer<typeof VerifyOtpDto>;

export const LoginDto = z
  .object({
    phone,
    password,
    deviceId,
  })
  .strict();
export type LoginInput = z.infer<typeof LoginDto>;

export const ForgotDto = z.object({ phone }).strict();
export type ForgotInput = z.infer<typeof ForgotDto>;

export const ResetDto = z
  .object({
    phone,
    otp,
    newPassword: password,
  })
  .strict();
export type ResetInput = z.infer<typeof ResetDto>;

export const ChangePasswordDto = z
  .object({
    currentPassword: password,
    newPassword: password,
    otp,
  })
  .strict();
export type ChangePasswordInput = z.infer<typeof ChangePasswordDto>;
