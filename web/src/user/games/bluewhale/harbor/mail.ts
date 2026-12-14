export const mailPerTier = 5;
export const mailCapacity = (tier: number) => 10 + mailPerTier * Math.min(5, Math.max(0, tier - 1));
export const mailUploadTime = 4;

export interface MailPile {
  tier: number;
  value: number;
}
export interface Mailbag {
  piles: MailPile[];
  maxShield?: number;
  uploadUntil?: number;
  facingLeft?: boolean;
  provoked?: boolean;
}

export const mailCount = (bag: Mailbag) =>
  bag.piles.reduce((n, pile) => n + pile.value / pile.tier, 0);
