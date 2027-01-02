import type { Snapshot } from './types';

const shardTickets = [
  { id: 'ticket-n', rarity: 'N', price: 'n_ticket', quantity: 1, ticket: 'permanent' },
  { id: 'ticket-r', rarity: 'R', price: 'r_ticket', quantity: 1, ticket: 'permanent' },
  { id: 'ticket-sr', rarity: 'SR', price: 'sr_ticket', quantity: 1, ticket: 'limited' },
  { id: 'ticket-ssr', rarity: 'SSR', price: 'ssr_tickets', quantity: 2, ticket: 'limited' },
] as const;

export function shardTicket(product: string | undefined) {
  return shardTickets.find(({ id }) => id === product || id + '-unlimited' === product);
}

export function shardTicketOffers(shop: Snapshot['shop']) {
  return shardTickets.map(({ price, ...offer }) => ({ ...offer, cost: BigInt(shop[price]) }));
}
