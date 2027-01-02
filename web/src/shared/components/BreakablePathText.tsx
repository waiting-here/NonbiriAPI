import { Fragment } from 'react';

/** Keep separators in selected text. Bound the extra nodes for long provider identifiers. */
export function BreakablePathText({ value }: { value: string }) {
  const parts = value.split(/([/_])/u, 17);
  if (parts.length === 1 || parts.length === 17) return value;
  return parts.map((part, index) => (
    <Fragment key={index}>
      {part}
      {part === '/' || part === '_' ? <wbr /> : null}
    </Fragment>
  ));
}
