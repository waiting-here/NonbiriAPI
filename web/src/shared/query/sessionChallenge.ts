import { isGamePath } from './gameAccount';

type Challenge =
  | 'unauthorized'
  | 'account_changed'
  | 'mfa_required'
  | 'discord_access_frozen'
  | 'discord_access_unavailable';
type Handler = (code: Challenge) => void;
type Capture = (account?: string) => Handler | undefined;
const observers = new Set<Capture>();

/** Bind any challenge to the account that started the request. */
export function captureSessionChallenge(path: string, account?: string) {
  const handlers = path.startsWith('/api/')
    ? [...observers].map((capture) => capture(account))
    : [];
  return (status: number, code: string | undefined) => {
    if (
      // A bare 401 (including a HEAD response) or a rejected credential
      // elsewhere is not enough to close a login.
      (status === 401 &&
        code === 'unauthorized' &&
        (path === '/api/events' || isGamePath(path) || (path === '/api/me' && !!account))) ||
      (status === 409 && code === 'account_changed') ||
      (status === 403 && (code === 'mfa_required' || code === 'discord_access_frozen')) ||
      (status === 503 && code === 'discord_access_unavailable')
    ) {
      for (const notify of handlers) notify?.(code);
    }
  };
}

export function observeSessionChallenge(capture: Capture): () => void {
  observers.add(capture);
  return () => {
    observers.delete(capture);
  };
}
