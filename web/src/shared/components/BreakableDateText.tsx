import { Fragment } from 'react';

/** Offer breaks after date separators without changing the formatted or copied text. */
export function BreakableDateText({ value }: { readonly value: string }) {
  return value.split(/([/-])(?=\d)/u).map((part, index) => (
    <Fragment key={index}>
      {part}
      {part === '/' || part === '-' ? <wbr /> : null}
    </Fragment>
  ));
}
