import { formatCredits } from '@shared/utils/formatNumber';
import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ComponentPropsWithRef,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Affix } from './Affix';

// Wrap at thousands separators and keep the fractional part on the last group.
export function NumberGroups({ value }: { value: string }) {
  return (
    <span className="nb-number-groups">
      {formatCredits(value)
        .split(',')
        .map((part, index, parts) => (
          <span key={index}>
            {part}
            {index < parts.length - 1 ? ',' : ''}
          </span>
        ))}
    </span>
  );
}

type Props = ComponentPropsWithRef<'input'> & {
  value: string;
  unit?: ReactNode;
  grouped?: boolean;
};

// Keep a clipped value readable without changing the native field or its submitted text.
export function NumberEntry({ value, unit, ref, grouped = false, ...props }: Props) {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const withUnit = unit != null;
  useImperativeHandle(ref, () => input.current!);
  const [compact, setCompact] = useState(() => typeof ResizeObserver === 'undefined');
  // A store price is displayed with separators after blur. Other editors
  // keep their original draft, including incomplete or invalid punctuation.
  const digits =
    grouped && value.length <= 52 && /^\d{1,3}(?:,\d{3})+(?:\.\d{1,3})?$/.test(value)
      ? value.replaceAll(',', '')
      : value;
  // Some number pickers reserve space for their stepper without reporting text overflow.
  useEffect(() => {
    const node = input.current;
    if (!node || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      const font = parseFloat(getComputedStyle(node).fontSize);
      setCompact(
        node.scrollWidth > node.clientWidth + 1 ||
          (node.type === 'number' && node.clientWidth < (value.length * 0.65 + 2) * font),
      );
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [value, withUnit]);
  return (
    <span className="nb-number-entry">
      {!withUnit ? (
        <input {...props} ref={input} value={value} />
      ) : (
        <Affix {...props} ref={input} value={value} unit={unit} />
      )}
      {/* The longest canonical credit value has 36 digits, a point and three decimals. */}
      {compact && digits.length <= 40 && /^-?\d+(?:\.\d+)?$/.test(digits) && (
        <span className="nb-number-entry__reading" aria-hidden="true">
          {t('common.inputValue')} <NumberGroups value={digits} />
        </span>
      )}
    </span>
  );
}
