import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../test/unit/support';
import { EndpointTagRules } from './EndpointTagRules';
import type { EndpointTagRule } from '../operations/endpoints';

function fixture({ loseResponse = false, conflict = false, failLookup = false } = {}) {
  const reads: URL[] = [];
  let lookupFailed = false;
  const rules = new Map<string, EndpointTagRule>();
  const writes: { method: string; key: string | null; body: unknown }[] = [];
  let lost = false;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), location.origin);
      expect(url.pathname).toMatch(/\/overview\/endpoints\/tag-rules$/);
      const method = init?.method ?? 'GET';
      if (method !== 'GET') {
        const body = JSON.parse(String(init?.body));
        writes.push({ method, key: new Headers(init?.headers).get('Idempotency-Key'), body });
        if (conflict && writes.length === 1)
          return Response.json(
            { error: { code: 'conflict', message: 'conflict' } },
            { status: 409 },
          );
        if (method === 'PUT')
          rules.set(body.pattern, { pattern: body.pattern, action: body.action, tags: body.tags });
        else rules.delete(body.pattern);
        if (loseResponse && !lost) {
          lost = true;
          throw new TypeError('Response lost');
        }
        return new Response(null, { status: 204 });
      }
      reads.push(url);
      const pattern = url.searchParams.get('pattern');
      if (pattern && failLookup && !lookupFailed) {
        lookupFailed = true;
        return Response.json(
          { error: { code: 'unavailable', message: 'Read failed' } },
          { status: 503 },
        );
      }
      const data = [...rules.values()].filter((rule) =>
        pattern ? rule.pattern === pattern : rule.pattern.includes(url.searchParams.get('q') ?? ''),
      );
      return Response.json({
        data,
        next_cursor: null,
        pagination: {
          page: '1',
          page_size: Number(url.searchParams.get('page_size') ?? 20),
          total_items: String(data.length),
          total_pages: '1',
        },
      });
    }),
  );
  return { rules, writes, reads };
}

describe('endpoint wildcard tag rules', () => {
  it.each(['admin', 'steward'] as const)(
    'lets an authorized %s save, edit and remove a rule',
    async (role) => {
      const { writes } = fixture();
      const view = await renderWithProviders(<EndpointTagRules role={role} account="7" canTag />, {
        station: role === 'admin' ? 'admin' : 'user',
        route: '/endpoints',
      });
      seed(view, role);
      await screen.findByText('No matching rules');
      await view.user.click(screen.getByRole('button', { name: 'Add rule' }));
      await view.user.type(
        screen.getByRole('textbox', { name: 'Domain pattern' }),
        '*.example.com',
      );
      await view.user.click(
        screen.getByRole('checkbox', { name: 'Mainstream channels and derivatives' }),
      );
      await view.user.click(screen.getByRole('button', { name: 'Save rule' }));
      await screen.findByText('*.example.com');
      expect(writes[0].body).toEqual({
        pattern: '*.example.com',
        action: 'add',
        tags: ['mainstream'],
        expected_rule: null,
      });
      await view.user.click(screen.getByRole('button', { name: 'Edit rule' }));
      expect(screen.queryByRole('textbox', { name: 'Domain pattern' })).not.toBeInTheDocument();
      expect(screen.getByRole('form', { name: 'Edit rule' })).toHaveTextContent('*.example.com');
      await view.user.click(screen.getByRole('radio', { name: 'Clear tags' }));
      await view.user.click(screen.getByRole('button', { name: 'Save rule' }));
      await waitFor(() => expect(writes).toHaveLength(2));
      expect(writes[1].body).toEqual({
        pattern: '*.example.com',
        action: 'remove',
        tags: [],
        expected_rule: { pattern: '*.example.com', action: 'add', tags: ['mainstream'] },
      });
      await view.user.click(await screen.findByRole('button', { name: 'Delete rule' }));
      const dialog = await screen.findByRole('alertdialog');
      expect(dialog).toHaveTextContent('*.example.com');
      expect(writes).toHaveLength(2);
      await view.user.click(within(dialog).getByRole('button', { name: 'Delete rule' }));
      await screen.findByText('No matching rules');
      expect(writes[2]).toMatchObject({
        method: 'DELETE',
        body: {
          pattern: '*.example.com',
          expected_rule: { pattern: '*.example.com', action: 'remove', tags: [] },
        },
      });
      expect(writes.every((write) => !!write.key)).toBe(true);
    },
  );

  it('allows read-only users to search rules without exposing mutation controls', async () => {
    const { rules, writes } = fixture();
    rules.set('*.example.com', { pattern: '*.example.com', action: 'remove', tags: [] });
    const view = await renderWithProviders(
      <EndpointTagRules role="steward" account="7" canTag={false} />,
      { station: 'user' },
    );
    await screen.findByText('*.example.com');
    expect(screen.queryByRole('button', { name: 'Add rule' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit rule' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete rule' })).not.toBeInTheDocument();
    await view.user.type(screen.getByRole('searchbox', { name: 'Find a domain rule' }), 'missing');
    await view.user.click(screen.getByRole('button', { name: 'Search' }));
    await screen.findByText('No matching rules');
    expect(writes).toEqual([]);
  });

  it('retries an unknown save result with the same body and request identity', async () => {
    const { writes } = fixture({ loseResponse: true });
    const view = await renderWithProviders(<EndpointTagRules role="admin" account="7" canTag />, {
      station: 'admin',
    });
    seed(view);
    await screen.findByText('No matching rules');
    await view.user.click(screen.getByRole('button', { name: 'Add rule' }));
    await view.user.type(screen.getByRole('textbox', { name: 'Domain pattern' }), '*.example.com');
    await view.user.click(screen.getByRole('radio', { name: 'Clear tags' }));
    await view.user.click(screen.getByRole('button', { name: 'Save rule' }));
    await screen.findByRole('button', { name: 'Retry' });
    const add = screen.getByRole('radio', { name: 'Add tags' });
    await view.user.click(add.closest('label')!);
    expect(screen.getByRole('radio', { name: 'Clear tags' })).toBeChecked();
    await view.user.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByText('*.example.com');
    expect(writes).toHaveLength(2);
    expect(writes[1]).toEqual(writes[0]);
  });
});

