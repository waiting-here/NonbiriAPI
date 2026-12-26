// Use layout pixels for CSS offsets, even when the page itself is zoomed.
export function observeStationHeader(header: HTMLElement | null) {
  if (!header) return;
  const root = header.ownerDocument.documentElement.style;
  const view = header.ownerDocument.defaultView;
  const viewport = view?.visualViewport;
  const measure = () => {
    // Keep at least two thirds for the page, even when account actions wrap.
    // Compare visual pixels, but reserve space in unzoomed CSS pixels.
    const height = Math.min(view?.innerHeight || Infinity, viewport?.height || Infinity);
    const inline = header.getBoundingClientRect().height > height / 3;
    header.toggleAttribute('data-inline', inline);
    root.setProperty('--nb-header-height', inline ? '0px' : `${header.offsetHeight}px`);
  };
  measure();
  const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
  observer?.observe(header, { box: 'border-box' });
  view?.addEventListener('resize', measure);
  viewport?.addEventListener('resize', measure);
  return () => {
    view?.removeEventListener('resize', measure);
    viewport?.removeEventListener('resize', measure);
    observer?.disconnect();
    header.removeAttribute('data-inline');
    root.removeProperty('--nb-header-height');
  };
}
