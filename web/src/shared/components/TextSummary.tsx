import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Fold } from './ui/Fold';
import './text-summary.css';

// The number of visible characters depends on the column, font and language.
// Leave the full text readable when layout observation is unavailable.
export function TextSummary({
  text,
  className = '',
  children,
  moreLabel,
}: {
  text: string;
  className?: string;
  children?: ReactNode;
  moreLabel?: string;
}) {
  const { t } = useTranslation();
  const summary = useRef<HTMLSpanElement>(null);
  const [clipped, setClipped] = useState(false);
  const canMeasure = typeof ResizeObserver !== 'undefined';
  useEffect(() => {
    const node = summary.current;
    if (!node || !canMeasure) return;
    const measure = () => setClipped(node.scrollHeight > node.clientHeight);
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    document.fonts?.addEventListener('loadingdone', measure);
    return () => {
      observer.disconnect();
      document.fonts?.removeEventListener('loadingdone', measure);
    };
  }, [canMeasure, text]);
  return (
    <>
      <span ref={summary} className={`nb-text-summary ${className}`} data-clamp={canMeasure}>
        {text}
      </span>
      {clipped && (
        <div className="nb-text-summary-action">
          {children ?? (
            <Fold
              plain
              lazy
              className="nb-text-summary-more"
              title={moreLabel ?? t('common.operations.management.details')}
            >
              <p className="nb-text-summary-full nb-small">{text}</p>
            </Fold>
          )}
        </div>
      )}
    </>
  );
}
