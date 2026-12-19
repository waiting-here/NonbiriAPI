import { act, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders, assertNoSensitiveQueryCache } from '../../../../test/unit/support';
import {
  beginManagementSessionRequest,
  clearStationSession,
  noteManagementSessionSuccess,
} from '@shared/charityManagement';
import { modelFixture, taskFixture } from '@shared/picturebook/fixtures';
import { ModelForm } from './ModelForm';
import { ImageResults } from './ImageResults';
import { ImagePolicyNotice } from './ImagePolicyNotice';

const wallet = { general: '0', sketch_paper: '100', sketch_brush: '100' };
const session = { user: { id: '1', username: 'fixture-user', effective_level: 1 } };
function reply(body: unknown) {
  return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
}
function quoted(body: string) {
  const request = JSON.parse(body) as { n?: number; expected_model_revision: string };
  const n = request.n ?? 1;
  return reply({
    model_revision: request.expected_model_revision,
    pricing_revision: '2',
    effective_selection: { values: {}, selection: {} },
    unit: { paper: '2', brush: '1' },
    total: { paper: String(2 * n), brush: String(n) },
    basis: 'default',
    price_key: '',
  });
}

describe('checking a picture price before queueing it', () => {
  const reserve = () => screen.getByRole('button', { name: 'Reserve currency and join queue' });
  const first = { ...modelFixture(), display_name: 'Ink' };
  const second = { ...modelFixture(), id: 'imdl_BBBBBBBBBBBBBBBBBBBBBA', display_name: 'Paint' };

  async function pendingQuote() {
    let finish!: (value: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const quotes: string[] = [],
      orders: string[] = [];
    const accepted = vi.fn();
    const render = (overrides: Partial<React.ComponentProps<typeof ModelForm>> = {}) => (
      <ModelForm
        account="1"
        models={[first, second]}
        available
        wallet={wallet}
        onAccepted={accepted}
        {...overrides}
      />
    );
    vi.stubGlobal(
      'fetch',
      vi.fn(async (path: unknown, init?: RequestInit) => {
        const body = String(init?.body);
        if (String(path).endsWith('/quote')) {
          quotes.push(body);
          return quotes.length === 1 ? pending : quoted(body);
        }
        orders.push(body);
        return reply({ task: taskFixture() });
      }),
    );
    const view = await renderWithProviders(render(), { station: 'user', role: 'user' });
    view.queryClient.setQueryData(['user', 'session'], session);
    await view.user.type(screen.getByLabelText(/Prompt \*/), 'synthetic-order-original');
    await view.user.clear(screen.getByLabelText('Image count'));
    await view.user.type(screen.getByLabelText('Image count'), '4');
    await view.user.click(reserve());
    await waitFor(() => expect(quotes).toHaveLength(1));
    const release = async (failure = false) => {
      await act(async () => {
        finish(failure ? new Response(null, { status: 503 }) : quoted(quotes[0]));
        await pending;
      });
    };
    return { view, quotes, orders, accepted, release, render };
  }

  it.each([
    'edit',
    'restore',
    'model',
    'close',
    'removed',
    'price',
    'balance',
    'cancel',
    'leave',
  ] as const)('does not queue an obsolete quote after %s', async (kind) => {
    const { view, orders, accepted, release, render } = await pendingQuote();
    const input = screen.getByLabelText(/Prompt \*/);
    if (kind === 'cancel')
      await view.user.click(screen.getByRole('button', { name: 'Cancel price check' }));
    else if (kind === 'edit' || kind === 'restore') {
      await view.user.clear(input);
      await view.user.type(
        input,
        kind === 'restore' ? 'synthetic-order-original' : 'synthetic-order-revised',
      );
    } else if (kind === 'model') {
      await view.user.selectOptions(screen.getByLabelText('Image model'), second.id);
    } else if (kind === 'removed') view.rerender(render({ models: [second] }));
    else if (kind === 'close') view.rerender(render({ available: false }));
    else if (kind === 'price')
      view.rerender(render({ models: [{ ...first, pricing_revision: '3' }] }));
    else if (kind === 'balance')
      view.rerender(render({ wallet: { ...wallet, sketch_brush: '1' } }));
    else view.unmount();
    await release();
    expect(orders).toHaveLength(0);
    expect(accepted).not.toHaveBeenCalled();
    if (kind !== 'leave') {
      expect(screen.getByLabelText(/Prompt \*/)).toHaveValue(
        kind === 'edit' ? 'synthetic-order-revised' : 'synthetic-order-original',
      );
      expect(screen.getByLabelText('Image count')).toHaveValue(4);
      if (kind === 'removed') {
        expect(screen.getByText(/choose an available model/i)).toBeVisible();
        expect(screen.queryByText(/load the latest/i)).toBeNull();
        expect(reserve()).toBeDisabled();
        await view.user.selectOptions(screen.getByLabelText('Image model'), second.id);
        expect(reserve()).toBeEnabled();
      } else if (kind === 'balance' || kind === 'price' || kind === 'close')
        expect(reserve()).toBeDisabled();
      else expect(reserve()).toBeEnabled();
    }
  });
  it.each([false, true])(
    'allows a new confirmation before the previous price check settles (error %s)',
    async (failure) => {
      const { view, quotes, orders, accepted, release } = await pendingQuote();
      const input = screen.getByLabelText(/Prompt \*/);
      await view.user.clear(input);
      await view.user.type(input, 'synthetic-order-revised');
      await view.user.clear(screen.getByLabelText('Image count'));
      await view.user.type(screen.getByLabelText('Image count'), '1');
      expect(reserve()).toBeEnabled();
      await view.user.click(reserve());
      await waitFor(() => expect(accepted).toHaveBeenCalledOnce());
      await release(failure);
      expect(quotes).toHaveLength(2);
      expect(orders).toHaveLength(1);
      expect(JSON.parse(orders[0])).toMatchObject({ prompt: 'synthetic-order-revised', n: 1 });
      expect(accepted).toHaveBeenCalledOnce();
      expect(screen.queryByRole('alert')).toBeNull();
      assertNoSensitiveQueryCache(view.queryClient, [
        'synthetic-order-original',
        'synthetic-order-revised',
      ]);
    },
  );
});

describe('picture book page state', () => {
  it.each([
    ['utf16_units', 4, 'UTF-16 units'],
    ['unicode_scalars', 3, 'characters'],
    ['utf8_bytes', 8, 'bytes'],
  ] as const)(
    'preserves a pasted prompt and counts it in %s before quoting',
    async (unit, limit, label) => {
      const model = {
        ...modelFixture(),
        parameters: modelFixture().parameters.map((rule) =>
          rule.key === 'prompt' ? { ...rule, length_unit: unit, max_length: limit } : rule,
        ),
      };
      const fetch = vi.fn(async (path: unknown, init?: RequestInit) =>
        String(path).endsWith('/quote')
          ? quoted(String(init?.body))
          : reply({ task: taskFixture() }),
      );
      vi.stubGlobal('fetch', fetch);
      const accepted = vi.fn();
      const view = await renderWithProviders(
        <ModelForm account="1" models={[model]} available wallet={wallet} onAccepted={accepted} />,
        { station: 'user', role: 'user' },
      );
      view.queryClient.setQueryData(['user', 'session'], session);
      const prompt = screen.getByLabelText(/Prompt \*/);
      await view.user.click(prompt);
      await view.user.paste('🐟\n红x');
      expect(prompt).toHaveValue('🐟\n红x');
      expect(prompt).toHaveAttribute('aria-invalid', 'true');
      expect(prompt).toHaveAccessibleDescription(new RegExp(`${limit + 1} / ${limit} ${label}`));
      expect(prompt).toHaveAccessibleDescription(/1 over/);
      const submit = screen.getByRole('button', { name: 'Reserve currency and join queue' });
      await view.user.click(submit);
      expect(fetch).not.toHaveBeenCalled();
      expect(prompt).toHaveFocus();
      await view.user.keyboard('{End}{Backspace}');
      expect(prompt).toHaveValue('🐟\n红');
      expect(prompt).not.toHaveAttribute('aria-invalid', 'true');
      expect(prompt).toHaveAccessibleDescription(/0 remaining/);
      await view.user.click(submit);
      await waitFor(() => expect(accepted).toHaveBeenCalledOnce());
      expect(fetch).toHaveBeenCalledTimes(2);
      for (const [, init] of fetch.mock.calls)
        expect(JSON.parse(String(init?.body)).prompt).toBe('🐟\n红');
    },
  );

  it('retains prompt and count across different model limits and submits only after correction', async () => {
    const first = { ...modelFixture(), display_name: 'First model' };
    const second = {
      ...modelFixture(),
      id: 'imdl_BBBBBBBBBBBBBBBBBBBBBB',
      display_name: 'Second model',
      parameters: modelFixture().parameters.map((rule) =>
        rule.key === 'prompt'
          ? { ...rule, max_length: 5 }
          : rule.key === 'n'
            ? { ...rule, maximum: 2 }
            : rule,
      ),
    };
    const fetch = vi.fn(async (path: unknown, init?: RequestInit) =>
      String(path).endsWith('/quote') ? quoted(String(init?.body)) : reply({ task: taskFixture() }),
    );
    vi.stubGlobal('fetch', fetch);
    const accepted = vi.fn();
    const view = await renderWithProviders(
      <ModelForm
        account="1"
        models={[first, second]}
        available
        wallet={wallet}
        onAccepted={accepted}
      />,
      { station: 'user', role: 'user' },
    );
    view.queryClient.setQueryData(['user', 'session'], session);
    await view.user.type(screen.getByLabelText(/Prompt */), 'long draft');
    await view.user.clear(screen.getByLabelText('Image count'));
    await view.user.type(screen.getByLabelText('Image count'), '4');
    await view.user.selectOptions(screen.getByLabelText('Image model'), second.id);
    expect(screen.getByLabelText(/Prompt */)).toHaveValue('long draft');
    expect(screen.getByLabelText('Image count')).toHaveValue(4);
    await view.user.click(screen.getByRole('button', { name: 'Reserve currency and join queue' }));
    expect(fetch).not.toHaveBeenCalled();
    expect(accepted).not.toHaveBeenCalled();
    await view.user.clear(screen.getByLabelText(/Prompt */));
    await view.user.type(screen.getByLabelText(/Prompt */), 'ok');
    await view.user.clear(screen.getByLabelText('Image count'));
    await view.user.type(screen.getByLabelText('Image count'), '2');
    await view.user.click(screen.getByRole('button', { name: 'Reserve currency and join queue' }));
    await waitFor(() => expect(accepted).toHaveBeenCalledOnce());
    const submit = fetch.mock.calls.find(([path]) => !String(path).endsWith('/quote'));
    expect(JSON.parse(String(submit?.[1]?.body))).toMatchObject({
      model_id: second.id,
      prompt: 'ok',
      n: 2,
    });
    await view.user.selectOptions(screen.getByLabelText('Image model'), first.id);
    expect(screen.getByLabelText(/Prompt */)).toHaveValue('long draft');
    expect(screen.getByLabelText('Image count')).toHaveValue(4);
  });

  it('keeps an invalid size after switching models until a priced pair is selected', async () => {
    const first = {
      ...modelFixture(),
      display_name: 'Flexible sizes',
      parameters: [
        ...modelFixture().parameters,
        {
          key: 'size' as const,
          type: 'string' as const,
          supported: true,
          required: true,
          default: '512x512',
        },
      ],
      size_capability: {
        mode: 'width_height' as const,
        width: { minimum: 256, maximum: 1024, step: 256 },
        height: { minimum: 256, maximum: 1024, step: 256 },
      },
    };
    const second = {
      ...first,
      id: 'imdl_BBBBBBBBBBBBBBBBBBBBBB',
      display_name: 'Exact prices',
      parameters: first.parameters.map((rule) =>
        rule.key === 'prompt'
          ? { ...rule, max_length: 5 }
          : rule.key === 'n'
            ? { ...rule, maximum: 2 }
            : rule,
      ),
      pricing: {
        default: first.price,
        fallback: 'unavailable' as const,
        tiers: [],
        sizes: [{ width: 512, height: 768, paper: '3', brush: '1' }],
      },
    };
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const view = await renderWithProviders(
      <ModelForm
        account="1"
        models={[first, second]}
        available
        wallet={wallet}
        onAccepted={vi.fn()}
      />,
      { station: 'user', role: 'user' },
    );
    view.queryClient.setQueryData(['user', 'session'], session);
    await view.user.type(screen.getByLabelText(/Prompt */), 'retained draft');
    await view.user.clear(screen.getByLabelText('Image count'));
    await view.user.type(screen.getByLabelText('Image count'), '4');
    await view.user.selectOptions(screen.getByLabelText('Image model'), second.id);
    expect(screen.getByLabelText(/Prompt */)).toHaveValue('retained draft');
    expect(screen.getByLabelText('Image count')).toHaveValue(4);
    expect(screen.getByLabelText('Exact size')).toHaveValue('');
    expect(screen.getByText(/Choose an available size again/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Reserve currency and join queue' })).toBeDisabled();
    await view.user.selectOptions(screen.getByLabelText('Exact size'), '512x768');
    expect(screen.getByText('Check the image count first.')).toBeVisible();
    expect(
      screen.getByText((_, el) => el?.tagName === 'DD' && el.textContent === '3 paper + 1 brush'),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Reserve currency and join queue' })).toBeDisabled();
    await view.user.clear(screen.getByLabelText('Image count'));
    await view.user.type(screen.getByLabelText('Image count'), '2');
    expect(
      screen.getByText(
        (_, element) => element?.tagName === 'DD' && element.textContent === '6 paper + 2 brushes',
      ),
    ).toBeVisible();
    await view.user.selectOptions(screen.getByLabelText('Image model'), first.id);
    expect(screen.getByLabelText('Image count')).toHaveValue(4);
    expect(screen.getByLabelText('Width')).toHaveValue(512);
    expect(screen.getByLabelText('Height')).toHaveValue(512);
    await view.user.selectOptions(screen.getByLabelText('Image model'), second.id);
    expect(screen.getByLabelText('Exact size')).toHaveValue('512x768');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('quotes per-image combined prices, escapes model copy, and retries one uncertain submission without caching its prompt', async () => {
    const calls: { body: string; key: string | null }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (path: unknown, init?: RequestInit) => {
        if (String(path).endsWith('/quote')) return quoted(String(init?.body));
        calls.push({
          body: String(init?.body),
          key: new Headers(init?.headers).get('Idempotency-Key'),
        });
        if (calls.length === 1) throw new TypeError('connection lost');
        return reply({ task: taskFixture() });
      }),
    );
    const accepted = vi.fn();
    const view = await renderWithProviders(
      <ModelForm
        account="1"
        models={[modelFixture()]}
        available
        wallet={wallet}
        onAccepted={accepted}
      />,
      { station: 'user', role: 'user' },
    );
    view.queryClient.setQueryData(['user', 'session'], session);
    expect(view.container.querySelector('script')).toBeNull();
    expect(view.container.querySelector('img')).toBeNull();
    await view.user.type(screen.getByLabelText(/Prompt \*/), 'synthetic-private-prompt-marker');
    await view.user.clear(screen.getByLabelText('Image count'));
    await view.user.type(screen.getByLabelText('Image count'), '4');
    expect(
      screen.getByText(
        (_, element) => element?.tagName === 'DD' && element.textContent === '8 paper + 4 brushes',
      ),
    ).toBeVisible();
    await view.user.click(screen.getByRole('button', { name: 'Reserve currency and join queue' }));
    await screen.findByText(/retry this order with the same content and price/i);
    view.rerender(
      <ModelForm account="1" models={[]} available={false} wallet={wallet} onAccepted={accepted} />,
    );
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false);
    expect(screen.getByLabelText(/Prompt \*/)).toBeDisabled();
    expect(screen.getByLabelText('Image model')).toBeDisabled();
    assertNoSensitiveQueryCache(view.queryClient, ['synthetic-private-prompt-marker']);
    act(() => {
      noteManagementSessionSuccess(
        view.queryClient,
        'steward',
        session,
        beginManagementSessionRequest(view.queryClient, 'steward'),
      );
    });
    const localSet = vi.spyOn(Storage.prototype, 'setItem');
    await view.user.click(screen.getByRole('button', { name: 'Retry the same submission' }));
    await waitFor(() => expect(accepted).toHaveBeenCalledOnce());
    expect(calls).toHaveLength(2);
    expect(calls[0]).toEqual(calls[1]);
    expect(JSON.parse(calls[0].body)).toMatchObject({ expected_model_revision: '2', n: 4 });
    expect(localSet).not.toHaveBeenCalled();
    assertNoSensitiveQueryCache(view.queryClient, ['synthetic-private-prompt-marker']);
  });
  it('does not silently replace a quoted model revision or enable submission with insufficient balances', async () => {
    const model = modelFixture();
    const view = await renderWithProviders(
      <ModelForm
        account="1"
        models={[model]}
        available
        wallet={{ ...wallet, sketch_brush: '0' }}
        onAccepted={() => undefined}
      />,
      { station: 'user' },
    );
    expect(screen.getByRole('button', { name: 'Reserve currency and join queue' })).toBeDisabled();
    view.rerender(
      <ModelForm
        account="1"
        models={[
          {
            ...model,
            revision: '3',
            pricing_revision: '3',
            price: { paper: '5', brush: '2' },
            pricing: {
              default: { paper: '5', brush: '2' },
              fallback: 'default',
              tiers: [],
              sizes: [],
            },
          },
        ]}
        available
        wallet={wallet}
        onAccepted={() => undefined}
      />,
    );
    expect(screen.getByText(/model configuration changed/i)).toBeVisible();
    expect(
      screen.getAllByText(
        (_, element) => element?.tagName === 'DD' && element.textContent === '2 paper + 1 brush',
      ).length,
    ).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'Reserve currency and join queue' })).toBeDisabled();
    await view.user.click(screen.getByRole('button', { name: 'Load latest configuration' }));
    expect(
      screen.getAllByText(
        (_, element) => element?.tagName === 'DD' && element.textContent === '5 paper + 2 brushes',
      ).length,
    ).toBeGreaterThan(0);
  });
  it('renders independent size controls and submits their canonical size string', async () => {
    const model = modelFixture();
    model.parameters.push({
      key: 'size',
      supported: true,
      required: true,
      type: 'string',
      length_unit: 'utf8_bytes',
      default: '80x144',
      dimensions: {
        format: 'width_height',
        width: { minimum: 48, maximum: 240, step: 16 },
        height: { minimum: 80, maximum: 272, step: 32 },
      },
    });
    const writes: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (path: unknown, init?: RequestInit) => {
        if (String(path).endsWith('/quote')) return quoted(String(init?.body));
        writes.push(String(init?.body));
        return reply({ task: taskFixture() });
      }),
    );
    const accepted = vi.fn();
    const view = await renderWithProviders(
      <ModelForm account="1" models={[model]} available wallet={wallet} onAccepted={accepted} />,
      { station: 'user' },
    );
    view.queryClient.setQueryData(['user', 'session'], session);
    expect(screen.getByLabelText('Width')).toHaveValue(80);
    expect(screen.getByLabelText('Height')).toHaveAttribute('step', '32');
    await view.user.type(screen.getByLabelText(/Prompt \*/), 'dimension fixture');
    await view.user.clear(screen.getByLabelText('Width'));
    await view.user.type(screen.getByLabelText('Width'), '112');
    await view.user.clear(screen.getByLabelText('Height'));
    await view.user.type(screen.getByLabelText('Height'), '176');
    await view.user.click(screen.getByRole('button', { name: 'Reserve currency and join queue' }));
    await waitFor(() => expect(accepted).toHaveBeenCalledOnce());
    expect(JSON.parse(writes[0])).toMatchObject({ size: '112x176' });
    expect(JSON.parse(writes[0])).not.toHaveProperty('width');
  });
  it('rejects a late accepted response after the session is replaced', async () => {
    let finish!: (reply: Response) => void;
    vi.stubGlobal(
      'fetch',
      vi.fn((path: unknown, init?: RequestInit) =>
        String(path).endsWith('/quote')
          ? Promise.resolve(quoted(String(init?.body)))
          : new Promise<Response>((resolve) => {
              finish = resolve;
            }),
      ),
    );
    const accepted = vi.fn();
    const view = await renderWithProviders(
      <ModelForm
        account="1"
        models={[modelFixture()]}
        available
        wallet={wallet}
        onAccepted={accepted}
      />,
      { station: 'user' },
    );
    view.queryClient.setQueryData(['user', 'session'], session);
    await view.user.type(screen.getByLabelText(/Prompt \*/), 'synthetic-delayed-prompt');
    await view.user.click(screen.getByRole('button', { name: 'Reserve currency and join queue' }));
    await waitFor(() => expect(finish).toBeDefined());
    act(() => {
      clearStationSession(view.queryClient, 'steward');
      noteManagementSessionSuccess(
        view.queryClient,
        'steward',
        {
          user: { id: '2', username: 'another-fixture', effective_level: 1 },
        },
        beginManagementSessionRequest(view.queryClient, 'steward'),
      );
    });
    await act(async () => finish(reply({ task: taskFixture() })));
    expect(accepted).not.toHaveBeenCalled();
  });
  it('keeps collected images only in page memory, preserves their downloads after server expiry, and revokes them on unmount', async () => {
    const revoke = vi.fn();
    vi.stubGlobal(
      'URL',
      class extends URL {
        static createObjectURL = vi.fn(() => 'blob:http://user.test/fixture');
        static revokeObjectURL = revoke;
      },
    );
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(new Uint8Array([1, 2, 3]), {
            headers: { 'Content-Type': 'image/png', 'Content-Length': '3' },
          }),
      ),
    );
    const task = taskFixture({
      status: 'succeeded',
      billing_state: 'charged',
      actual_images: 1,
      result_available: true,
      result_expires_at: 1700000610,
      images: [{ index: 0, mime: 'image/png', bytes: 3 }],
    });
    const view = await renderWithProviders(<ImageResults task={task} account="1" />, {
      station: 'user',
    });
    view.queryClient.setQueryData(['user', 'session'], session);
    await view.user.click(
      await screen.findByRole('button', { name: 'Collect and preview originals' }),
    );
    await screen.findByRole('link', { name: 'Download original' });
    expect(screen.getByRole('img')).toHaveAttribute('src', 'blob:http://user.test/fixture');
    view.rerender(
      <ImageResults task={{ ...task, result_available: false, images: [] }} account="1" />,
    );
    expect(screen.getByRole('link', { name: 'Download original' })).toBeVisible();
    expect(revoke).not.toHaveBeenCalled();
    view.unmount();
    expect(revoke).toHaveBeenCalledWith('blob:http://user.test/fixture');
  });
  it('explains full-charge partial success and the collection window in Chinese', async () => {
    await renderWithProviders(<ImagePolicyNotice />, { station: 'user', locale: 'zh' });
    expect(screen.getByText(/只成功 1 张，也按整单收费/)).toBeVisible();
    expect(screen.getByText(/10 分钟内领取图片/)).toBeVisible();
  });
});

