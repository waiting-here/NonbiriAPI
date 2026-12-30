import { render } from '@testing-library/react';
import { createRef } from 'react';
import { describe, expect, it } from 'vitest';
import { DateTimeControl } from './DateTimeControl';

describe('DateTimeControl', () => {
  it('keeps the native input as the only labelled, focusable and submitted value', () => {
    const ref = createRef<HTMLInputElement>();
    const view = render(
      <form>
        <label>
          Start
          <DateTimeControl
            ref={ref}
            type="date"
            name="start"
            min="2028-02-01"
            value="2028-02-29"
            readOnly
          />
        </label>
      </form>,
    );
    const input = ref.current!;
    expect(input).toHaveAccessibleName('Start');
    expect(input).toHaveAttribute('min', '2028-02-01');
    input.focus();
    expect(input).toHaveFocus();
    expect(new FormData(input.form!).getAll('start')).toEqual(['2028-02-29']);
    const preview = view.container.querySelector('time');
    expect(preview).toHaveTextContent('2028-02-29');
    expect(preview).toHaveAttribute('aria-hidden', 'true');
    expect(preview).toHaveAttribute('datetime', '2028-02-29');
    expect(view.container.querySelectorAll('input')).toHaveLength(1);
  });

  it('mirrors wall time without moving a clock in a daylight-saving gap or changing precision', () => {
    const edit = (value: string) => (
      <DateTimeControl type="datetime-local" step={1} value={value} disabled />
    );
    const view = render(edit('2026-03-08T02:15'));
    const preview = view.container.querySelector('time');
    expect(preview).toHaveTextContent('2026-03-08 02:15');
    expect(preview).toHaveAttribute('datetime', '2026-03-08T02:15');
    view.rerender(edit('2026-11-01T01:30:07'));
    expect(preview).toHaveTextContent('2026-11-01 01:30:07');
    expect(preview).toHaveAttribute('datetime', '2026-11-01T01:30:07');
    expect(view.container.querySelector('input')).toBeDisabled();
    view.rerender(edit(''));
    expect(view.container.querySelector('time')).toBeNull();
  });

  it.each([
    ['date', '2026-02-29'],
    ['date', '2026-04-31'],
    ['datetime-local', '2026-09-23'],
    ['datetime-local', '2026-09-23T12:'],
    ['datetime-local', '2026-09-23T24:00'],
  ] as const)('does not present %s %s as a completed value', (type, value) => {
    const view = render(<DateTimeControl type={type} value={value} readOnly />);
    expect(view.container.querySelector('time')).toBeNull();
  });
});
