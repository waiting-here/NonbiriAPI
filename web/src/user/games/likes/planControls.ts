import type { ModeCatalog } from './catalog';
import type { Choice, Plan, Player, Purchase } from './types';
import { chosenEffect } from './labels';

// This controls the local form only. The server validates the submitted plan.
export function shopPrices(catalog: ModeCatalog, player: Player) {
  const harness = catalog.harnesses.find((h) => h.id === player.harness);
  const discount =
    catalog.passives.find(
      (p) => p.kind === 'VALUE_SUBSCRIPTION' && harness?.passives.includes(p.id),
    )?.p ?? 0;
  return {
    sub: Math.max(0, catalog.parameters.SUB_PRICE - discount),
    api: catalog.parameters.API_PRICE,
    charge: catalog.parameters.CHARGE_PRICE,
    cleanse: catalog.parameters.CLEANSE_PRICE,
    regulator: catalog.parameters.REGULATOR_PRICE,
  };
}

export function targetsSelf(catalog: ModeCatalog, player: Player, choice: Choice) {
  const effect = chosenEffect(catalog, player, choice);
  return (
    effect?.kind === 'CLEANSE' ||
    (effect?.kind === 'CLEANSE_OR_DISPEL' && choice.cleanseMode !== 'opponent')
  );
}

// The server checks all skill targets against the board after shopping.
export function withPurchases(
  catalog: ModeCatalog,
  player: Player,
  plan: Plan,
  purchases: Purchase[],
): Plan {
  const removed = purchases.find((p) => p.item === 'cleanse')?.target;
  const prune = (choice: Choice): Choice =>
    removed && choice.targets?.includes(removed) && targetsSelf(catalog, player, choice)
      ? { ...choice, targets: choice.targets.filter((key) => key !== removed) }
      : choice;
  return { purchases, main: plan.main && prune(plan.main), extra: plan.extra.map(prune) };
}

export function planControls(catalog: ModeCatalog, player: Player, round: number, plan: Plan) {
  const prices = shopPrices(catalog, player);
  const shopping = plan.purchases.reduce((sum, p) => sum + prices[p.item], 0);
  const target =
    shopping <= player.gold ? plan.purchases.find((p) => p.item === 'cleanse')?.target : undefined;
  const skipCasting =
    player.stunned &&
    player.effects.some((s) => s.kind === 'STUN' && s.activeFrom <= round && s.key !== target);
  // Token, image and energy shortages can cause a legal overload. Gold cannot.
  const casting =
    !skipCasting && plan.main
      ? [plan.main, ...plan.extra].reduce(
          (sum, choice) =>
            sum + (catalog.skills.find((skill) => skill.id === choice.skillId)?.gold ?? 0),
          0,
        )
      : 0;
  return { affordable: shopping + casting <= player.gold, skipCasting };
}
