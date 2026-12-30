import { useEffect, useLayoutEffect, useRef, useState, type ComponentPropsWithRef } from 'react';
import { useTranslation } from 'react-i18next';
import { calendarInputLabel } from '@shared/time';

type Props = Omit<ComponentPropsWithRef<'input'>, 'type' | 'value' | 'defaultValue'> & {
  type: 'date' | 'datetime-local';
  value: string;
  /** Some native edits change badInput without changing the empty string. */
  partialEdit?: { incomplete: boolean; onChange: (incomplete: boolean) => void };
};

function DatePrompt({ dateOnly, incomplete }: { dateOnly: boolean; incomplete: boolean }) {
  const { t } = useTranslation();
  return (
    <span
      className="nb-date-readout nb-date-prompt"
      aria-hidden="true"
      data-incomplete={incomplete || undefined}
    >
      {dateOnly ? t('common.time.pickDate') : t('common.time.pickDateTime')}
    </span>
  );
}

/** Keep the platform picker and keyboard editing. Repeat the wall time only in cramped fields. */
export function DateTimeControl({ type, value, partialEdit, ...props }: Props) {
  const frame = useRef<HTMLSpanElement>(null);
  const [nativeIncomplete, setNativeIncomplete] = useState(false);
  const incomplete = partialEdit?.incomplete ?? nativeIncomplete;

  function checkPartial(input: HTMLInputElement) {
    const next = input.validity.badInput;
    if (!partialEdit) setNativeIncomplete(next);
    else if (!value && !input.value && next !== incomplete) partialEdit.onChange(next);
  }

  // A reset can keep value="" on both sides. Clear the actual native segments as well.
  useLayoutEffect(() => {
    if (partialEdit?.incomplete !== false || value) return;
    const input = frame.current?.querySelector('input');
    if (input?.validity.badInput) input.value = '';
  }, [partialEdit?.incomplete, value]);

  const [compact, setCompact] = useState<'inline' | 'stacked' | undefined>(() =>
    typeof ResizeObserver === 'undefined' ? 'stacked' : undefined,
  );
  const label = calendarInputLabel(type, value);
  const width = type === 'date' ? 11 : props.step === 1 || props.step === '1' ? 18.5 : 16.5;

  // Inline-size containment can collapse native controls when a fieldset gains a validation error.
  // Observe the input, not the preview, so a change of font size also rechecks the available space.
  useEffect(() => {
    const input = frame.current?.querySelector('input');
    if (!input) return;
    const measure = () => {
      const available = input.offsetWidth;
      // Match the 3% inset, 1.5rem picker and 6.7em date at the readout's 14px floor.
      const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
      const stacked = available * 0.97 < 1.5 * rem + 6.7 * 14;
      const font = Number.parseFloat(getComputedStyle(input).fontSize);
      if (!stacked && input.clientWidth >= width * font) {
        setCompact(undefined);
        return;
      }
      frame.current?.style.setProperty('--nb-date-width', available + 'px');
      setCompact(stacked ? 'stacked' : 'inline');
    };
    if (typeof ResizeObserver === 'undefined') {
      measure();
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(input);
    return () => observer.disconnect();
  }, [width]);
  return (
    <span ref={frame} className="nb-date-control" data-compact={compact}>
      <input
        {...props}
        type={type}
        value={value}
        onInput={(event) => {
          checkPartial(event.currentTarget);
          props.onInput?.(event);
        }}
        onKeyUp={(event) => {
          checkPartial(event.currentTarget);
          props.onKeyUp?.(event);
        }}
        onBlur={(event) => {
          checkPartial(event.currentTarget);
          props.onBlur?.(event);
        }}
      />
      {compact && !value && <DatePrompt dateOnly={type === 'date'} incomplete={incomplete} />}
      {label && (
        <time className="nb-date-readout" dateTime={value} aria-hidden="true">
          {compact === 'stacked' ? (
            <>
              {label.slice(0, 5)}
              <span>{label.slice(5, 10)}</span>
              {type === 'datetime-local' && <span>{label.slice(10)}</span>}
            </>
          ) : (
            label
          )}
        </time>
      )}
    </span>
  );
}
