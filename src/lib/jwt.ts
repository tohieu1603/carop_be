import jwt, { type SignOptions, type Algorithm } from 'jsonwebtoken';
import { randomUUID } from 'node:crypto';
import { env } from '../config/env.js';

export type AccessClaims = {
  sub: string;
  role: string;
  tv: number;
  type: 'access';
  jti?: string;
  iat?: number;
  exp?: number;
};

export type RefreshClaims = {
  sub: string;
  jti: string;
  tv: number;
  type: 'refresh';
  iat?: number;
  exp?: number;
};

const ALG: Algorithm = 'HS256';

export function signAccess(args: { sub: string; role: string; tv: number }): string {
  const opts: SignOptions = { algorithm: ALG, expiresIn: env.JWT_ACCESS_TTL as SignOptions['expiresIn'] };
  // jti makes every issuance distinct even within the same iat second.
  return jwt.sign(
    { sub: args.sub, role: args.role, tv: args.tv, type: 'access', jti: randomUUID() },
    env.JWT_ACCESS_SECRET,
    opts,
  );
}

export function signRefresh(args: { sub: string; jti: string; tv: number }): string {
  const opts: SignOptions = { algorithm: ALG, expiresIn: env.JWT_REFRESH_TTL as SignOptions['expiresIn'] };
  return jwt.sign({ sub: args.sub, jti: args.jti, tv: args.tv, type: 'refresh' }, env.JWT_REFRESH_SECRET, opts);
}

export function verifyAccess(token: string): AccessClaims {
  const decoded = jwt.verify(token, env.JWT_ACCESS_SECRET, { algorithms: [ALG] }) as unknown;
  if (!decoded || typeof decoded !== 'object') throw new Error('invalid_access_token');
  const c = decoded as Partial<AccessClaims>;
  if (c.type !== 'access' || typeof c.sub !== 'string' || typeof c.role !== 'string' || typeof c.tv !== 'number') {
    throw new Error('invalid_access_token');
  }
  return c as AccessClaims;
}

export function verifyRefresh(token: string): RefreshClaims {
  const decoded = jwt.verify(token, env.JWT_REFRESH_SECRET, { algorithms: [ALG] }) as unknown;
  if (!decoded || typeof decoded !== 'object') throw new Error('invalid_refresh_token');
  const c = decoded as Partial<RefreshClaims>;
  if (c.type !== 'refresh' || typeof c.sub !== 'string' || typeof c.jti !== 'string' || typeof c.tv !== 'number') {
    throw new Error('invalid_refresh_token');
  }
  return c as RefreshClaims;
}
