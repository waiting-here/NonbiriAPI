import { useCallback, useEffect, useRef, useState } from 'react';
import type { EngineState } from './engine/types';

const preference = 'nonbiri.games.sound.v1.fatfish';
function wanted() {
  try {
    return localStorage.getItem(preference) === 'true';
  } catch {
    return false;
  }
}

// Short, locally synthesized cues. Sound is optional and never controls time.
export function useFishSounds(
  session: object,
  active: boolean,
  state: EngineState | null,
  fed: number,
  lost: number,
) {
  const [enabled, setEnabled] = useState(wanted);
  const context = useRef<AudioContext | null>(null);
  const unlock = useCallback(() => {
    try {
      if (typeof AudioContext === 'undefined') return;
      const ctx = (context.current ??= new AudioContext());
      if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
    } catch {
      /* The visual event stays available when audio is unavailable. */
    }
  }, []);
  const ping = useCallback((freq: number, end: number, delay = 0) => {
    const ctx = context.current;
    if (document.hidden || !ctx || ctx.state === 'closed') return;
    try {
      const oscillator = ctx.createOscillator(),
        gain = ctx.createGain(),
        start = ctx.currentTime + delay;
      oscillator.type = 'sine';
      oscillator.frequency.setValueAtTime(freq, start);
      oscillator.frequency.exponentialRampToValueAtTime(end, start + 0.096);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.055, start + 0.014);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.19);
      oscillator.connect(gain);
      gain.connect(ctx.destination);
      oscillator.start(start);
      oscillator.stop(start + 0.2);
    } catch {
      /* Continue silently. */
    }
  }, []);
  const off = useCallback(() => {
    const ctx = context.current;
    context.current = null;
    if (ctx && ctx.state !== 'closed') void ctx.close().catch(() => undefined);
  }, []);
  const toggle = () => {
    if (enabled) off();
    else {
      unlock();
      ping(523, 784);
    }
    try {
      localStorage.setItem(preference, String(!enabled));
    } catch {
      /* Session only. */
    }
    setEnabled(!enabled);
  };
  const previous = useRef({ session, tick: state?.tick ?? 0, fed, lost, open: 0, lastPing: -1e3 });
  useEffect(() => {
    if (!enabled || !active) return;
    const visibility = () => {
      if (document.hidden) off();
    };
    document.addEventListener('visibilitychange', visibility);
    return () => {
      document.removeEventListener('visibilitychange', visibility);
      off();
    };
  }, [active, enabled, off, session]);
  const tick = state?.tick ?? 0;
  const open = state?.gates.filter((g) => g.open).length ?? 0;
  useEffect(() => {
    const before = previous.current;
    const next = { session, tick, fed, lost, open, lastPing: before.lastPing };
    previous.current = next;
    if (
      !active ||
      !enabled ||
      before.session !== session ||
      tick <= before.tick ||
      tick - before.tick > 60 ||
      document.hidden
    ) {
      if (tick < before.tick || before.session !== session) next.lastPing = -1e3;
      return;
    }
    if (fed > before.fed && tick - before.lastPing >= 5) {
      next.lastPing = tick;
      const tone = [523, 659, 784, 880, 1047][(fed - 1) % 5];
      ping(tone * 0.84, tone);
      if (state?.terminal) ping(784, 1047, 0.09);
    } else if (lost > before.lost) ping(295, 144);
    else if (open > before.open && before.tick > 0) ping(392, 659);
  }, [session, enabled, active, tick, fed, lost, open, ping, state?.terminal]);
  return { enabled, toggle, gesture: enabled && active ? unlock : undefined };
}
