import { parseInputNumber } from '@shared/utils/parseInputNumber';
import { decodePricingPolicy } from '@shared/picturebook/publicApi';
import type { ImageModel, Price } from '@shared/picturebook/publicTypes';
import type { PricingPolicy } from '@shared/picturebook/capabilities';
import type { AdminModel, ModelInput } from './adminApi';

export interface PriceDraft {
  paper: string;
  brush: string;
  fallback: PricingPolicy['fallback'];
  tiers: PricingPolicy['tiers'];
  sizes: { width: string; height: string; paper: string; brush: string }[];
}

export function initialPrices(model: Pick<ImageModel, 'price' | 'pricing'>): PriceDraft {
  return {
    ...(model.pricing?.default ?? model.price),
    fallback: model.pricing?.fallback ?? 'default',
    tiers: model.pricing?.tiers ?? [],
    sizes: (model.pricing?.sizes ?? []).map((row) => ({
      ...row,
      width: String(row.width),
      height: String(row.height),
    })),
  };
}

export function priceDimension(text: string) {
  const n = parseInputNumber(text);
  return n !== null && Number.isInteger(n) && n >= 1 && n <= 65536 ? n : null;
}

export function wholeUnits(text: string) {
  return text.trim().replace(/^0+(?=[0-9])/, '');
}

function price(row: Price) {
  return { paper: wholeUnits(row.paper), brush: wholeUnits(row.brush) };
}

export function draftPricing(value: PriceDraft): PricingPolicy {
  return decodePricingPolicy({
    default: price(value),
    fallback: value.fallback,
    tiers: value.tiers.map((row) => ({ tier: row.tier, ...price(row) })),
    sizes: value.sizes.map((row) => ({
      ...price(row),
      width: priceDimension(row.width),
      height: priceDimension(row.height),
    })),
  });
}

export function modelDraft(
  model: AdminModel,
  enabled = model.enabled,
  prices = initialPrices(model),
): ModelInput | null {
  try {
    const pricing = draftPricing(prices);
    return { expected_revision: model.revision, enabled, price: pricing.default, pricing };
  } catch {
    return null;
  }
}
