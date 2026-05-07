import { LedgerDirection, Prisma } from '@prisma/client';
import { AppError } from './app-error.js';

export type LedgerEntryInput = {
  account: string;
  refType: string;
  refId: bigint;
  amount: bigint;
  direction: LedgerDirection;
};

// Each posting must be balanced — sum(D) === sum(C). The platform-wide ledger
// is double-entry: an event maps to ≥2 entries with offsetting directions.
export function assertBalanced(entries: LedgerEntryInput[]): void {
  if (entries.length < 2) {
    throw AppError.internal('ledger_unbalanced', 'A ledger posting needs ≥2 entries');
  }
  let dr = 0n;
  let cr = 0n;
  for (const e of entries) {
    if (e.amount <= 0n) {
      throw AppError.internal('ledger_unbalanced', 'amount must be positive');
    }
    if (e.direction === LedgerDirection.D) dr += e.amount;
    else cr += e.amount;
  }
  if (dr !== cr) {
    throw AppError.internal('ledger_unbalanced', `sum(D)=${dr} sum(C)=${cr}`);
  }
}

export async function record(
  tx: Prisma.TransactionClient,
  entries: LedgerEntryInput[],
): Promise<void> {
  assertBalanced(entries);
  await tx.ledgerEntry.createMany({
    data: entries.map((e) => ({
      account: e.account,
      refType: e.refType,
      refId: e.refId,
      amount: e.amount,
      direction: e.direction,
    })),
  });
}
