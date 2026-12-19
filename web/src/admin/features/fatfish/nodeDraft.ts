import type { Amounts, Condition, GraphLayout, NodeRecord, PeriodRecord } from './api';
import { nextPosition, positioned } from './nodePositions';

const zero: Amounts = {
  unlock_cost: '0',
  ticket_price: '0',
  first_clear_reward: '0',
  star_rewards: ['0', '0', '0'],
};
const amountPattern = /^(0|[1-9]\d*)(?:\.[0-9]{0,2}[1-9])?$/;
export function validAmount(value: string): boolean {
  if (value.length > 42 || !amountPattern.test(value)) return false;
  const [whole, frac = ''] = value.split('.');
  return BigInt(whole + frac.padEnd(3, '0')) < 1n << 127n;
}

export function creditInput(value: string) {
  const raw = value.trim();
  if (!/^(?:\d+(?:\.\d{0,3})?|\.\d{1,3})$/.test(raw)) return null;
  const [whole, frac = ''] = raw.split('.');
  const decimal = frac.replace(/0+$/, '');
  const amount = (whole.replace(/^0+(?=\d)/, '') || '0') + (decimal ? '.' + decimal : '');
  return validAmount(amount) ? amount : null;
}
export function creditAmounts(amounts: Amounts): Amounts | null {
  const unlock_cost = creditInput(amounts.unlock_cost);
  const ticket_price = creditInput(amounts.ticket_price);
  const first_clear_reward = creditInput(amounts.first_clear_reward);
  const [a, b, c] = amounts.star_rewards.map(creditInput);
  if (!unlock_cost || !ticket_price || !first_clear_reward || !a || !b || !c) return null;
  return { unlock_cost, ticket_price, first_clear_reward, star_rewards: [a, b, c] };
}

export interface NodeDraft {
  title: string;
  description: string;
  mapX: string;
  mapY: string;
  order: string;
  versionID: string;
  condition: Condition;
  hidden: boolean;
  amounts: Amounts;
}
export function nodeDraft(
  node: NodeRecord | null,
  period: PeriodRecord,
  layout?: GraphLayout,
): NodeDraft {
  const nodes = period.nodes ?? [];
  const point = node ?? nextPosition(positioned(nodes, layout));
  const occupied = new Set(nodes.map((n) => n.order));
  let order = Math.max(-1, ...occupied) + 1;
  if (order > 127) order = 0;
  while (occupied.has(order) && order < 127) order++;
  return {
    title: node?.title ?? '',
    description: node?.description ?? '',
    mapX: String(point.map_x),
    mapY: String(point.map_y),
    order: String(node?.order ?? order),
    versionID: node?.version_id ?? '',
    condition: node?.condition ?? {},
    hidden: node?.hidden ?? false,
    amounts: node?.amounts ?? zero,
  };
}
export function mergeNodeDraft(base: NodeDraft, mine: NodeDraft, latest: NodeDraft): NodeDraft {
  const star = (i: number) =>
    mine.amounts.star_rewards[i] === base.amounts.star_rewards[i]
      ? latest.amounts.star_rewards[i]
      : mine.amounts.star_rewards[i];
  const amount = (name: keyof Omit<Amounts, 'star_rewards'>) =>
    mine.amounts[name] === base.amounts[name] ? latest.amounts[name] : mine.amounts[name];
  return {
    ...latest,
    title: mine.title === base.title ? latest.title : mine.title,
    description: mine.description === base.description ? latest.description : mine.description,
    order: mine.order === base.order ? latest.order : mine.order,
    versionID: mine.versionID === base.versionID ? latest.versionID : mine.versionID,
    condition:
      JSON.stringify(mine.condition) === JSON.stringify(base.condition)
        ? latest.condition
        : mine.condition,
    hidden: mine.hidden === base.hidden ? latest.hidden : mine.hidden,
    amounts: {
      unlock_cost: amount('unlock_cost'),
      ticket_price: amount('ticket_price'),
      first_clear_reward: amount('first_clear_reward'),
      star_rewards: [star(0), star(1), star(2)],
    },
  };
}
export function wholeNumber(raw: string, low: number, high: number) {
  return /^-?\d+$/.test(raw) && Number(raw) >= low && Number(raw) <= high;
}
