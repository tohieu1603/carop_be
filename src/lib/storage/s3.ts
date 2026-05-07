import {
  S3Client,
  PutObjectCommand,
  HeadObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  type GetObjectCommandOutput,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { ulid } from 'ulid';
import { env } from '../../config/env.js';
import { AppError } from '../app-error.js';
import {
  assertFolder,
  assertMime,
  assertSize,
  extFromMime,
  yyyymm,
  type Folder,
} from './key-utils.js';
import { matchesMagicBytes } from './magic-bytes.js';

let _client: S3Client | null = null;

function bucket(): string {
  if (!env.S3_BUCKET) {
    throw AppError.internal('storage_unconfigured', 'S3_BUCKET is not configured');
  }
  return env.S3_BUCKET;
}

export function s3(): S3Client {
  if (_client) return _client;
  if (!env.S3_ACCESS_KEY || !env.S3_SECRET_KEY) {
    throw AppError.internal('storage_unconfigured', 'S3 credentials missing');
  }
  _client = new S3Client({
    region: env.S3_REGION,
    endpoint: env.S3_ENDPOINT,
    forcePathStyle: env.S3_FORCE_PATH_STYLE,
    credentials: {
      accessKeyId: env.S3_ACCESS_KEY,
      secretAccessKey: env.S3_SECRET_KEY,
    },
  });
  return _client;
}

export type PresignPutInput = {
  folder: unknown;
  mime: unknown;
  size: unknown;
};

export type PresignPutResult = {
  uploadUrl: string;
  key: string;
  expiresIn: number;
};

const PRESIGN_TTL = 300; // 5 minutes

export async function presignPut(input: PresignPutInput): Promise<PresignPutResult> {
  const folder: Folder = assertFolder(input.folder);
  const mime: string = assertMime(folder, input.mime);
  const size: number = assertSize(folder, input.size);
  const ext = extFromMime(mime);

  // Server-generated key — never trust client-provided paths.
  const key = `${folder}/${yyyymm()}/${ulid()}.${ext}`;

  const cmd = new PutObjectCommand({
    Bucket: bucket(),
    Key: key,
    ContentType: mime,
    ContentLength: size,
  });

  const uploadUrl = await getSignedUrl(s3(), cmd, { expiresIn: PRESIGN_TTL });

  return { uploadUrl, key, expiresIn: PRESIGN_TTL };
}

export type HeadResult = {
  size: number;
  contentType: string | undefined;
};

export async function headObject(key: string): Promise<HeadResult> {
  const cmd = new HeadObjectCommand({ Bucket: bucket(), Key: key });
  try {
    const res = await s3().send(cmd);
    return {
      size: typeof res.ContentLength === 'number' ? res.ContentLength : 0,
      contentType: res.ContentType,
    };
  } catch (err: unknown) {
    const e = err as { $metadata?: { httpStatusCode?: number }; name?: string };
    if (e.$metadata?.httpStatusCode === 404 || e.name === 'NotFound') {
      throw AppError.notFound('object_not_found');
    }
    throw err;
  }
}

// Read first N bytes via Range request — used for magic-byte verification.
async function readHead(key: string, n = 16): Promise<Uint8Array> {
  const cmd = new GetObjectCommand({
    Bucket: bucket(),
    Key: key,
    Range: `bytes=0-${n - 1}`,
  });
  const res: GetObjectCommandOutput = await s3().send(cmd);
  const body = res.Body;
  if (!body) throw AppError.internal('storage_read_failed');

  // Body is a readable stream in node — collect into Buffer.
  const stream = body as unknown as NodeJS.ReadableStream;
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    if (Buffer.isBuffer(chunk)) chunks.push(chunk);
    else if (typeof chunk === 'string') chunks.push(Buffer.from(chunk));
    else chunks.push(Buffer.from(chunk as ArrayBuffer));
  }
  return new Uint8Array(Buffer.concat(chunks));
}

export async function verifyMagicBytes(key: string, expectedMime: string): Promise<boolean> {
  const head = await readHead(key, 16);
  return matchesMagicBytes(head, expectedMime);
}

// Combined helper: verify object exists, content-type matches expected mime,
// and magic bytes match. Use this from listing/KYC submit before persisting key refs.
export async function assertObjectExistsAndValid(key: string, expectedMime: string): Promise<void> {
  const meta = await headObject(key);
  if (meta.contentType && meta.contentType !== expectedMime) {
    throw AppError.badRequest('mime_mismatch', `Content-Type mismatch: ${meta.contentType}`);
  }
  const ok = await verifyMagicBytes(key, expectedMime);
  if (!ok) {
    throw AppError.badRequest('magic_bytes_mismatch', 'File content does not match declared mime');
  }
}

export async function deleteObject(key: string): Promise<void> {
  await s3().send(new DeleteObjectCommand({ Bucket: bucket(), Key: key }));
}