function seed(
  view: Awaited<ReturnType<typeof renderWithProviders>>,
  role: 'admin' | 'steward' = 'admin',
) {
  if (role === 'admin')
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'operator' } });
  else
    view.queryClient.setQueryData(['user', 'session'], {
      user: { id: '7', username: 'steward', effective_level: 5 },
    });
}
const first: EndpointTagRule = { pattern: '*.first.test', action: 'add', tags: ['mysterious'] };
const second: EndpointTagRule = { pattern: '*.other.test', action: 'remove', tags: [] };
async function editSetup(flags?: Parameters<typeof fixture>[0]) {
  const setup = fixture(flags);
  setup.rules.set(first.pattern, first);
  setup.rules.set(second.pattern, second);
  const view = await renderWithProviders(<EndpointTagRules role="steward" account="7" canTag />, {
    station: 'user',
    route: '/steward/endpoints',
  });
  seed(view, 'steward');
  await screen.findByText(first.pattern);
  const row = (pattern: string) =>
    within(screen.getByText(pattern, { selector: 'tr code' }).closest('tr')!);
  const act = async (pattern: string, name = 'Edit rule') =>
    view.user.click(row(pattern).getByRole('button', { name }));
  const start = async () => {
    await act(first.pattern);
    await view.user.click(screen.getByRole('checkbox', { name: 'Other third party' }));
  };
  return { ...view, ...setup, act, start };
}
const field = () => screen.getByRole('textbox', { name: 'Domain pattern' });
const save = () => screen.getByRole('button', { name: 'Save rule' });
const editing = (name: string) => {
  const form = screen.getByRole('form', { name: 'Edit rule' });
  expect(form).toHaveTextContent(name);
  expect(form).toHaveFocus();
};
const extra = () => screen.getByRole('checkbox', { name: 'Other third party' });

it('returns to the same draft and confirms before switching away from a changed rule', async () => {
  const { user, start, act, writes } = await editSetup();
  await start();
  await act(first.pattern);
  editing(first.pattern);
  expect(extra()).toBeChecked();
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  await act(second.pattern);
  const dialog = await screen.findByRole('alertdialog');
  expect(dialog).toHaveTextContent(first.pattern);
  expect(dialog).toHaveTextContent(second.pattern);
  await user.keyboard('{Escape}');
  editing(first.pattern);
  expect(extra()).toBeChecked();
  await act(second.pattern);
  await user.click(
    within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Discard and switch' }),
  );
  editing(second.pattern);
  await act(first.pattern);
  editing(first.pattern);
  expect(extra()).not.toBeChecked();
  expect(writes).toHaveLength(0);
});

it('does not transfer an edited rule after changing accounts or losing the tag grant', async () => {
  const { rerender, start, act } = await editSetup();
  await start();
  rerender(<EndpointTagRules role="steward" account="7" canTag={false} />);
  expect(screen.queryByRole('button', { name: 'Save rule' })).not.toBeInTheDocument();
  rerender(<EndpointTagRules role="steward" account="7" canTag />);
  expect(screen.queryByRole('button', { name: 'Save rule' })).not.toBeInTheDocument();
  await screen.findByText(first.pattern);
  await act(second.pattern);
  rerender(<EndpointTagRules role="steward" account="8" canTag />);
  expect(screen.queryByRole('button', { name: 'Save rule' })).not.toBeInTheDocument();
});

