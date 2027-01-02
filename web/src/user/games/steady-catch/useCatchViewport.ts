import { useLayoutEffect, type RefObject } from 'react';

// Do not chase scrolling during a round. Position the board once at countdown
// and again when a rotation or a change in control height requires it.
export function useCatchViewport(field: RefObject<HTMLElement | null>, playing: boolean) {
  useLayoutEffect(() => {
    const host = field.current;
    if (!playing || !host) return;
    const stage = host.querySelector<HTMLElement>('.stage');
    const hud = host.querySelector<HTMLElement>('.hud');
    const controls = host.querySelector<HTMLElement>('.control-strip');
    if (!stage || !hud || !controls) return;
    const header = document.querySelector<HTMLElement>('.nb-user-header');

    const fit = () => {
      if (!host.isConnected) return;
      const scale =
        host.currentCSSZoom || parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
      const top =
        header && ['fixed', 'sticky'].includes(getComputedStyle(header).position)
          ? Math.max(0, header.getBoundingClientRect().bottom)
          : 0;
      const room = window.innerHeight - top;
      const width = host.getBoundingClientRect().width / scale;
      if (room <= 0 || !width) return;
      const side = width >= 438 && room / scale < 380;
      const layout = side ? 'side' : width < 330 || room / scale < 450 ? 'stack' : 'board';
      if (host.dataset.catchLayout !== layout) host.setAttribute('data-catch-layout', layout);
      const dock = layout === 'stack' && width >= 195 && room < 190 + 100 * scale;
      host.toggleAttribute('data-catch-dock', dock);

      const bar = hud.getBoundingClientRect().height;
      const tools = controls.getBoundingClientRect().height;
      // The renderer uses the canvas rectangle, in viewport pixels. Keep
      // enough height for both the falling cards and the catch line.
      const available = dock
        ? Math.max(160, room - tools - 4)
        : Math.max(190, room - (side ? 0 : bar + tools) - 4);
      host.style.setProperty('--catch-max-height', available / scale + 'px');
      const box = stage.getBoundingClientRect();
      const first = Math.min(hud.getBoundingClientRect().top, box.top);
      const last = Math.max(controls.getBoundingClientRect().bottom, box.bottom);
      if (first >= top && last <= window.innerHeight) return;
      // When the controls cannot all fit, keep the entire field in sight
      // first. In a shorter viewport its lower edge contains the catch line.
      const offset = side || dock ? 0 : Math.min(bar, Math.max(0, room - box.height - tools - 2));
      const delta = box.top - top - offset + Math.max(0, box.height - room) - 1;
      if (Math.abs(delta) > 1) window.scrollBy({ top: delta, behavior: 'instant' });
    };
    fit();
    let frame = 0;
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fit);
    };
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(schedule) : null;
    observer?.observe(hud);
    observer?.observe(controls);
    if (header) observer?.observe(header);
    window.addEventListener('resize', schedule);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', schedule);
      cancelAnimationFrame(frame);
      host.style.removeProperty('--catch-max-height');
      host.removeAttribute('data-catch-layout');
      host.removeAttribute('data-catch-dock');
    };
  }, [field, playing]);
}
