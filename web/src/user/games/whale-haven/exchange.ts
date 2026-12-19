import type { Profile } from './api';

// Match the service's per-lot rounding. Each destination receives its own
// whole milli-credit share before the remainder is credited to the player.
export function exchangePerLot(values: Profile['settings']['values']) {
  const gross = BigInt(values.lot_gross_milli);
  const cuts = [values.platform_cut_bp, values.welfare_cut_bp, values.thursday_cut_bp].map(
    (bp) => (gross * BigInt(bp)) / 10000n,
  );
  return { cuts, net: gross - cuts[0] - cuts[1] - cuts[2] };
}

// This is a hint from the last snapshot. Opening Coins still reads availability.
export function hasExchangeLot({ settings, snapshot }: Profile) {
  const { values } = settings;
  const { wallet } = snapshot;
  return (
    settings.exchange_enabled &&
    wallet.pearls + (wallet.pendingSocialPearls ?? 0) >= values.lot_pearls &&
    values.daily_exchange_pearls - wallet.dailyPearlExchanged >= values.lot_pearls &&
    BigInt(wallet.generalMilli) + exchangePerLot(values).net <= BigInt(values.wallet_cap_milli)
  );
}
