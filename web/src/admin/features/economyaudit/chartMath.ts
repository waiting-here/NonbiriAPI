const PLOT_SCALE = 1_000_000n;

// Use powers of ten, not the largest sample itself. Regular axis ticks
// then represent regular ledger amounts, even with 128-bit balances.
export function chartDivisor(maximum: bigint) {
  return maximum <= PLOT_SCALE ? PLOT_SCALE : 10n ** BigInt(maximum.toString().length - 1);
}

export function chartRatio(value: string, maximum: bigint): number {
  if (maximum <= 0n) return 0;
  return Number((BigInt(value) * PLOT_SCALE) / maximum);
}

export function chartAmountAtRatio(value: number, maximum: bigint): string {
  if (!Number.isFinite(value) || maximum <= 0n) return '0';
  const scaled = BigInt(Math.round(value));
  return ((maximum * scaled) / PLOT_SCALE).toString();
}
