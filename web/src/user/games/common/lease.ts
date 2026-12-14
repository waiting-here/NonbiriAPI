import { withSignal } from '@shared/query/cancellation';
import { createOpaqueID, isConflict, isServiceStopped } from './request';

export interface GameLeaseState {
  sessionID: string;
  value: 'active' | 'lost' | 'stopped' | 'renewing';
}

/** Both games renew a 15-second lease every five seconds while a session is open. */
export function keepGameLease(
  sessionID: string,
  request: (sessionID: string, leaseID: string, signal: AbortSignal) => Promise<number>,
  onState: (state: GameLeaseState) => void,
  onConflict: () => void,
) {
  const lifetime = new AbortController();
  const leaseID = createOpaqueID('gle_');
  let inFlight = false;
  let status: GameLeaseState['value'] | undefined;
  const update = (value: GameLeaseState['value']) => {
    if (status === value) return;
    status = value;
    onState({ sessionID, value });
  };
  const renew = async () => {
    if (inFlight) return;
    inFlight = true;
    if (status !== 'active') update('renewing');
    try {
      await withSignal([lifetime.signal], (signal) => request(sessionID, leaseID, signal), 15_000);
      if (!lifetime.signal.aborted) update('active');
    } catch (error) {
      if (!lifetime.signal.aborted) {
        update(isServiceStopped(error) ? 'stopped' : 'lost');
        if (isConflict(error)) onConflict();
      }
    } finally {
      inFlight = false;
    }
  };
  void renew();
  const timer = window.setInterval(() => void renew(), 5000);
  return () => {
    window.clearInterval(timer);
    lifetime.abort();
  };
}