it('preserves a new draft even if the saved rule for that name is deleted', async () => {
  const { user, act, writes } = await editSetup();
  await user.click(screen.getByRole('button', { name: 'Add rule' }));
  await user.type(field(), first.pattern);
  await user.click(extra());
  await act(first.pattern, 'Delete rule');
  const dialog = screen.getByRole('alertdialog');
  expect(dialog).toHaveTextContent('Mysterious channel');
  await user.click(within(dialog).getByRole('button', { name: 'Delete rule' }));
  await waitFor(() =>
    expect(screen.queryByText(first.pattern, { selector: 'code' })).not.toBeInTheDocument(),
  );
  expect(field()).toHaveValue(first.pattern);
  expect(extra()).toBeChecked();
  expect(writes[0].body).toEqual({ pattern: first.pattern, expected_rule: first });
});

it('recovers an exact rule after a failed check and merges disjoint tag changes without writing', async () => {
  const { user, start, rules, writes, reads } = await editSetup({
    conflict: true,
    failLookup: true,
  });
  await start();
  const remote = { ...first, tags: ['mainstream', 'mysterious'] };
  rules.set(first.pattern, remote);
  rules.set('*.a.first.test', { ...second, pattern: '*.a.first.test' });
  await user.click(save());
  const review = within(await screen.findByRole('group', { name: 'Review this rule' }));
  await user.click(await review.findByRole('button', { name: 'Retry' }));
  await user.click(await review.findByRole('button', { name: 'Merge tag changes' }));
  expect(writes).toHaveLength(1);
  expect(reads.filter((r) => r.searchParams.get('pattern') === first.pattern)).toHaveLength(2);
  expect(extra()).toBeChecked();
  expect(
    screen.getByRole('checkbox', { name: 'Mainstream channels and derivatives' }),
  ).toBeChecked();
  expect(screen.getByRole('checkbox', { name: 'Mysterious channel' })).toBeChecked();
  await user.click(save());
  await screen.findByText('Rules updated');
  expect(writes).toHaveLength(2);
  expect(writes[1].body).toMatchObject({
    pattern: first.pattern,
    action: 'add',
    expected_rule: remote,
  });
  expect(rules.get(first.pattern)?.tags.slice().sort()).toEqual([
    'mainstream',
    'mysterious',
    'other_third_party',
  ]);
  expect(writes[1].key).not.toBe(writes[0].key);
});

it('keeps a missing rule as a new draft only after an explicit decision', async () => {
  const { user, start, rules, writes } = await editSetup({ conflict: true });
  await start();
  rules.delete(first.pattern);
  await user.click(save());
  const review = within(await screen.findByRole('group', { name: 'Review this rule' }));
  await user.click(await review.findByRole('button', { name: 'Keep my draft' }));
  expect(writes).toHaveLength(1);
  expect(extra()).toBeChecked();
  expect(field()).not.toHaveAttribute('readonly');
  await user.click(save());
  await waitFor(() => expect(writes).toHaveLength(2));
  expect(writes[1].body).toMatchObject({ pattern: first.pattern, expected_rule: null });
});

it('requires a tag for add and never treats a missing selection as a clear action', async () => {
  const { user, writes } = await editSetup();
  await user.click(screen.getByRole('button', { name: 'Add rule' }));
  await user.type(field(), '*.draft.test');
  await user.click(save());
  expect(writes).toHaveLength(0);
  expect(await screen.findByText('Choose at least one tag to add.')).toBeVisible();
  await user.click(screen.getByRole('radio', { name: 'Clear tags' }));
  await user.click(save());
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0].body).toEqual({
    pattern: '*.draft.test',
    action: 'remove',
    tags: [],
    expected_rule: null,
  });
});

it('checks the trimmed bytes of a rule search separately from an open draft', async () => {
  const { user, start, reads } = await editSetup();
  await start();
  const long = '界'.repeat(170) + 'ab';
  const input = screen.getByRole('searchbox', { name: 'Find a domain rule' });
  const search = screen.getByRole('button', { name: 'Search' });
  await user.click(input);
  await user.paste(' ' + long + 'c ');
  expect(input).toHaveValue(' ' + long + 'c ');
  expect(search).toBeDisabled();
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
  expect(reads).toHaveLength(1);
  await user.keyboard('{End}{ArrowLeft}{Backspace}{Enter}');
  await screen.findByText('No matching rules');
  expect(reads.at(-1)?.searchParams.get('q')).toBe(long);
  expect(extra()).toBeChecked();
});

it('lets a read-only steward correct a duplicate rule search before reading', async () => {
  const { rules, reads } = fixture();
  rules.set(first.pattern, first);
  const { user } = await renderWithProviders(
    <EndpointTagRules role="steward" account="8" canTag={false} />,
    { station: 'user', route: '/steward/endpoints?rule_q=one&rule_q=two' },
  );
  expect(reads).toHaveLength(0);
  await user.click(screen.getByRole('button', { name: 'Clear this filter' }));
  await screen.findByText(first.pattern);
  expect(reads).toHaveLength(1);
  expect(screen.queryByRole('button', { name: 'Add rule' })).not.toBeInTheDocument();
});
