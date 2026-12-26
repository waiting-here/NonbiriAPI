import type { ComponentPropsWithRef, ReactNode } from 'react';
import { Icon } from '../Icon';

type Choice = { value: string; label: string; disabled?: boolean; title?: string; key?: string };
type Group = { label: string; options: readonly Choice[] };
type Props = Omit<
  ComponentPropsWithRef<'select'>,
  'value' | 'defaultValue' | 'children' | 'multiple' | 'size'
> & {
  value: string;
  options: readonly (Choice | Group)[];
  renderLabel?: (label: string) => ReactNode;
};

function option(item: Choice) {
  return (
    <option
      key={item.key ?? item.value}
      value={item.value}
      disabled={item.disabled}
      title={item.title}
    >
      {item.label}
    </option>
  );
}

/** The native control owns focus, selection and submission. Only its visible label wraps. */
export function WrappingSelect({ value, options, renderLabel, ...props }: Props) {
  const selected = options
    .flatMap((item) => ('options' in item ? item.options : [item]))
    .find((item) => item.value === value);
  return (
    <span className="nb-wrapping-select">
      <select {...props} value={value}>
        {options.map((item) =>
          'options' in item ? (
            <optgroup key={item.label} label={item.label}>
              {item.options.map(option)}
            </optgroup>
          ) : (
            option(item)
          ),
        )}
      </select>
      {selected && (
        <span className="nb-wrapping-select__label" aria-hidden="true">
          {renderLabel ? renderLabel(selected.label) : selected.label}
          <Icon name="chevron-down" />
        </span>
      )}
    </span>
  );
}
