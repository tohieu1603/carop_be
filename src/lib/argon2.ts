import argon2 from 'argon2';

const ARGON2_OPTS = {
  type: argon2.argon2id,
  memoryCost: 64 * 1024,
  timeCost: 3,
  parallelism: 4,
} as const;

// Pre-computed dummy hash to mitigate timing attacks when user not found.
// Computed lazily on first miss; cached for the process lifetime.
let DUMMY_HASH: string | null = null;
async function getDummyHash(): Promise<string> {
  if (!DUMMY_HASH) DUMMY_HASH = await argon2.hash('xxxxx-not-a-real-password-xxxxx', ARGON2_OPTS);
  return DUMMY_HASH;
}

export async function hashPassword(plain: string): Promise<string> {
  return argon2.hash(plain, ARGON2_OPTS);
}

export async function verifyPassword(hash: string | null | undefined, plain: string): Promise<boolean> {
  if (!hash) {
    // Burn equivalent CPU on a dummy hash to make timing indistinguishable from a real miss.
    const dummy = await getDummyHash();
    try {
      await argon2.verify(dummy, plain);
    } catch {
      // ignore
    }
    return false;
  }
  try {
    return await argon2.verify(hash, plain);
  } catch {
    return false;
  }
}
