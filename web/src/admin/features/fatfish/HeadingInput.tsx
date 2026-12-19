import type { ReactNode } from 'react';
import { NumberField } from './NumberField';
import { useFatFishText } from './copy';

const directions = [
  [5, '↖', 'north_west'],
  [6, '↑', 'north'],
  [7, '↗', 'north_east'],
  [4, '←', 'west'],
  [0, '→', 'east'],
  [3, '↙', 'south_west'],
  [2, '↓', 'south'],
  [1, '↘', 'south_east'],
] as const;
export function HeadingInput({
  label,
  value,
  onChange,
  extra,
}: {
  label: string;
  extra?: ReactNode;
  value: number;
  onChange(value: number): void;
}) {
  const text = useFatFishText();
  return (
    <fieldset className="fatfish-heading">
      <legend>{label}</legend>
      <div className="ff-compass">
        <div className="fatfish-heading-buttons" role="group" aria-label={label}>
          {directions.map(([heading, arrow, key]) => (
            <button
              type="button"
              key={key}
              aria-label={text(key)}
              aria-pressed={value === heading * 512}
              onClick={() => onChange(heading * 512)}
            >
              {arrow}
            </button>
          ))}
          <span
            className="ff-heading-now"
            aria-hidden="true"
            style={{ transform: 'rotate(' + (value * 360) / 4096 + 'deg)' }}
          >
            ➜
          </span>
        </div>
        <div className="ff-heading-meta">
          {extra}
          <NumberField
            label={text('heading_degrees')}
            value={Math.round((value * 3600) / 4096) / 10}
            min={0}
            max={359.9}
            step={0.1}
            onChange={(degrees) => {
              if (degrees >= 0 && degrees < 360)
                onChange(Math.round((degrees * 4096) / 360) % 4096);
            }}
          />
        </div>
      </div>
    </fieldset>
  );
}
