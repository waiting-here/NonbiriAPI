import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AnnouncementsPage } from './AnnouncementsPage';
import { installJsonFetchFixtures, renderWithProviders } from '../../../test/unit/support';

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.removeItem('nonbiri:admin:announcements-page-size:v1');
});

beforeEach(() => {
  window.localStorage.setItem('nonbiri:admin:announcements-page-size:v1', '20');
});

const announcementID = (suffix: string): string => `ann_${suffix.padEnd(22, 'A').slice(0, 22)}`;

function announcement(suffix: string, title = `Announcement ${suffix}`) {
  return {
    id: announcementID(suffix),
    state: 'draft',
    revision: '1',
    draft: { zh: { title, body: '正文' }, en: null },
    published: null,
    severity: 'info',
    pinned: false,
    dismissible: true,
    expires_at: null,
    withdrawn_at: null,
    created_at: 1_800_000_000,
    updated_at: 1_800_000_001,
  };
}

function page(
  data: unknown[],
  pagination: Record<string, unknown> = {
    page: '1',
    page_size: 20,
    total_items: String(data.length),
    total_pages: '1',
  },
) {
  return { data, next_cursor: null, pagination };
}

async function creator(context?: Promise<Response>) {
  const submitted: { body: string; key: string | null }[] = [];
  let complete!: (response: Response) => void;
  const response = new Promise<Response>((resolve) => {
    complete = resolve;
  });
  const searched: string[] = [];
  const ok = (value: unknown, status = 200) =>
    new Response(JSON.stringify(value), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const { pathname, searchParams } = new URL(
        input instanceof Request ? input.url : String(input),
        window.location.origin,
      );
      if (pathname === '/admin/api/session') return ok({ admin: { username: 'root' } });
      if (pathname === '/admin/api/time-context')
        return context ?? ok({ mode: 'site', offset_minutes: 330 });
      if (pathname === '/admin/api/time-zones')
        return ok({ version: 'go1.26.6-zoneinfo', zones: ['UTC'] });
      if (pathname === '/admin/api/announcements') {
        if (init?.method === 'POST') {
          submitted.push({
            body: String(init.body),
            key: new Headers(init.headers).get('Idempotency-Key'),
          });
          return submitted.length === 1
            ? response
            : ok({ id: announcementID('A'), revision: '1' }, 201);
        }
        searched.push(searchParams.get('title') ?? '');
        return ok(page([]));
      }
      throw new Error('Unexpected request');
    }),
  );
  const { user } = await renderWithProviders(<AnnouncementsPage />, {
    route: '/announcements',
    station: 'admin',
    role: 'admin',
  });
  await screen.findByRole('heading', { name: 'No announcements' });
  await user.click(screen.getByRole('button', { name: 'Create draft' }));
  return {
    user,
    submitted,
    searched,
    fail: () =>
      complete(ok({ error: { code: 'service_unavailable', message: 'Unknown result' } }, 503)),
    submit: screen.getByRole('button', { name: 'Create private draft' }),
    title: screen.getByLabelText('English title'),
    body: screen.getByLabelText('English body'),
  };
}

