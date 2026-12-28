import { useEffect, useRef, useState, type ComponentPropsWithRef } from 'react';
import { calendarInputLabel } from '@shared/time';

type Props = Omit<ComponentPropsWithRef<'input'>, 'type' | 'value' | 'defaultValue'> & {
  type: 'date' | 'datetime-local';
  value: string;
};

/** Keep the platform picker and keyboard editing. Repeat the wall time only in cramped fields. */
export function DateTimeControl({ type, value, ...props }: Props) {
  const frame = useRef<HTMLSpanElement>(null);
  const [compact, setCompact] = useState(() => typeof ResizeObserver === 'undefined');
  const label = calendarInputLabel(type, value);
  const width = type === 'date' ? 11 : props.step === 1 || props.step === '1' ? 18.5 : 16.5;

  // Inline-size containment can collapse native controls when a fieldset gains a validation error.
  // Observe the input, not the preview, so a change of font size also rechecks the available space.
  useEffect(() => {
    const input = frame.current?.querySelector('input');
    if (!input || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      const font = Number.parseFloat(getComputedStyle(input).fontSize);
      const narrow = input.clientWidth < width * font;
      // Size the readout without changing the input's intrinsic width or its font.
      if (narrow) frame.current?.style.setProperty('--nb-date-width', input.offsetWidth + 'px');
      setCompact(narrow);
    });
    observer.observe(input);
    return () => observer.disconnect();
  }, [width]);
  return (
    <span ref={frame} className="nb-date-control" data-compact={compact || undefined}>
      <input {...props} type={type} value={value} />
      {label && (
        <time dateTime={value} aria-hidden="true">
          {label}
        </time>
      )}
    </span>
  );
}
