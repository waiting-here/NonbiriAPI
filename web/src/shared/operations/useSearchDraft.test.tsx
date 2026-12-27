import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { createMemoryRouter, RouterProvider, useNavigate } from 'react-router';
import { describe, expect, it } from 'vitest';
import { singleFilter, useSearchDraft } from './useSearchDraft';
import { useSearchState } from './useSearchState';

function SearchForm() {
  const [params, setParams] = useSearchState();
  const navigate = useNavigate();
  const q = singleFilter(params, 'q');
  const user = singleFilter(params, 'user_id');
  const [draft, setDraft] = useSearchDraft(q);
  const [account, setAccount] = useSearchDraft(user, 'user_id');
  return (
    <>
      <input aria-label="Channel" value={draft} onChange={(e) => setDraft(e.target.value)} />
      <input aria-label="Account" value={account} onChange={(e) => setAccount(e.target.value)} />
      <output>
        {(q ?? 'duplicate') + '/' + (user ?? 'duplicate') + '/' + (params.get('page') ?? '1')}
      </output>
      <button onClick={() => setParams({ q: draft.trim(), user_id: account.trim() })}>
        Search
      </button>
      <button onClick={() => setParams({})}>Clear</button>
      <button
        onClick={() => {
          setDraft('');
          setAccount('');
          setParams({});
        }}
      >
        Reset
      </button>
      <button
        onClick={() =>
          setParams((current) => {
            current.set('page', '2');
            return current;
          })
        }
      >
        Page
      </button>
      <button onClick={() => navigate(-1)}>Back</button>
      <button onClick={() => navigate(1)}>Forward</button>
    </>
  );
}

function show() {
  const router = createMemoryRouter([{ path: '*', element: <SearchForm /> }], {
    initialEntries: ['/list?q=ocean&user_id=7'],
  });
  render(
    <StrictMode>
      <RouterProvider router={router} />
    </StrictMode>,
  );
  return {
    channel: screen.getByLabelText('Channel'),
    account: screen.getByLabelText('Account'),
    click: (name: string) => fireEvent.click(screen.getByRole('button', { name })),
  };
}

const type = (input: HTMLElement, value: string) => fireEvent.change(input, { target: { value } });
const applied = (expected: string) =>
  waitFor(() => expect(screen.getByRole('status').textContent).toBe(expected));

describe('edits during search navigation', () => {
  it('recovers filters after an immediate reset and Back, then accepts a second reset', async () => {
    const { channel, account, click } = show();
    await act(async () => {
      click('Reset');
      click('Back');
    });
    await applied('ocean/7/1');
    expect(channel).toHaveValue('ocean');
    expect(account).toHaveValue('7');
    click('Reset');
    await applied('//1');
    expect(channel).toHaveValue('');
    expect(account).toHaveValue('');
  });

  it('preserves unsubmitted text when only a page change was undone', async () => {
    const { channel, account, click } = show();
    type(channel, 'in progress');
    await act(async () => {
      click('Page');
      click('Back');
    });
    await applied('ocean/7/1');
    expect(channel).toHaveValue('in progress');
    expect(account).toHaveValue('7');
    click('Page');
    await applied('ocean/7/2');
    expect(channel).toHaveValue('in progress');
  });

  it('keeps the next ordinary search independent of a canceled replacement', async () => {
    const { channel, account, click } = show();
    type(channel, 'reef');
    await act(async () => {
      click('Search');
      click('Back');
    });
    await applied('ocean/7/1');
    expect(channel).toHaveValue('ocean');
    type(account, '13');
    click('Search');
    await applied('ocean/13/1');
  });

  it('keeps typing after submission without applying the new text until the next search', async () => {
    const { channel, account, click } = show();
    type(channel, '  coral  ');
    type(account, '13');
    act(() => {
      click('Search');
      type(channel, 'reef');
      type(account, '17');
    });
    await applied('coral/13/1');
    expect(channel).toHaveValue('reef');
    expect(account).toHaveValue('17');
    click('Search');
    await applied('reef/17/1');
    click('Back');
    await applied('coral/13/1');
    expect(channel).toHaveValue('coral');
    expect(account).toHaveValue('13');
    click('Forward');
    await applied('reef/17/1');
    expect(channel).toHaveValue('reef');
    expect(account).toHaveValue('17');
  });
  it('keeps a newer edit across a composed pager change and normalizes the untouched field', async () => {
    const { channel, account, click } = show();
    type(channel, '  coral  ');
    type(account, '18');
    act(() => {
      click('Search');
      type(account, '21');
      click('Page');
    });
    await applied('coral/18/2');
    expect(channel).toHaveValue('coral');
    expect(account).toHaveValue('21');
    click('Clear');
    await applied('//1');
    expect(channel).toHaveValue('');
    expect(account).toHaveValue('');
  });
  it('retains text typed immediately after clearing but accepts a later replacement', async () => {
    const { channel, account, click } = show();
    act(() => {
      click('Clear');
      type(channel, 'reef');
    });
    await applied('//1');
    expect(channel).toHaveValue('reef');
    expect(account).toHaveValue('');
    act(() => {
      click('Search');
      type(channel, 'fresh');
      click('Clear');
    });
    await applied('//1');
    expect(channel).toHaveValue('');
  });
});
