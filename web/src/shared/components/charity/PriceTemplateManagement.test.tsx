import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useLocation, useNavigationType } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../../test/unit/support';
import { PriceTemplateManagement } from './PriceTemplateManagement';
import type { CharityPriceTemplate } from '@shared/operations/charityPriceTemplates';
vi.mock('../AsyncLeaveDialog', () => ({ AsyncLeaveDialog: () => null }));
const template: CharityPriceTemplate = {
  recurring_discount: { enabled: false, time_zone: 'UTC', default_percent: 100, periods: [] },

  id: '3',
  name: 'Full token prices',
  description: 'All price fields',
  enabled: true,
  revision: '4',
  created_at: 1,
  updated_at: 2,
  pricing: {
    mode: 'per_token',
    user_prices: {
      uncached_input: '20',
      cache_write_input: '24',
      cache_read_input: '2',
      output: '60',
    },
    donor_rewards: {
      uncached_input: '10',
      cache_write_input: '12',
      cache_read_input: '1',
      output: '30',
    },
    long_context: {
      input_threshold: '100000',
      user_prices: {
        uncached_input: '40',
        cache_write_input: '48',
        cache_read_input: '4',
        output: '120',
      },
    },
    context_penalty: { input_threshold: '200000', fine: '500' },
  },
  token_reserve_credits: '25.125',
  discount: { enabled: true, percent: 80, start_at: 2000000000, end_at: 2000003600 },
};
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
function fixtures(
  write: (body: Record<string, unknown>, init: RequestInit) => Promise<Response>,
  read = () => json(template),
  list?: () => Response,
): RequestInit[] {
  const writes: RequestInit[] = [];
  let deleted = false;
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input, init) => {
      if (init?.method && init.method !== 'GET') {
        writes.push(init);
        if (init.method === 'DELETE') deleted = true;
        return write(JSON.parse(String(init.body)), init);
      }
      const url = new URL(String(input), 'https://example.test');
      if (url.pathname.endsWith('/time-context')) return json({ mode: 'site', offset_minutes: 0 });
      if (url.pathname.endsWith('/3'))
        return deleted ? json({ error: { code: 'not_found', message: 'Deleted' } }, 404) : read();
      if (list) return list();
      return json({
        data: [template],
        next_cursor: null,
        pagination: { page: '1', page_size: 20, total_items: '1', total_pages: '1' },
      });
    }),
  );
  return writes;
}
afterEach(() => vi.unstubAllGlobals());
function TemplateRoute() {
  const location = useLocation();
  const action = useNavigationType();
  return (
    <output aria-label="Template location">
      {action} {location.search}
    </output>
  );
}

