// Native focus follows a hidden input. Reveal the visible label or switch
// indicator on keyboard focus and resize without following manual scrolling.
export function followFocusRing(indicator: HTMLSpanElement | null) {
  const row = indicator?.closest('label');
  if (!indicator || !row) return;
  const viewport = window.visualViewport;
  const reveal = () => {
    if (!row.contains(document.activeElement) || row.matches(':active')) return;
    const mark = indicator.getBoundingClientRect();
    if (!mark.height) return;
    const top = viewport?.offsetTop ?? 0;
    const height = viewport?.height || window.innerHeight;
    // A sticky header or a save bar can still cover a mark inside the viewport.
    const x = mark.left + mark.width / 2;
    if (
      mark.top >= top + 3 &&
      mark.bottom <= top + height - 3 &&
      row.contains(document.elementFromPoint(x, mark.top + 2)) &&
      row.contains(document.elementFromPoint(x, mark.bottom - 2))
    )
      return;
    const target = row.getBoundingClientRect().height <= height ? row : indicator;
    target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
  };
  let frame = requestAnimationFrame(reveal);
  const schedule = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(reveal);
  };
  window.addEventListener('resize', schedule);
  viewport?.addEventListener('resize', schedule);
  return () => {
    cancelAnimationFrame(frame);
    window.removeEventListener('resize', schedule);
    viewport?.removeEventListener('resize', schedule);
  };
}
