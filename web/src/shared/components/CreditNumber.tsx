import { Fragment } from 'react';

/** Display-only parts of an already formatted credit amount. */
export function CreditNumber({
  value,
  wrapThousands = false,
}: {
  readonly value: string;
  readonly wrapThousands?: boolean;
}) {
  const point = value.indexOf('.');
  const whole = point < 0 ? value : value.slice(0, point);
  return (
    <span className="credit-number">
      {wrapThousands && whole.includes(',')
        ? whole.split(',').map((part, index, parts) => (
            <Fragment key={index}>
              {index < parts.length - 1 ? part + ',' : part}
              {index < parts.length - 1 ? <wbr /> : null}
            </Fragment>
          ))
        : whole}
      {point < 0 ? null : <span className="credit-number__fraction">{value.slice(point)}</span>}
    </span>
  );
}