it('can submit without expiry while the site time zone is still loading', async () => {
  let finish!: (result: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  const { user, submit, submitted, fail } = await creator(pending);
  await screen.findByText("Loading the site's fixed time zone…");
  expect(screen.getByLabelText('Expiry (optional)')).toBeDisabled();
  expect(submit).toBeEnabled();
  await user.click(submit);
  await waitFor(() => expect(submitted).toHaveLength(1));
  expect(JSON.parse(submitted[0].body).expires_at).toBeNull();
  finish(
    new Response(JSON.stringify({ mode: 'site', offset_minutes: 330 }), {
      headers: { 'Content-Type': 'application/json' },
    }),
  );
  await waitFor(() => expect(screen.queryByText(/Loading the site's/)).toBeNull());
  expect(screen.getByLabelText('Expiry (optional)')).toBeDisabled();
  expect(submit).toBeDisabled();
  fail();
  await screen.findByRole('button', { name: 'Retry same request' });
});

it('can create a blank private draft and locks all edits through an uncertain save', async () => {
  const { user, submitted, fail, submit, title, body } = await creator();
  expect(submit).toBeEnabled();
  await user.click(submit);
  await waitFor(() => expect(submitted).toHaveLength(1));
  expect(title).toBeDisabled();
  expect(body).toBeDisabled();
  expect(screen.getByRole('checkbox', { name: 'Pinned' })).toBeDisabled();
  expect(JSON.parse(submitted[0].body)).toMatchObject({
    title_en: '',
    body_en: '',
    title_zh: '',
    body_zh: '',
  });
  fail();
  const retry = await screen.findByRole('button', { name: 'Retry same request' });
  expect(body).toBeDisabled();
  await user.click(retry);
  await waitFor(() => expect(submitted).toHaveLength(2));
  expect(submitted[0].key).toBeTruthy();
  expect(submitted[1]).toEqual(submitted[0]);
});

it('counts code points without truncating either titles or searches and requires both language fields', async () => {
  const { user, submitted, fail, searched, submit, title, body } = await creator();
  const whole = '🌊'.repeat(159) + '字';
  const search = screen.getByRole('searchbox', { name: 'Search announcement titles' });
  fireEvent.change(search, { target: { value: whole + 'x' } });
  const find = screen.getByRole('button', { name: 'Search' });
  expect(find).toBeDisabled();
  expect(searched.filter(Boolean)).toEqual([]);
  fireEvent.change(search, { target: { value: whole } });
  await user.click(find);
  await waitFor(() => expect(searched).toContain(whole));
  fireEvent.change(title, { target: { value: whole } });
  expect(submit).toBeDisabled();
  fireEvent.change(body, { target: { value: 'Body' } });
  expect(submit).toBeEnabled();
  fireEvent.change(title, { target: { value: whole + 'x' } });
  expect(submit).toBeDisabled();
  expect(title).toHaveValue(whole + 'x');
  fireEvent.change(title, { target: { value: whole } });
  await user.click(submit);
  await waitFor(() => expect(submitted).toHaveLength(1));
  expect(JSON.parse(submitted[0].body).title_en).toBe(whole);
  fail();
  await user.click(await screen.findByRole('button', { name: 'Edit as a separate draft' }));
  fireEvent.change(body, { target: { value: 'New draft' } });
  await user.click(screen.getByRole('button', { name: 'Create private draft' }));
  await waitFor(() => expect(submitted).toHaveLength(2));
  expect(submitted[0].key).not.toBe(submitted[1].key);
});

describe('administrator announcements page', () => {
  it('shows the session error instead of waiting on the disabled announcement query', async () => {
    const fetchMock = installJsonFetchFixtures([
      { method: 'GET', path: '/admin/api/session', body: {}, status: 401 },
    ]);
    await renderWithProviders(<AnnouncementsPage />, { station: 'admin', role: 'admin' });

    expect(await screen.findByRole('heading', { name: 'Sign-in required' })).toBeVisible();
    expect(screen.queryByText('Loading…')).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('resets server paging for filters and remembers the selected size', async () => {
    const fetchMock = installJsonFetchFixtures([
      { method: 'GET', path: '/admin/api/session', body: { admin: { username: 'root' } } },
      {
        method: 'GET',
        path: '/admin/api/announcements?page=1&page_size=20',
        body: page(
          Array.from({ length: 20 }, (_, index) => announcement(String(index + 1))),
          { page: '1', page_size: 20, total_items: '21', total_pages: '2' },
        ),
      },
      {
        method: 'GET',
        path: '/admin/api/announcements?page=2&page_size=20',
        body: page([announcement('21', 'Announcement 21')], {
          page: '2',
          page_size: 20,
          total_items: '21',
          total_pages: '2',
        }),
      },
      {
        method: 'GET',
        path: '/admin/api/announcements?state=published&page=1&page_size=20',
        body: page(
          Array.from({ length: 20 }, (_, index) =>
            announcement(
              `filtered-${index}`,
              index === 0 ? 'Filtered state' : `Filtered state ${index}`,
            ),
          ),
          { page: '1', page_size: 20, total_items: '21', total_pages: '2' },
        ),
      },
      {
        method: 'GET',
        path: '/admin/api/announcements?state=published&severity=warning&page=1&page_size=20',
        body: page(
          Array.from({ length: 20 }, (_, index) =>
            announcement(
              `warning-${index}`,
              index === 0 ? 'Filtered severity' : `Filtered severity ${index}`,
            ),
          ),
          { page: '1', page_size: 20, total_items: '21', total_pages: '2' },
        ),
      },
      {
        method: 'GET',
        path: '/admin/api/announcements?state=published&severity=warning&page=1&page_size=50',
        body: page(
          Array.from({ length: 21 }, (_, index) =>
            announcement(`size-${index}`, index === 0 ? 'Filtered size' : `Filtered size ${index}`),
          ),
          {
            page: '1',
            page_size: 50,
            total_items: '21',
            total_pages: '1',
          },
        ),
      },
    ]);
    const rendered = await renderWithProviders(<AnnouncementsPage />, {
      station: 'admin',
      role: 'admin',
    });

    expect(await screen.findByText('Announcement 1')).toBeVisible();
    await rendered.user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('Announcement 21')).toBeVisible();

    await rendered.user.selectOptions(screen.getByRole('combobox', { name: 'State' }), 'published');
    expect(await screen.findByText('Filtered state')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled();

    await rendered.user.selectOptions(
      screen.getByRole('combobox', { name: 'Severity' }),
      'warning',
    );
    expect(await screen.findByText('Filtered severity')).toBeVisible();
    await rendered.user.selectOptions(
      screen.getByRole('combobox', { name: 'Items per page' }),
      '50',
    );
    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: 'Items per page' })).toHaveValue('50'),
    );
    expect(screen.getByText('Filtered size')).toBeVisible();
    expect(window.localStorage.getItem('nonbiri:admin:announcements-page-size:v1')).toBe('50');
    expect(fetchMock.mock.calls.map(([input]) => String(input))).not.toContain(
      '/admin/api/announcements?cursor=',
    );
  });

  it('reads an empty filtered result without a pager', async () => {
    installJsonFetchFixtures([
      { method: 'GET', path: '/admin/api/session', body: { admin: { username: 'root' } } },
      {
        method: 'GET',
        path: '/admin/api/announcements?page=1&page_size=20',
        body: page([], { page: '1', page_size: 20, total_items: '0', total_pages: '1' }),
      },
      {
        method: 'GET',
        path: '/admin/api/announcements?state=published&page=1&page_size=20',
        body: page([], { page: '1', page_size: 20, total_items: '0', total_pages: '1' }),
      },
    ]);
    const rendered = await renderWithProviders(<AnnouncementsPage />, {
      station: 'admin',
      role: 'admin',
    });
    await rendered.user.selectOptions(screen.getByRole('combobox', { name: 'State' }), 'published');

    expect(await screen.findByRole('heading', { name: 'No announcements' })).toBeVisible();
    expect(screen.queryByRole('navigation', { name: 'Pagination' })).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Items per page' })).not.toBeInTheDocument();
  });
});
