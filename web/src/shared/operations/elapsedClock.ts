/** Count time since a server read. A user changing the device clock while
 * looking at a page must not change its countdown. Some mobile browsers
 * pause the monotonic clock in the background, so also sample wall time
 * across a visibility change. Call the returned function on both edges. */
export function elapsedClock(receivedAt = Date.now()) {
  let elapsed = Math.max(0, Date.now() - receivedAt);
  let sample = performance.now();
  let hiddenAt = document.hidden ? Date.now() : undefined;

  return () => {
    const now = performance.now();
    const wall = Date.now();
    const suspended = hiddenAt === undefined ? 0 : wall - hiddenAt;
    elapsed += Math.max(0, now - sample, suspended);
    sample = now;
    hiddenAt = document.hidden ? wall : undefined;
    return elapsed;
  };
}

/** Run at most once per read, rechecking the deadline on resume. */
export function onDeadline(duration: number, receivedAt: number, onDue: () => void) {
  const elapsed = elapsedClock(receivedAt);
  let timer: number | undefined;
  let requested = false;
  const check = () => {
    window.clearTimeout(timer);
    const remaining = duration - elapsed();
    if (requested || document.hidden) return;
    if (remaining > 0) {
      timer = window.setTimeout(check, Math.min(Math.ceil(remaining), 2_147_483_647));
      return;
    }
    requested = true;
    onDue();
  };
  check();
  document.addEventListener('visibilitychange', check);
  window.addEventListener('pageshow', check);
  return () => {
    window.clearTimeout(timer);
    document.removeEventListener('visibilitychange', check);
    window.removeEventListener('pageshow', check);
  };
}
