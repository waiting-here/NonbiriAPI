// Start immediately above the draw bar. If the screen is too short for
// a clear gap, protect the middle of each control first.
function receiptBottom(
  controls: DOMRect[],
  details: DOMRect[],
  top: number,
  bottom: number,
  height: number,
  balance?: DOMRect,
) {
  // The entire illustration can be a button. On a short screen prefer its
  // edge to covering the price of the adjacent purchase.
  const passes: [radius: number, protectDetails: boolean][] = [
    [Infinity, false],
    [16, false],
    [4, false],
  ];
  if (balance) passes.unshift([20, true]);
  if (details.length) passes.unshift([Infinity, true], [40, true]);
  for (const [radius, protectDetails] of passes) {
    const protectedAreas = controls.map((box) => {
      const center = (box.top + box.bottom) / 2;
      const space = Math.min(box.height / 2 + 4, radius);
      return { start: center - space, end: center + space };
    });
    // A confirmed exchange should never cover the balance being verified.
    if (balance) protectedAreas.push({ start: balance.top - 4, end: balance.bottom + 4 });
    if (protectDetails) {
      for (const box of details) {
        protectedAreas.push({ start: box.top - 2, end: box.bottom + 2 });
      }
    }
    let edge = bottom;
    for (const area of protectedAreas.sort((a, b) => b.end - a.end)) {
      if (area.end > edge - height && area.start < edge) edge = area.start;
    }
    if (edge - height >= top) return edge;
  }
  return bottom;
}

export function placeReceipt(toast: HTMLDivElement | null, balance?: HTMLElement | null) {
  if (!toast) return;
  const doc = toast.ownerDocument;
  const root = doc.documentElement.style;
  const app = doc.querySelector('.gacha-app');
  if (!app) return;
  let frame = 0;
  let lift = 0;
  const measure = () => {
    const rect = toast.getBoundingClientRect();
    if (!rect.height) return;
    const height = `${toast.offsetHeight}px`;
    const header = doc.querySelector('.site-header:not([data-inline])');
    const top = Math.max(0, header?.getBoundingClientRect().bottom ?? 0) + 6;
    // Translations are relative to the receipt itself, including CSS zoom.
    const bottom = rect.bottom + lift * rect.height;
    const visible = (selector: string) => {
      const boxes: DOMRect[] = [];
      for (const element of app.querySelectorAll(selector)) {
        const box = element.getBoundingClientRect();
        if (
          box.width &&
          box.height &&
          box.left < rect.right &&
          box.right > rect.left &&
          box.bottom > top &&
          box.top < bottom
        )
          boxes.push(box);
      }
      return boxes;
    };
    const controls = visible(
      'button:enabled, input:enabled, select:enabled, a[href], summary, [role="tab"]',
    );
    const details = visible(
      '.gacha-offer h3, .gacha-offer__number, .gacha-shop-card__price, .gacha-ticket-option__price, .gacha-ticket-option__availability, .gacha-theme__reward > span',
    );
    if (balance) details.push(...visible('.gacha-wallet button'));
    const target = receiptBottom(
      controls,
      details,
      top,
      bottom,
      rect.height,
      balance?.isConnected ? balance.getBoundingClientRect() : undefined,
    );
    lift = (bottom - target) / rect.height;
    const y = `${-100 * lift}%`;
    // A keyboard or scrollIntoView target needs room below it as well.
    if (root.getPropertyValue('--gacha-toast-h') !== height)
      root.setProperty('--gacha-toast-h', height);
    if (toast.style.getPropertyValue('--gacha-toast-y') !== y)
      toast.style.setProperty('--gacha-toast-y', y);
  };
  const schedule = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(measure);
  };
  measure();
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
  observer?.observe(app);
  // A background resize can flush a pending purchase and mount the toast
  // during delivery. The body portal is shallower than the stage, so WebKit
  // would skip its first notification. We already placed it above.
  const watchToast = observer && requestAnimationFrame(() => observer.observe(toast));
  window.addEventListener('scroll', schedule, { passive: true });
  window.addEventListener('resize', schedule);
  return () => {
    if (watchToast !== null) cancelAnimationFrame(watchToast);
    observer?.disconnect();
    root.removeProperty('--gacha-toast-h');
    toast.style.removeProperty('--gacha-toast-y');
    window.removeEventListener('scroll', schedule);
    window.removeEventListener('resize', schedule);
    cancelAnimationFrame(frame);
  };
}
