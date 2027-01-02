import { useLayoutEffect, useRef } from 'react';

// The phase bar stays in place between turns. The plan editor remounts for each new decision.
export function useBattleBars(contentKey?: string) {
  const board = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const root = board.current;
    const phase = root?.querySelector<HTMLElement>(':scope > .likes-phase');
    if (!contentKey || !root || !phase) return;
    const timer = phase.querySelector<HTMLElement>('.likes-clock');
    const confirm = root.querySelector<HTMLElement>('.likes-plan-confirm');
    const header = root.ownerDocument.querySelector<HTMLElement>('.nb-user-header');
    const viewport = window.visualViewport;
    const measure = () => {
      if (!root.offsetWidth) return;
      const height = Math.min(window.innerHeight, viewport?.height || Infinity);
      const used =
        header && getComputedStyle(header).position === 'sticky'
          ? header.getBoundingClientRect().height
          : 0;
      const available = height - used;
      // Compare visual heights after zoom. The offsets consumed by CSS stay in layout pixels.
      const scale = root.getBoundingClientRect().width / root.offsetWidth;
      const unit = parseFloat(getComputedStyle(root.ownerDocument.documentElement).fontSize);
      const compact = available < 28 * unit * scale || root.clientWidth < 22 * unit;
      phase.toggleAttribute('data-short', !!timer && compact);
      const bar = compact && timer ? timer : phase;
      const barHeight = bar.getBoundingClientRect().height;
      const pinned = barHeight > 0 && barHeight <= available * 0.4;
      // Always leave at least half of the screen for choices when pinning both bars.
      const both = barHeight + (confirm?.getBoundingClientRect().height ?? 0);
      const pinPlan = pinned && both <= available * 0.4 && used + both <= height / 2;
      phase.toggleAttribute('data-pinned', pinned);
      confirm?.toggleAttribute('data-pinned', pinPlan);
      root.style.setProperty('--likes-phase-height', pinned ? bar.offsetHeight + 'px' : '0px');
      root.style.setProperty(
        '--likes-plan-height',
        confirm && pinPlan ? confirm.offsetHeight + 'px' : '0px',
      );
    };
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    for (const element of [header, root, phase, timer, confirm]) {
      if (element) observer?.observe(element, { box: 'border-box' });
    }
    // A skill description may be taller than the unobstructed part of the screen.
    // Browser focus can reveal the middle of the card while the name stays hidden.
    const revealSkill = (event: FocusEvent) => {
      const item = event.target;
      if (
        item instanceof HTMLElement &&
        item.matches('.likes-skill-option button:focus-visible:not(:active)')
      ) {
        item.querySelector('strong')?.scrollIntoView?.({
          block: 'nearest',
          inline: 'nearest',
          behavior: 'instant',
        });
      }
    };
    root.addEventListener('focusin', revealSkill);
    window.addEventListener('resize', measure);
    viewport?.addEventListener('resize', measure);
    measure();
    return () => {
      observer?.disconnect();
      root.removeEventListener('focusin', revealSkill);
      window.removeEventListener('resize', measure);
      viewport?.removeEventListener('resize', measure);
      phase.removeAttribute('data-short');
      phase.removeAttribute('data-pinned');
      confirm?.removeAttribute('data-pinned');
      root.style.removeProperty('--likes-phase-height');
      root.style.removeProperty('--likes-plan-height');
    };
  }, [contentKey]);
  return board;
}
