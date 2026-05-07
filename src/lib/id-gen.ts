import { prisma } from '../config/prisma.js';

export async function nextListingId(now: Date = new Date()): Promise<string> {
  const year = now.getUTCFullYear();
  const rows = await prisma.$queryRaw<{ nextval: bigint }[]>`SELECT nextval('listings_seq') AS nextval`;
  const n = Number(rows[0]?.nextval ?? 0);
  return `XN-${year}-${n.toString().padStart(4, '0')}`;
}