it('keeps prompt and other legal inputs when switching to exact sizes and reloading a price-only revision', async () => {
  const first = { ...modelFixture(), display_name: 'First model' };
  const second = {
    ...modelFixture(),
    id: 'imdl_BBBBBBBBBBBBBBBBBBBBBB',
    display_name: 'Second model',
    parameters: [
      ...modelFixture().parameters,
      { key: 'size' as const, supported: true, required: true, type: 'string' as const },
    ],
    size_capability: {
      mode: 'width_height' as const,
      width: { minimum: 256, maximum: 1024, step: 256 },
      height: { minimum: 256, maximum: 1024, step: 256 },
    },
    pricing: {
      default: { paper: '1', brush: '0' },
      fallback: 'unavailable' as const,
      tiers: [],
      sizes: [{ width: 512, height: 768, paper: '3', brush: '0' }],
    },
  };
  const view = await renderWithProviders(
    <ModelForm
      account="1"
      models={[first, second]}
      available
      wallet={wallet}
      onAccepted={() => undefined}
    />,
    { station: 'user' },
  );
  await view.user.type(screen.getByLabelText(/Prompt/), 'retained prompt');
  await view.user.clear(screen.getByLabelText('Image count'));
  await view.user.type(screen.getByLabelText('Image count'), '2');
  await view.user.selectOptions(screen.getByLabelText('Image model'), second.id);
  expect(screen.getByLabelText(/Prompt/)).toHaveValue('retained prompt');
  expect(screen.getByLabelText('Image count')).toHaveValue(2);
  expect(screen.getByRole('combobox', { name: 'Exact size' })).toHaveValue('');
  expect(screen.getByRole('button', { name: 'Reserve currency and join queue' })).toBeDisabled();
  await view.user.selectOptions(screen.getByRole('combobox', { name: 'Exact size' }), '512x768');
  expect(screen.getByRole('button', { name: 'Reserve currency and join queue' })).toBeEnabled();
  const next = { ...second, pricing_revision: '3', pricing: { ...second.pricing, sizes: [] } };
  view.rerender(
    <ModelForm
      account="1"
      models={[first, next]}
      available
      wallet={wallet}
      onAccepted={() => undefined}
    />,
  );
  await view.user.click(screen.getByRole('button', { name: 'Load latest configuration' }));
  expect(screen.getByLabelText(/Prompt/)).toHaveValue('retained prompt');
  expect(screen.getByLabelText('Image count')).toHaveValue(2);
  expect(screen.getByRole('combobox', { name: 'Exact size' })).toHaveValue('');
  expect(screen.getByText(/No sizes are available/)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Reserve currency and join queue' })).toBeDisabled();
});
