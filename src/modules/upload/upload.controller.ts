import type { Request, Response, NextFunction } from 'express';
import type { AuthedRequest } from '../../http/middlewares/auth.js';
import { Role } from '@prisma/client';
import { AppError } from '../../lib/app-error.js';
import { presignPut } from '../../lib/storage/s3.js';
import { SignUploadDto } from './upload.dto.js';
import { assertFolder, type Folder } from '../../lib/storage/key-utils.js';

// Folder → roles allowed to request a presigned PUT for that folder.
const FOLDER_ROLES: Record<Folder, Role[]> = {
  listing: [Role.SELLER, Role.ADMIN, Role.SUPER_ADMIN],
  kyc: [Role.BUYER, Role.SELLER, Role.INSPECTOR, Role.ADMIN, Role.SUPER_ADMIN],
  blog: [Role.ADMIN, Role.SUPER_ADMIN],
  inspection: [Role.INSPECTOR, Role.ADMIN, Role.SUPER_ADMIN],
  avatar: [Role.BUYER, Role.SELLER, Role.INSPECTOR, Role.ADMIN, Role.SUPER_ADMIN],
};

export async function postSignUpload(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const u = (req as AuthedRequest).user;
    if (!u) throw AppError.unauthorized('unauthorized');

    const input = SignUploadDto.parse(req.body);
    const folder: Folder = assertFolder(input.folder);

    const allowed = FOLDER_ROLES[folder];
    if (!allowed.includes(u.role)) {
      throw AppError.forbidden('folder_not_allowed_for_role');
    }

    const result = await presignPut(input);
    res.status(200).json({ ok: true, data: result });
  } catch (e) {
    next(e);
  }
}