async function open(
  route = '/?charity_section=templates&price_template=3',
  role: 'admin' | 'steward' = 'admin',
) {
  const view = await renderWithProviders(
    <>
      <PriceTemplateManagement role={role} accountId="fixture-admin" />
      <TemplateRoute />
    </>,
    {
      station: role === 'admin' ? 'admin' : 'user',
      route,
    },
  );
  view.queryClient.setQueryData(
    role === 'admin' ? ['admin', 'session'] : ['user', 'session'],
    role === 'admin'
      ? { admin: { username: 'fixture-admin' } }
      : { user: { id: '1', username: 'fixture', effective_level: 6 } },
  );
  return view;
}
describe('independent price-template management', () => {
  it('allows resetting an invalid search without clearing the field silently', async () => {
    fixtures(async () => json(template));
    const { user } = await open('/?charity_section=templates');
    const input = await screen.findByRole('searchbox', { name: 'Search price templates' });
    expect(input).toHaveAccessibleDescription('Template name or description');
    await user.click(input);
    await user.paste('a'.repeat(129));
    expect(input).toHaveAccessibleDescription(/128/);
    expect(input).toHaveValue('a'.repeat(129));
    expect(screen.getByRole('button', { name: 'Search' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: /Reset/ }));
    expect(input).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Search' })).toBeEnabled();
  });

  it.each(['admin', 'steward'] as const)(
    'only saves an explicit zero charge in the %s template editor',
    async (role) => {
      const writes = fixtures(async (body) => json({ ...template, ...body, revision: '5' }));
      const view = await open(
        (role === 'admin' ? '/charity?' : '/steward?tab=charity&') +
          'charity_section=templates&price_template=3',
        role,
      );
      await screen.findByDisplayValue('Full token prices');
      const field = screen.getByLabelText(/Percentage of full price to charge/);
      const save = () => screen.getByRole('button', { name: 'Save template “Full token prices”' });
      for (const raw of ['', '+', '-', '1e', '1e2', '10.5', '101']) {
        fireEvent.change(field, { target: { value: raw } });
        expect(field).toHaveValue(raw);
        expect(field).toHaveAttribute('aria-invalid', 'true');
        expect(save()).toBeDisabled();
        expect(screen.queryByText('Users pay 0% of the full price')).not.toBeInTheDocument();
      }
      expect(writes).toHaveLength(0);
      fireEvent.change(field, { target: { value: '0' } });
      expect(screen.getByText('Users pay 0% of the full price')).toBeVisible();
      await view.user.click(save());
      await waitFor(() => expect(writes).toHaveLength(1));
      expect(JSON.parse(String(writes[0]!.body))).toMatchObject({
        discount: { ...template.discount, percent: 0 },
        recurring_discount: template.recurring_discount,
      });
    },
  );

  it('edits and saves the same complete template through the steward station', async () => {
    const writes = fixtures(async (body) => json({ ...template, ...body, revision: '5' }));
    const view = await open(
      '/steward?tab=charity&charity_section=templates&price_template=3',
      'steward',
    );
    await screen.findByDisplayValue('Full token prices');
    await view.user.type(screen.getByLabelText('Template name'), ' updated');
    await view.user.click(
      screen.getByRole('button', { name: 'Save template “Full token prices”' }),
    );
    await waitFor(() => expect(writes).toHaveLength(1));
    const calls = vi.mocked(fetch).mock.calls;
    expect(
      calls.some(
        ([path, init]) =>
          String(path) === '/api/steward/charity-price-templates/3' && init?.method === 'PUT',
      ),
    ).toBe(true);
    expect(JSON.parse(String(writes[0]!.body))).toMatchObject({
      expected_revision: '4',
      name: 'Full token prices updated',
    });
  });
  it.each(['admin', 'steward'] as const)(
    'lets %s cancel a price reset and keeps discounts and reserves on confirmation',
    async (role) => {
      const writes = fixtures(async (body) => json({ ...template, ...body, revision: '5' }));
      const view = await open('/?charity_section=templates&price_template=3', role);
      const mode = await screen.findByRole('combobox', { name: 'Pricing mode' });
      const output = screen.getByLabelText('Output user price');
      fireEvent.change(output, { target: { value: '41.325' } });
      await view.user.selectOptions(mode, 'per_request');
      const warning = screen.getByRole('alertdialog', { name: 'Switch to “Per request”?' });
      expect(warning).toHaveTextContent('reset to zero');
      expect(warning).toHaveTextContent('discounts');
      const cancel = within(warning).getByRole('button', { name: 'Cancel' });
      await waitFor(() => expect(cancel).toHaveFocus());
      await view.user.keyboard('{Escape}');
      expect(mode).toHaveValue('per_token');
      expect(output).toHaveValue('41.325');
      expect(screen.getByDisplayValue('30')).toBeInTheDocument();
      expect(screen.getByDisplayValue('120')).toBeInTheDocument();
      expect(screen.getByDisplayValue('500')).toBeInTheDocument();
      expect(writes).toHaveLength(0);
      await view.user.selectOptions(mode, 'per_request');
      await view.user.click(
        within(screen.getByRole('alertdialog')).getByRole('button', {
          name: 'Switch and reset prices',
        }),
      );
      expect(mode).toHaveValue('per_request');
      expect(screen.getByLabelText('Request user price')).toHaveValue('0');
      expect(screen.getByLabelText('Request donor reward')).toHaveValue('0');
      expect(writes).toHaveLength(0);
      await view.user.click(
        screen.getByRole('button', { name: 'Save template “Full token prices”' }),
      );
      await waitFor(() => expect(writes).toHaveLength(1));
      const body = JSON.parse(String(writes[0]!.body));
      expect(body.pricing).toEqual({ mode: 'per_request', user_price: '0', donor_reward: '0' });
      expect(body.token_reserve_credits).toBe('25.125');
      expect(body.discount).toEqual(template.discount);
      expect(body.recurring_discount).toEqual(template.recurring_discount);
    },
  );
  it('switches an empty draft directly but protects an unfinished amount', async () => {
    const writes = fixtures(async () => json(template));
    const view = await open('/?charity_section=templates&price_template=new');
    const mode = screen.getByRole('combobox', { name: 'Pricing mode' });
    await view.user.selectOptions(mode, 'per_search_unit');
    expect(mode).toHaveValue('per_search_unit');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await view.user.selectOptions(mode, 'per_request');
    const amount = screen.getByLabelText('Request user price');
    fireEvent.change(amount, { target: { value: '1.' } });
    await view.user.selectOptions(mode, 'per_token');
    await view.user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel' }),
    );
    expect(amount).toHaveValue('1.');
    expect(mode).toHaveValue('per_request');
    expect(writes).toHaveLength(0);
  });
  it('opens the exact price even after switching its side off and collapsing both sections', async () => {
    const original = {
      ...template,
      pricing: {
        ...template.pricing,
        user_modalities: {
          input_enabled: true,
          output_enabled: true,
          image: {
            uncached_input: '2',
            cache_write_input: '2',
            cache_read_input: '3',
            output: '4',
          },
        },
      },
    };
    const writes = fixtures(
      async (body) => json({ ...template, ...body, revision: '5' }),
      () => json(original),
    );
    const { user } = await open();
    await screen.findByDisplayValue('Full token prices');
    const title = screen.getByText('Charge by modality');
    const panel = within(title.closest('details')!);
    const group = () => within(panel.getByRole('group', { name: 'Image' }));
    const output = () => group().getByLabelText('Output (credits / million tokens)');
    const half = screen.getByRole('button', { name: 'Fill rewards with half the price' });
    const locate = () => screen.getByRole('button', { name: 'Go to pricing error' });
    fireEvent.change(output(), { target: { value: '1.' } });
    expect(output()).toHaveAttribute('aria-invalid', 'true');
    await user.click(panel.getByRole('switch', { name: 'Use output modality prices' }));
    expect(output()).toHaveValue('1.');
    await user.click(group().getByText('Inactive prices'));
    await user.click(title);
    await user.click(locate());
    const checkFocus = async () =>
      waitFor(() => {
        expect(output()).toBeVisible();
        expect(output()).toHaveFocus();
        expect(output()).toHaveAccessibleDescription(
          /Charge by modality.*Image.*three decimal places/,
        );
      });
    await checkFocus();
    await user.click(group().getByText('Inactive prices'));
    await user.click(title);
    await user.click(half);
    await checkFocus();
    expect(screen.getByLabelText('Output user price')).toHaveValue('60');
    expect(screen.getByLabelText('Output donor reward')).toHaveValue('30');
    expect(panel.getByRole('switch', { name: 'Use output modality prices' })).not.toBeChecked();
    fireEvent.change(output(), { target: { value: '1.250' } });
    expect(output()).not.toHaveAttribute('aria-invalid');
    expect(screen.queryByRole('button', { name: 'Go to pricing error' })).toBeNull();
    expect(writes).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Save template “Full token prices”' }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(JSON.parse(String(writes[0]!.body)).pricing.user_modalities).toMatchObject({
      output_enabled: false,
      image: { output: '1.25' },
    });
  });

  it('reveals a collapsed threshold and reserve without discarding either input', async () => {
    const writes = fixtures(async () => json(template));
    const { user } = await open();
    await screen.findByDisplayValue('Full token prices');
    const locate = () => screen.getByRole('button', { name: 'Go to pricing error' });
    const threshold = screen.getByLabelText('Long-context threshold (input tokens)');
    const reserve = screen.getByLabelText('Usage reserve (credits)');
    fireEvent.change(threshold, { target: { value: '9223372036854775808' } });
    await user.click(threshold.closest('details')!.querySelector('summary')!);
    expect(threshold).not.toBeVisible();
    await user.click(locate());
    expect(threshold).toHaveFocus();
    expect(threshold).toHaveAccessibleDescription(/9,223,372,036,854,775,807/);
    fireEvent.change(threshold, { target: { value: '9223372036854775807' } });
    fireEvent.change(reserve, { target: { value: '0.000' } });
    await user.click(locate());
    expect(reserve).toHaveFocus();
    expect(reserve).toHaveValue('0.000');
    expect(reserve).toHaveAccessibleDescription(/0.001/);
    expect(writes).toHaveLength(0);
  });

  it.each(['admin', 'steward'] as const)(
    'keeps unfinished %s modality prices in this draft and omits unconfigured rates on save',
    async (role) => {
      const original = {
        ...template,
        pricing: {
          ...template.pricing,
          user_modalities: {
            input_enabled: true,
            output_enabled: true,
            image: {
              uncached_input: '3',
              cache_write_input: '2',
              cache_read_input: '1',
              output: '7',
            },
            video: {
              uncached_input: '0',
              cache_write_input: '0',
              cache_read_input: '0',
              output: '0',
            },
          },
        },
      };
      const writes = fixtures(
        async (body) => json({ ...template, ...body, revision: '5' }),
        () => json(original),
      );
      const { user } = await open(undefined, role);
      await screen.findByDisplayValue('Full token prices');
      const panel = within(screen.getByText('Charge by modality').closest('details')!);
      const group = (name: string) => within(panel.getByRole('group', { name }));
      const toggle = (name: string) =>
        user.click(group(name).getByRole('switch', { name: 'Set prices for this modality' }));
      const output = () => group('Image').getByLabelText('Output (credits / million tokens)');
      const save = () =>
        screen.queryByRole('button', { name: 'Save template “Full token prices”' });
      expect(save()).toBeNull();
      fireEvent.change(output(), { target: { value: '7.' } });
      expect(save()).toBeDisabled();
      await toggle('Image');
      expect(save()).toBeEnabled();
      await toggle('Video');
      await toggle('Image');
      expect(output()).toHaveValue('7.');
      expect(save()).toBeDisabled();
      expect(group('Image').getByDisplayValue('2')).toBeInTheDocument();
      await toggle('Video');
      fireEvent.change(output(), { target: { value: '7.000' } });
      expect(save()).toBeNull();
      await toggle('Image');
      expect(writes).toHaveLength(0);
      await user.click(save()!);
      await screen.findByText('Editing “Full token prices” · revision 5');
      expect(writes).toHaveLength(1);
      expect(JSON.parse(String(writes[0]!.body)).pricing.user_modalities).toEqual({
        input_enabled: true,
        output_enabled: true,
        video: original.pricing.user_modalities.video,
      });
      await toggle('Image');
      expect(output()).toHaveValue('0');
      expect(group('Image').queryByDisplayValue('2')).toBeNull();
    },
  );

  it.each(['admin', 'steward'] as const)(
    'keeps the full %s context draft only until a disabled rule is saved',
    async (role) => {
      let current = template;
      const writes = fixtures(
        async (body) => {
          current = { ...template, ...body, revision: '5' };
          return json(current);
        },
        () => json(current),
      );
      const { user } = await open('/?charity_section=templates&price_template=3', role);
      await screen.findByDisplayValue('Full token prices');
      const toggle = (name: string) => user.click(screen.getByRole('switch', { name }));
      const long = 'Enable long-context prices',
        fine = 'Enable excess-context penalty';
      const price = 'Long context: Output user price',
        fee = 'One-time fine (credits)';
      const rate = () => screen.getByLabelText(price);
      const amount = () => screen.getByLabelText(fee);
      const boundary = 'Long-context threshold (input tokens)';
      const penalty = 'Penalty threshold (input tokens)';
      await toggle('Override long-context rewards');
      const reward = () => screen.getAllByLabelText('Output donor reward').at(-1)!;
      fireEvent.change(rate(), { target: { value: '180.125' } });
      fireEvent.change(reward(), { target: { value: '70.125' } });
      fireEvent.change(amount(), { target: { value: '0.125' } });
      await toggle(long);
      await toggle(fine);
      expect(screen.queryByLabelText(price)).toBeNull();
      expect(screen.queryByLabelText(fee)).toBeNull();
      await toggle(fine);
      await toggle(long);
      expect(rate()).toHaveValue('180.125');
      expect(reward()).toHaveValue('70.125');
      expect(amount()).toHaveValue('0.125');
      expect(screen.getByLabelText(boundary)).toHaveValue('100000');
      expect(screen.getByLabelText(penalty)).toHaveValue('200000');
      expect(writes).toHaveLength(0);
      fireEvent.change(amount(), { target: { value: '' } });
      await toggle(long);
      await toggle(fine);
      const save = screen.getByRole('button', { name: 'Save template “Full token prices”' });
      expect(save).toBeEnabled();
      await user.click(save);
      await screen.findByText('Editing “Full token prices” · revision 5');
      expect(writes).toHaveLength(1);
      const pricing = JSON.parse(String(writes[0]!.body)).pricing;
      expect(pricing).not.toHaveProperty('long_context');
      expect(pricing).not.toHaveProperty('context_penalty');
      await toggle(long);
      await toggle(fine);
      expect(rate()).toHaveValue('0');
      expect(amount()).toHaveValue('0');
      expect(screen.getByLabelText(boundary)).toHaveValue('');
      expect(screen.getByLabelText(penalty)).toHaveValue('');
      expect(save).toBeDisabled();
      await toggle(fine);
      await toggle(long);
      expect(
        screen.queryByRole('button', { name: 'Save template “Full token prices”' }),
      ).toBeNull();
    },
  );
  it('edits every complete-price field independently, then deletes its fixed target', async () => {
    const writes = fixtures(async (body, init) =>
      init.method === 'DELETE'
        ? new Response(null, { status: 204 })
        : json({ ...template, ...body, revision: '5' }),
    );
    const view = await open();
    await screen.findByDisplayValue('Full token prices');
    fireEvent.change(screen.getByLabelText('Template name'), {
      target: { value: 'Changed template' },
    });
    fireEvent.change(screen.getByLabelText('Template description'), {
      target: { value: 'Changed description' },
    });
    await view.user.click(screen.getByRole('switch', { name: 'Enable this price template' }));
    await view.user.click(screen.getByText('Quota and reserve', { selector: 'strong' }));
    fireEvent.change(screen.getByLabelText('Usage reserve (credits)'), {
      target: { value: '' },
    });
    await view.user.click(
      screen.getByRole('button', { name: 'Save template “Full token prices”' }),
    );
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(JSON.parse(String(writes[0]!.body))).toEqual({
      name: 'Changed template',
      description: 'Changed description',
      enabled: false,
      pricing: template.pricing,
      token_reserve_credits: null,
      discount: template.discount,
      recurring_discount: template.recurring_discount,
      expected_revision: '4',
    });
    await screen.findByText('Editing “Changed template” · revision 5');
    fireEvent.change(screen.getByLabelText('Template name'), {
      target: { value: 'Unsaved draft' },
    });
    await view.user.click(screen.getByRole('button', { name: 'Delete price template' }));
    const dialog = screen.getByRole('alertdialog', { name: 'Delete this price template?' });
    expect(dialog).toHaveTextContent('Prices already filled or saved in models stay unchanged');
    expect(dialog).toHaveTextContent('#3');
    expect(dialog).toHaveTextContent('Changed template');
    expect(dialog).not.toHaveTextContent('Unsaved draft');
    await view.user.click(within(dialog).getByRole('button', { name: 'Delete price template' }));
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(JSON.parse(String(writes[1]!.body))).toEqual({ expected_revision: '5' });
    await screen.findByRole('heading', { name: 'Price templates' });
  });

  it('separates a lost delete reply from a previous save and retries the same deletion', async () => {
    let attempts = 0;
    let current = template;
    const writes = fixtures(
      async (body, init) => {
        if (init.method === 'DELETE') {
          if (++attempts === 1) throw new TypeError('Network disconnected');
          return new Response(null, { status: 204 });
        }
        current = { ...template, ...body, revision: '5' };
        return json(current);
      },
      () => json(current),
    );
    const { user } = await open();
    const name = await screen.findByDisplayValue('Full token prices');
    fireEvent.change(name, { target: { value: 'Saved target' } });
    await user.click(screen.getByRole('button', { name: 'Save template “Full token prices”' }));
    await screen.findByText('Editing “Saved target” · revision 5');
    const remove = screen.getByRole('button', { name: 'Delete price template' });
    await user.click(remove);
    const confirm = screen.getByRole('alertdialog');
    expect(confirm).toHaveTextContent('Saved target');
    expect(confirm).toHaveTextContent('#3');
    expect(confirm).not.toHaveTextContent('Unsaved draft');
    await user.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    expect(name).toHaveValue('Saved target');
    expect(writes).toHaveLength(1);
    await user.click(remove);
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: 'Delete price template',
      }),
    );
    const retry = await screen.findByRole('button', { name: 'Retry the original action' });
    expect(remove).toBeDisabled();
    expect(screen.getByText("Couldn't confirm the deletion.")).toBeVisible();
    expect(screen.queryByText("Couldn't confirm the save")).not.toBeInTheDocument();
    expect(screen.queryByText('Saved.')).not.toBeInTheDocument();
    await user.click(retry);
    await screen.findByRole('heading', { name: 'Price templates' });
    expect(writes.map((w) => w.method)).toEqual(['PUT', 'DELETE', 'DELETE']);
    expect(JSON.parse(String(writes[1]!.body))).toEqual({ expected_revision: '5' });
    expect(writes[1]!.body).toBe(writes[2]!.body);
    const ids = writes.map((w) => new Headers(w.headers).get('Idempotency-Key'));
    expect(ids[1]).toBeTruthy();
    expect(ids[0]).not.toBe(ids[1]);
    expect(ids[1]).toBe(ids[2]);
  });

  it('creates a new template without a model, pins the saved target, and retries an unknown result with the same identity', async () => {
    let attempts = 0;
    let current = template;
    const writes = fixtures(
      async (body) => {
        if (attempts++ === 0) throw new TypeError('Network disconnected');
        current = { ...template, ...body, revision: String(attempts - 1) };
        return json(current);
      },
      () => json(current),
    );
    const view = await open('/?charity_section=templates&price_template=new&template_q=New');
    fireEvent.change(screen.getByLabelText('Template name'), {
      target: { value: 'New request template' },
    });
    await view.user.click(screen.getByRole('button', { name: 'Create price template' }));
    await view.user.click(await screen.findByRole('button', { name: 'Retry the original action' }));
    await screen.findByText('Editing “New request template” · revision 1');
    await waitFor(() =>
      expect(screen.getByLabelText('Template location')).toHaveTextContent(
        'REPLACE ?charity_section=templates&price_template=3&template_q=New',
      ),
    );
    expect(writes).toHaveLength(2);
    expect(writes[0]!.body).toEqual(writes[1]!.body);
    expect(new Headers(writes[0]!.headers).get('Idempotency-Key')).toEqual(
      new Headers(writes[1]!.headers).get('Idempotency-Key'),
    );
    expect(JSON.parse(String(writes[0]!.body))).toMatchObject({
      pricing: { mode: 'per_request', user_price: '0', donor_reward: '0' },
      token_reserve_credits: null,
    });
    fireEvent.change(screen.getByLabelText('Template description'), {
      target: { value: 'Saved target stays fixed' },
    });
    await view.user.click(
      screen.getByRole('button', { name: 'Save template “New request template”' }),
    );
    await waitFor(() => expect(writes).toHaveLength(3));
    expect(writes[2]!.method).toBe('PUT');
    expect(JSON.parse(String(writes[2]!.body))).toMatchObject({
      expected_revision: '1',
      description: 'Saved target stays fixed',
    });
  });

  it('opens the saved template when only its background list failed', async () => {
    let saved = template;
    const writes = fixtures(
      async (body) => {
        saved = { ...template, ...body, revision: '1' };
        return json(saved);
      },
      () => json(saved),
      () => json({ error: { code: 'unavailable', message: 'List unavailable' } }, 503),
    );
    const view = await open('/?charity_section=templates&price_template=new', 'steward');
    fireEvent.change(screen.getByLabelText('Template name'), {
      target: { value: 'Created despite list error' },
    });
    await view.user.click(screen.getByRole('button', { name: 'Create price template' }));
    await screen.findByText('Editing “Created despite list error” · revision 1');
    await waitFor(() =>
      expect(screen.getByLabelText('Template location')).toHaveTextContent(
        'REPLACE ?charity_section=templates&price_template=3',
      ),
    );
    fireEvent.change(screen.getByLabelText('Template description'), {
      target: { value: 'First edit' },
    });
    expect(
      screen.getByRole('button', { name: 'Save template “Created despite list error”' }),
    ).toBeEnabled();
    expect(writes).toHaveLength(1);
  });

  it('imports the saved discount when only the local description changed', async () => {
    const latest = { ...template, revision: '5', discount: { ...template.discount, percent: 42 } };
    const writes = fixtures(
      async (body) =>
        writes.length === 1
          ? json({ error: { code: 'revision_conflict', message: 'Changed' } }, 409)
          : json({ ...latest, ...body, revision: '6' }),
      () => json(writes.length ? latest : template),
    );
    const view = await open();
    await screen.findByDisplayValue('Full token prices');
    const note = () => screen.getByLabelText('Template description');
    const price = () => screen.getByLabelText(/Percentage of full price to charge/);
    const save = () => screen.getByRole('button', { name: 'Save template “Full token prices”' });
    fireEvent.change(note(), { target: { value: 'First note' } });
    await view.user.click(save());
    const load = await screen.findByRole('button', { name: 'Load latest revision and keep draft' });
    await waitFor(() => expect(load).toHaveFocus());
    fireEvent.change(note(), { target: { value: 'Second note' } });
    expect(save()).toBeDisabled();
    await view.user.click(load);
    await waitFor(() => expect(price()).toHaveValue('42'));
    expect(note()).toHaveValue('Second note');
    expect(writes).toHaveLength(1);
    await view.user.click(save());
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(JSON.parse(String(writes[1]!.body))).toMatchObject({
      expected_revision: '5',
      description: 'Second note',
      discount: latest.discount,
    });
  });

  it.each([
    ['Use my draft', '0'],
    ['Use saved value', '42'],
  ])(
    'requires a decision on the overlapping rate before saving with %s',
    async (choice, expected) => {
      const latest = {
        ...template,
        revision: '5',
        discount: { ...template.discount, percent: 42 },
      };
      const writes = fixtures(
        async (body) =>
          writes.length === 1
            ? json({ error: { code: 'revision_conflict', message: 'Changed' } }, 409)
            : json({ ...latest, ...body, revision: '6' }),
        () => json(writes.length ? latest : template),
      );
      const view = await open();
      await screen.findByDisplayValue('Full token prices');
      const price = () => screen.getByLabelText(/Percentage of full price to charge/);
      const save = () => screen.getByRole('button', { name: 'Save template “Full token prices”' });
      fireEvent.change(price(), { target: { value: '0' } });
      fireEvent.change(screen.getByLabelText('Template description'), {
        target: { value: 'Read on' },
      });
      await view.user.click(save());
      await view.user.click(
        await screen.findByRole('button', { name: 'Load latest revision and keep draft' }),
      );
      const choose = await screen.findByRole('button', { name: choice });
      expect(choose.closest('section')).toHaveFocus();
      const area = within(choose.closest('section')!);
      for (const rate of ['0%', '42%', '80%']) expect(area.getByText(rate)).toBeVisible();
      expect(save()).toBeDisabled();
      expect(
        screen.getByRole('button', { name: /Delete price template|Delete template/ }),
      ).toBeDisabled();
      await view.user.click(choose);
      expect(price()).toHaveValue(expected);
      expect(writes).toHaveLength(1);
      await view.user.click(save());
      await waitFor(() => expect(writes).toHaveLength(2));
      expect(JSON.parse(String(writes[1]!.body))).toMatchObject({
        expected_revision: '5',
        description: 'Read on',
        discount: { ...template.discount, percent: Number(expected) },
      });
    },
  );

  it('keeps input during a failed read and never promotes an old cached response to the latest revision', async () => {
    let available = false;
    const latest = { ...template, revision: '6', discount: { ...template.discount, percent: 28 } };
    const writes = fixtures(
      async () => json({ error: { code: 'revision_conflict', message: 'Changed' } }, 409),
      () =>
        !writes.length
          ? json(template)
          : available
            ? json(latest)
            : json({ error: { code: 'unavailable', message: 'Temporary read error' } }, 503),
    );
    const view = await open();
    await screen.findByDisplayValue('Full token prices');
    const save = () => screen.getByRole('button', { name: 'Save template “Full token prices”' });
    const retry = () => screen.getByRole('button', { name: 'Load latest revision and keep draft' });
    const description = () => screen.getByLabelText('Template description');
    fireEvent.change(description(), { target: { value: 'Keep me' } });
    await view.user.click(save());
    await waitFor(() => expect(retry()).toBeEnabled());
    await view.user.click(retry());
    await waitFor(() => expect(retry()).toBeEnabled());
    expect(description()).toHaveValue('Keep me');
    expect(save()).toBeDisabled();
    expect(screen.queryByText(/Your draft is unchanged/)).not.toBeInTheDocument();
    fireEvent.change(description(), { target: { value: 'Keep this too' } });
    available = true;
    await view.user.click(retry());
    await waitFor(() =>
      expect(screen.getByLabelText(/Percentage of full price to charge/)).toHaveValue('28'),
    );
    expect(description()).toHaveValue('Keep this too');
    expect(save()).toBeEnabled();
    expect(writes).toHaveLength(1);
  });

  it('keeps a conflicting draft while loading the latest revision', async () => {
    const writes = fixtures(async () =>
      json({ error: { code: 'revision_conflict', message: 'Changed' } }, 409),
    );
    const view = await open();
    await screen.findByDisplayValue('Full token prices');
    fireEvent.change(screen.getByLabelText('Template description'), {
      target: { value: 'Preserve this draft' },
    });
    await view.user.click(
      screen.getByRole('button', { name: 'Save template “Full token prices”' }),
    );
    await screen.findByText(
      'This template changed. Your draft is kept. Load the latest revision before saving again.',
    );
    await view.user.click(
      screen.getByRole('button', { name: 'Load latest revision and keep draft' }),
    );
    await screen.findByText('Loaded “Full token prices”, revision 4. Your draft is unchanged.');
    expect(screen.getByLabelText('Template description')).toHaveValue('Preserve this draft');
    expect(writes).toHaveLength(1);
  });
});
