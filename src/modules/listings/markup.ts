export type Severity = 'low' | 'medium' | 'high';

export function markup(severity: Severity): number {
  switch (severity) {
    case 'low':
      return 1.1;
    case 'medium':
      return 1.14;
    case 'high':
      return 1.18;
  }
}

export function computeListPrice(minPrice: bigint, severity: Severity): bigint {
  const m = markup(severity);
  // Round up to nearest 1_000 VND.
  const raw = Number(minPrice) * m;
  const rounded = Math.ceil(raw / 1000) * 1000;
  return BigInt(rounded);
}
