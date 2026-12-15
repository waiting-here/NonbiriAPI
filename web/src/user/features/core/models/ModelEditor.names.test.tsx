import { fireEvent, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../../../test/unit/support';
import { ModelEditor } from './ModelEditor';

afterEach(() => vi.unstubAllGlobals());

it.each(['Prefix', 'Model name'])(
  'preserves and explains the complete %s before sending any data',
  async (label) => {
    const request = vi.fn();
    vi.stubGlobal('fetch', request);
    const view = await renderWithProviders(
      <ModelEditor accountId="1" onCancel={() => undefined} onSaved={() => undefined} />,
      { station: 'user', role: 'user' },
    );
    const input = screen.getByRole('textbox', { name: label });
    const other = screen.getByRole('textbox', {
      name: label === 'Prefix' ? 'Model name' : 'Prefix',
    });
    const form = input.closest('form')!;
    const save = within(form).getByRole('button', { name: 'Save' });
    fireEvent.change(other, { target: { value: 'team' } });
    expect(input).not.toHaveAttribute('maxlength');
    const valid = '🐋'.repeat(64);
    for (const [value, message] of [
      [valid + 'A', 'Use at most 64 characters.'],
      ['model ', 'Remove spaces at the beginning or end.'],
      ['a\tb', 'Remove tabs and other invalid characters.'],
    ] as const) {
      fireEvent.change(input, { target: { value } });
      expect(input).toHaveValue(value);
      expect(input).toHaveAttribute('aria-invalid', 'true');
      expect(other).not.toHaveAttribute('aria-invalid', 'true');
      expect(within(form).getByText(message)).toBeVisible();
      expect(save).toBeDisabled();
      fireEvent.submit(form);
      expect(request).not.toHaveBeenCalled();
    }
    fireEvent.change(input, { target: { value: '[公益]sample' } });
    if (label === 'Prefix') {
      expect(save).toBeDisabled();
      expect(within(form).getByText(/cannot start with/)).toBeVisible();
    } else expect(save).toBeEnabled();
    fireEvent.change(input, { target: { value: valid } });
    expect(save).toBeEnabled();
    expect(input).toHaveValue(valid);
    expect(within(form).queryByText(/cannot start with/)).toBeNull();
    expect(request).not.toHaveBeenCalled();
    view.unmount();
  },
);
