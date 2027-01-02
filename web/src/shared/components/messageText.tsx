import { Fragment } from 'react';
import { messageBreaks } from './messageBreaks';

export function withWordBreaks(text: string, terms: readonly string[] = []) {
  const breaks = messageBreaks(text, terms);
  if (!breaks) return text;
  return [...breaks, text.length].map((end, i) => (
    <Fragment key={end}>
      {i > 0 ? <wbr /> : null}
      {text.slice(breaks[i - 1] ?? 0, end)}
    </Fragment>
  ));
}
