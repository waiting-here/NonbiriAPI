import { Fragment } from 'react';
import './BatchCounts.css';

// Preserve the localized text and separators when copying a receipt. Give
// each short count its own line break opportunity before wrapping inside it.
export function BatchCounts({ text }: { text: string }) {
  const parts = text.split(' · ');
  return parts.map((part, index) => (
    <Fragment key={index}>
      {index > 0 ? ' ' : null}
      <span className="batch-count">
        {part}
        {index + 1 < parts.length ? ' ·' : null}
      </span>
    </Fragment>
  ));
}
