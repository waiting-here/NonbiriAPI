import { screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MODEL_TYPES, MODEL_TYPE_PATHS, type ModelType } from '@shared/modelTypes';
import { renderWithProviders } from '../../../../test/unit/support';
import { sampleRequest } from '../core/sampleRequest';
import { TestCommand } from './TestCommand';

afterEach(() => {
  vi.unstubAllGlobals();
});

const name = '[公益]sample/combined';
function preflight(model: string, types: ModelType[], selected: string | null, minimum?: number) {
  const ok = !selected || types.some((type) => type === selected);
  return Response.json({
    model,
    scope: model.startsWith('[公益]') ? 'charity' : 'personal',
    found: true,
    has_caller_key: true,
    feature_enabled: true,
    charity_suspended: false,
    model_enabled: true,
    user_level: 1,
    allowed_levels: [1],
    level_allowed: true,
    required_milli: 0,
    balance_sufficient: true,
    model_types: types,
    usable_types: types,
    currently_available: ok,
    requested_type_supported: ok,
    availability: ok ? 'available' : 'unbound',
    chat_minimum_chars: minimum,
  });
}

describe('test request command', () => {
  it.each(MODEL_TYPES)('keeps the registered %s path and quotes the model literally', (type) => {
    const result = sampleRequest(type, "provider/reader's model", 'Describe a winter sky.');
    expect(result.curl).toContain(window.location.origin + MODEL_TYPE_PATHS[type] + "'");
    expect(result.curl).toContain('$NONBIRI_KEY');
    expect(result.curl).toContain("reader'\\''s model");
    if (
      ['images_edits', 'images_variations', 'audio_transcriptions', 'audio_translations'].includes(
        type,
      )
    ) {
      expect(result.body).toBeUndefined();
      expect(result.curl).toContain('--form-string');
      expect(result.curl).toContain(
        type.startsWith('images_') ? 'image=@image.png' : 'file=@audio.mp3',
      );
      expect(result.curl).not.toContain('application/json');
    } else {
      expect(result.body?.model).toBe("provider/reader's model");
      expect(result.curl).toContain('--data-binary');
      expect(result.body?.messages !== undefined).toBe(type === 'chat_completions');
    }
  });

  it('switches modes without sending a command and warns before copying a short chat example', async () => {
    const get = vi.fn(async (input: string) => {
      const url = new URL(input, window.location.origin);
      expect(url.pathname).toBe('/api/model-preflight');
      return preflight(
        name,
        ['chat_completions', 'embeddings'],
        url.searchParams.get('model_type'),
        1000,
      );
    });
    vi.stubGlobal('fetch', get);
    const params = new URLSearchParams({ model: name, model_type: 'chat_completions' });
    const view = await renderWithProviders(<TestCommand mode="dry" params={params} />, {
      station: 'user',
    });
    const command = await screen.findByText(/curl --fail-with-body/);
    expect(command).toHaveTextContent('/v1/chat/completions');
    expect(screen.getByText(/An active preview/)).toBeVisible();
    expect(screen.getByText(/Replace content/)).toBeVisible();
    expect(command.textContent?.length).toBeLessThan(520);
    view.rerender(<TestCommand mode="live" params={params} />);
    expect(screen.getByText('Live debugging is active.')).toBeVisible();
    view.rerender(<TestCommand mode="off" params={params} />);
    expect(screen.getByText('Debugging is off.')).toBeVisible();
    expect(get).toHaveBeenCalledTimes(1);
    await view.user.selectOptions(screen.getByRole('combobox'), 'embeddings');
    expect(await screen.findByText(/curl --fail-with-body/)).toHaveTextContent('/v1/embeddings');
    expect(screen.queryByText(/Replace content/)).toBeNull();
  });

  it('requires an explicit correction for an unsupported API and rechecks a changed model', async () => {
    const get = vi.fn(async (input: string) => {
      const params = new URL(input, window.location.origin).searchParams;
      const model = params.get('model')!;
      return preflight(
        model,
        model === name ? ['embeddings'] : ['images_edits'],
        params.get('model_type'),
      );
    });
    vi.stubGlobal('fetch', get);
    const view = await renderWithProviders(
      <TestCommand
        mode="off"
        params={new URLSearchParams({ model: name, model_type: 'chat_completions' })}
      />,
      { station: 'user' },
    );
    expect(await screen.findByText(/does not list/)).toBeVisible();
    expect(screen.queryByText(/curl --fail/)).toBeNull();
    await view.user.selectOptions(screen.getByRole('combobox'), 'embeddings');
    expect(await screen.findByText(/curl --fail/)).toHaveTextContent('/v1/embeddings');
    const input = screen.getByRole('textbox');
    await view.user.clear(input);
    await view.user.type(input, 'other/image');
    expect(screen.queryByText(/curl --fail/)).toBeNull();
    expect(get).toHaveBeenCalledTimes(2);
    await view.user.click(screen.getByRole('button', { name: 'Check model' }));
    expect(await screen.findByText(/does not list/)).toBeVisible();
    await view.user.selectOptions(screen.getByRole('combobox'), 'images_edits');
    expect(await screen.findByText(/curl --fail/)).toHaveTextContent('image=@image.png');
    expect(screen.getByText(/multipart form/)).toBeVisible();
    expect(screen.queryByText(/chat minimum/)).toBeNull();
  });
});
