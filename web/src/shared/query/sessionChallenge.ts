type Challenge =
  'account_changed' | 'mfa_required' | 'discord_access_frozen' | 'discord_access_unavailable';
type Handler = (code: Challenge) => void;
type Capture = () => Handler | undefined;
const observers = new Set<Capture>();

/** Bind any challenge to the account that started the request. */
export function captureSessionChallenge(path: string) {
  const handlers = path.startsWith('/api/') ? [...observers].map((capture) => capture()) : [];
  return (status: number, code: string | undefined) => {
    if (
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
