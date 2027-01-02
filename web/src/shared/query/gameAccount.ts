import type { QueryClient } from '@tanstack/react-query';

const sessionKey = ['user', 'session'] as const;

// A late callback can outlive the route and even its React tree. Keep the
// original player until the document is reloaded, including during retries.
export class GameAccountChanged extends Error {}

export function isGamePath(path: string) {
  return /^\/api\/games(?:[/?#]|$)/.test(path);
}

class GameAccount {
  private client?: QueryClient;
  private player?: string;
  private changed = false;
  private readonly listeners = new Set<() => void>();

  connect(client: QueryClient) {
    this.client = client;
  }

  subscribe = (notify: () => void) => {
    this.listeners.add(notify);
    return () => {
      this.listeners.delete(notify);
    };
  };

  needsReload(account: string | undefined) {
    return this.changed || (this.player !== undefined && account !== this.player);
  }

  prepare(path: string, headers: Headers, method = 'GET') {
    const client = this.client;
    if (!client || !isGamePath(path)) return;
    const current = () => client.getQueryData<{ user: { id: string } }>(sessionKey)?.user.id;
    const account = current();
    // The home page also reads this status. It has no game callbacks to
    // resume and must remain available after an account change.
    const reminder = method === 'GET' && path === '/api/games/whale-haven/availability';
    if (!account || (!reminder && this.needsReload(account))) throw new GameAccountChanged();
    if (!reminder) this.player = account;
    headers.set('X-Expected-User-ID', account);

    return (status: number, code?: string) => {
      // A rule or price update is a different 409. Never interpret an account
      // switch as an invitation to reapply a pending move to the new player.
      if (current() !== account || (!reminder && this.changed)) throw new GameAccountChanged();
      if (status === 409 && code === 'account_changed') {
        if (this.player === account && !this.changed) {
          this.changed = true;
          this.listeners.forEach((notify) => notify());
        }
        void client.invalidateQueries({ queryKey: sessionKey, exact: true });
        throw new GameAccountChanged();
      }
    };
  }
}

export const gameAccount = new GameAccount();
