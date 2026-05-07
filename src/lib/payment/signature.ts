import { createHmac, timingSafeEqual } from 'node:crypto';

export function sign(rawBody: Buffer | string, secret: string): string {
  const buf = typeof rawBody === 'string' ? Buffer.from(rawBody, 'utf8') : rawBody;
  return createHmac('sha256', secret).update(buf).digest('hex');
}

export function verify(rawBody: Buffer | string, signatureHex: string, secret: string): boolean {
  const expected = sign(rawBody, secret);
  if (signatureHex.length !== expected.length) return false;
  try {
    return timingSafeEqual(Buffer.from(signatureHex, 'utf8'), Buffer.from(expected, 'utf8'));
  } catch {
    return false;
  }
}
