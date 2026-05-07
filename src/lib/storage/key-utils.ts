import { AppError } from '../app-error.js';

export type Folder = 'listing' | 'kyc' | 'blog' | 'inspection' | 'avatar';

export const ALLOWED_FOLDERS: readonly Folder[] = [
  'listing',
  'kyc',
  'blog',
  'inspection',
  'avatar',
] as const;

const FOLDER_REGEX = /^(listing|kyc|blog|inspection|avatar)$/;

// MIME allowlists per folder. Strict matching only.
export const MIME_RULES: Record<Folder, readonly string[]> = {
  listing: ['image/jpeg', 'image/png', 'image/webp'],
  kyc: ['image/jpeg', 'image/png', 'application/pdf'],
  blog: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'],
  inspection: ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'],
  avatar: ['image/jpeg', 'image/png', 'image/webp'],
};

// Max size (bytes) per folder.
export const SIZE_LIMITS: Record<Folder, number> = {
  listing: 10 * 1024 * 1024,
  kyc: 5 * 1024 * 1024,
  blog: 8 * 1024 * 1024,
  inspection: 10 * 1024 * 1024,
  avatar: 4 * 1024 * 1024,
};

// Privacy tier: public objects can be served via direct URL; private require signed GET.
export const PRIVATE_FOLDERS: readonly Folder[] = ['kyc', 'inspection'];

const EXT_BY_MIME: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'application/pdf': 'pdf',
};

export function extFromMime(mime: string): string {
  const ext = EXT_BY_MIME[mime];
  if (!ext) throw AppError.badRequest('invalid_mime', `Unsupported mime: ${mime}`);
  return ext;
}

export function assertFolder(input: unknown): Folder {
  if (typeof input !== 'string' || !FOLDER_REGEX.test(input)) {
    throw AppError.badRequest('invalid_folder', 'Folder không hợp lệ');
  }
  return input as Folder;
}

export function assertMime(folder: Folder, mime: unknown): string {
  if (typeof mime !== 'string') throw AppError.badRequest('invalid_mime');
  const allow = MIME_RULES[folder];
  if (!allow.includes(mime)) {
    throw AppError.badRequest('invalid_mime', `Mime "${mime}" không cho phép cho folder "${folder}"`);
  }
  return mime;
}

export function assertSize(folder: Folder, size: unknown): number {
  if (typeof size !== 'number' || !Number.isInteger(size) || size <= 0) {
    throw AppError.badRequest('invalid_size', 'Size phải là số nguyên dương');
  }
  const max = SIZE_LIMITS[folder];
  if (size > max) {
    throw AppError.badRequest('size_exceeded', `Size vượt giới hạn ${max} bytes`);
  }
  return size;
}

export function yyyymm(d: Date = new Date()): string {
  const y = d.getUTCFullYear().toString();
  const m = (d.getUTCMonth() + 1).toString().padStart(2, '0');
  return `${y}${m}`;
}

// Validate key shape, prevent path traversal. Used when accepting key references
// from clients (eg. listing.create body references uploaded keys).
const KEY_REGEX = /^(listing|kyc|blog|inspection|avatar)\/\d{6}\/[0-9A-HJKMNP-TV-Z]{26}\.[a-z0-9]{2,4}$/;

export function assertKey(key: unknown): string {
  if (typeof key !== 'string' || key.length > 200) {
    throw AppError.badRequest('invalid_key');
  }
  if (key.includes('..') || key.includes('//') || key.startsWith('/')) {
    throw AppError.badRequest('invalid_key');
  }
  if (!KEY_REGEX.test(key)) {
    throw AppError.badRequest('invalid_key');
  }
  return key;
}

export function folderOfKey(key: string): Folder {
  const folder = key.split('/')[0];
  if (!folder || !ALLOWED_FOLDERS.includes(folder as Folder)) {
    throw AppError.badRequest('invalid_key');
  }
  return folder as Folder;
}
