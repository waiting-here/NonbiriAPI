import { useEffect, useEffectEvent } from 'react';
import { apiFetch } from '@shared/query/http';
import type { UserSessionResponse } from '../data';

// Session refreshes may calibrate the clock. Only an actual foreground display
// creates an observation, and a reconnect retries the original event time.
export function useForegroundLanguage(
  account: string | undefined,
  language: string | undefined,
  clock: UserSessionResponse['foregroundClock'],
  pathname: string,
) {
  const ready = Boolean(clock);
  const serverTime = useEffectEvent(() =>
    clock ? Math.floor(clock.serverMS + performance.now() - clock.receivedMS) : 0,
  );
  useEffect(() => {
    if (!ready || !account || (language !== 'zh' && language !== 'en')) return;
    let observedAt = 0;
    let controller: AbortController | undefined;
    let frame = 0;
    let pending = false;
    const visible = () => document.visibilityState === 'visible' && document.hasFocus();
    const send = () => {
      if (!pending || !visible() || controller) return;
      const request = new AbortController();
      controller = request;
      void apiFetch('/api/me/foreground-language', {
        method: 'PUT',
        json: { user_id: account, lang: language, observed_at_ms: observedAt },
        signal: request.signal,
      })
        .then(() => {
          if (controller === request) pending = false;
        })
        .catch(() => {
          // Best effort. A reconnect or a new foreground visit can try again.
        })
        .finally(() => {
          if (controller === request) controller = undefined;
        });
    };
    const leave = () => {
      window.cancelAnimationFrame(frame);
      frame = 0;
      controller?.abort();
      controller = undefined;
      observedAt = 0;
      pending = false;
    };
    const enter = () => {
      if (!visible()) {
        leave();
        return;
      }
      if (frame || observedAt) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        if (!visible()) return;
        observedAt = serverTime();
        pending = true;
        send();
      });
    };
    enter();
    document.addEventListener('visibilitychange', enter);
    window.addEventListener('focus', enter);
    window.addEventListener('blur', leave);
    window.addEventListener('online', send);
    return () => {
      leave();
      document.removeEventListener('visibilitychange', enter);
      window.removeEventListener('focus', enter);
      window.removeEventListener('blur', leave);
      window.removeEventListener('online', send);
    };
  }, [account, language, ready, pathname]);
}
