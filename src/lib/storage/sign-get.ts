import { GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { env } from '../../config/env.js';
import { AppError } from '../app-error.js';
import { s3 } from './s3.js';
import { assertKey } from './key-utils.js';

// Pre-signed GET URL — used for serving private objects (KYC docs, inspection
// evidence) to authorized users. Caller MUST run authorization checks first.
export async function presignGet(key: string, ttl = 300): Promise<string> {
  if (!env.S3_BUCKET) throw AppError.internal('storage_unconfigured');
  const validKey = assertKey(key);
  const cmd = new GetObjectCommand({ Bucket: env.S3_BUCKET, Key: validKey });
  return getSignedUrl(s3(), cmd, { expiresIn: ttl });
}
