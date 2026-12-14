import { useEffect, useEffectEvent, useRef } from 'react';
import { apiFetch } from '@shared/query/http';
import {
  bestForegroundClock,
  foregroundClockLifetime,
  readForegroundClock,
  type ForegroundClockSample,
} from '../foregroundClock';

// Session refreshes may calibrate the clock. Only an actual foreground display
// creates an observation, and a reconnect retries the original event time.
export function useForegroundLanguage(
  account: string | undefined,
  language: string | undefined,
  clock: ForegroundClockSample | undefined,
  pathname: string,
) {
  const ready = Boolean(clock);
  const lastProbe = useRef<ForegroundClockSample | undefined>(undefined);
  const displayTime = useEffectEvent(async (displayedMS: number, signal: AbortSignal) => {
    if (!clock) return;
    const now = performance.now();
    let sample = bestForegroundClock(lastProbe.current, clock);
    // An ordinary session read already constrains the error to half a second.
    // Refine slow first reads only while a real display is waiting to be recorded.
    if (
      now - sample.receivedMS > foregroundClockLifetime ||
      (sample.roundTripMS > 1000 &&
        (!lastProbe.current || now - lastProbe.current.receivedMS > foregroundClockLifetime))
    ) {
      let fresh: ForegroundClockSample | undefined;
      await apiFetch('/api/me/foreground-language', {
        method: 'HEAD',
        signal,
        readHeaders(headers) {
          fresh = readForegroundClock(headers, now);
        },
      });
      if (signal.aborted || !fresh) return;
      lastProbe.current = fresh;
      sample = bestForegroundClock(sample, fresh);
    }
    return Math.floor(sample.serverMS + displayedMS - sample.receivedMS + sample.roundTripMS / 2);
  });
  useEffect(() => {
    if (!ready || !account || (language !== 'zh' && language !== 'en')) return;
    let displayedMS: number | undefined;
    let observedAt: number | undefined;
    let controller: AbortController | undefined;
    let frame = 0;
    let pending = false;
    const visible = () => document.visibilityState === 'visible' && document.hasFocus();
    const send = async () => {
      if (!pending || displayedMS === undefined || !visible() || controller) return;
      const request = new AbortController();
      controller = request;
      try {
        const stamp = observedAt ?? (await displayTime(displayedMS, request.signal));
        if (stamp === undefined || request.signal.aborted || !visible()) return;
        observedAt = stamp;
        await apiFetch('/api/me/foreground-language', {
          method: 'PUT',
          json: { user_id: account, lang: language, observed_at_ms: stamp },
          signal: request.signal,
        });
        if (controller === request) pending = false;
      } catch {
        // A reconnect can calibrate the original display or resend its frozen timestamp.
      } finally {
        if (controller === request) controller = undefined;
      }
    };
    const leave = () => {
      window.cancelAnimationFrame(frame);
      frame = 0;
      controller?.abort();
      controller = undefined;
      displayedMS = undefined;
      observedAt = undefined;
      pending = false;
    };
    const enter = () => {
      if (!visible()) {
        leave();
        return;
      }
      if (frame || displayedMS !== undefined) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        if (!visible()) return;
        displayedMS = performance.now();
        pending = true;
        void send();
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
