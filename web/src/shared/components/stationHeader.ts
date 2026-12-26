// Use layout pixels for CSS offsets, even when the page itself is zoomed.
export function observeStationHeader(header: HTMLElement | null) {
  if (!header) return;
  const root = header.ownerDocument.documentElement.style;
  const measure = () => root.setProperty('--nb-header-height', `${header.offsetHeight}px`);
  measure();
  const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
  observer?.observe(header, { box: 'border-box' });
  return () => {
    observer?.disconnect();
    root.removeProperty('--nb-header-height');
  };
}
