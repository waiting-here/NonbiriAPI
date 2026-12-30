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
    const rectHeight = header.getBoundingClientRect().height;
    const layoutHeight = header.offsetHeight;
    // Older WebKit returns unscaled rectangles even under root CSS zoom.
    const zoom =
      view && !header.currentCSSZoom && Math.abs(rectHeight - layoutHeight) < 1
        ? parseFloat(view.getComputedStyle(header.ownerDocument.documentElement).zoom) || 1
        : 1;
    const inline = rectHeight * zoom > height / 3;
    header.toggleAttribute('data-inline', inline);
    root.setProperty('--nb-header-height', inline ? '0px' : `${layoutHeight}px`);
  };
  measure();
  // A resize can reach the link before the observer or window resize event.
  // Refresh the scroll margin before the browser follows the fragment.
  const skip = header.parentElement?.querySelector(':scope > a.skip-link[href="#main"]');
  skip?.addEventListener('click', measure);
  // A scrollbar appearing during delivery can resize the header again in WebKit.
  // Measure the latest layout once on the next frame.
  let frame: number | undefined;
  const schedule = () => {
    if (!view?.requestAnimationFrame) return measure();
    if (frame !== undefined) return;
    frame = view.requestAnimationFrame(() => {
      frame = undefined;
      measure();
    });
  };
  const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(schedule);
  observer?.observe(header, { box: 'border-box' });
  view?.addEventListener('resize', measure);
  viewport?.addEventListener('resize', measure);
  return () => {
    skip?.removeEventListener('click', measure);
    view?.removeEventListener('resize', measure);
    viewport?.removeEventListener('resize', measure);
    observer?.disconnect();
    if (frame !== undefined) view?.cancelAnimationFrame(frame);
    header.removeAttribute('data-inline');
    root.removeProperty('--nb-header-height');
  };
}
