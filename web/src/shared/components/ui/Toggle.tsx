import { useId, type ReactNode } from 'react';
import { Switch } from 'react-aria-components';

// The browser focuses a visually hidden input. In a wrapped switch the
// indicator can be several lines away. Leave pointer focus and manual
// scrolling alone, and only follow the keyboard focus ring on resize.
function followFocusRing(indicator: HTMLSpanElement | null) {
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

export function Toggle({
  label,
  description,
  checked,
  disabled,
  onChange,
}: {
  label: ReactNode;
  description?: ReactNode;
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}) {
  const id = useId();
  return (
    <Switch
      className="nb-toggle"
      isSelected={checked}
      isDisabled={disabled}
      onChange={onChange}
      aria-labelledby={id}
      aria-describedby={description ? id + '-description' : undefined}
    >
      {({ isFocusVisible }) => (
        <>
          <span className="nb-toggle__text">
            <strong id={id}>{label}</strong>
            {description ? <span id={id + '-description'}>{description}</span> : null}
          </span>
          <span
            className="nb-toggle__indicator"
            aria-hidden="true"
            ref={isFocusVisible ? followFocusRing : undefined}
          />
        </>
      )}
    </Switch>
  );
}
