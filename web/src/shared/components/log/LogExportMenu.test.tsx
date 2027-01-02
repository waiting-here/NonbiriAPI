import { act, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../../test/unit/support';
import { registerResourceAccount } from '@shared/query/http';
import { LogExportMenu } from './LogExportMenu';

let detach: (() => void) | undefined;
afterEach(() => {
  detach?.();
  detach = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function attachment(type = 'text/csv', status = 200) {
  return new Response('request_id\n', {
    status,
    headers: {
      'Content-Type': type + '; charset=utf-8',
      'Content-Disposition': 'attachment; filename="nonbiri-logs.csv"',
    },
  });
}

async function setup(response: Response) {
  const create = vi.fn(() => 'blob:fixture');
  const revoke = vi.fn();
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL = create;
      static revokeObjectURL = revoke;
    },
  );
  const names: string[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    names.push(this.download);
  });
  const send = vi.fn<(path: string, init: RequestInit) => Promise<Response>>(async () => response);
  vi.stubGlobal('fetch', send);
  const lost = vi.fn();
  const view = await renderWithProviders(
    <LogExportMenu role="user" filters={{ status: '400' }} onAccessLost={lost} />,
    { station: 'user', role: 'user' },
  );
  detach = registerResourceAccount(view.queryClient);
  const login = (id: string) =>
    view.queryClient.setQueryData(['user', 'session'], { user: { id } });
  login('original-reader');
  const trigger = view.container.querySelector('summary')!;
  async function start(format = 'CSV') {
    await view.user.click(trigger);
    await view.user.click(screen.getByRole('button', { name: new RegExp('Export ' + format) }));
  }
  return { create, revoke, names, send, lost, login, trigger, start, view };
}

it.each([
  [
    'HTML login page',
    () =>
      new Response('<html>private upstream text</html>', {
        headers: { 'Content-Type': 'text/html' },
      }),
    'CSV',
  ],
  ['JSON envelope', () => Response.json({ error: { message: 'private upstream text' } }), 'JSON'],
  ['unexpected format', () => attachment('application/json'), 'CSV'],
  ['partial response', () => attachment('text/csv', 206), 'CSV'],
  [
    'interrupted transfer',
    () => {
      const file = attachment();
      vi.spyOn(file, 'blob').mockRejectedValue(new Error('private upstream text'));
      return file;
    },
    'CSV',
  ],
] as const)('rejects a %s and can retry explicitly', async (_case, make, format) => {
  const { create, revoke, names, send, lost, trigger, start } = await setup(make());
  await start(format);
  expect(await screen.findByRole('alert')).not.toHaveTextContent('private upstream text');
  expect(create).not.toHaveBeenCalled();
  expect(lost).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledTimes(1);
  expect(trigger).toHaveFocus();
  send.mockResolvedValue(attachment());
  await start();
  await waitFor(() => expect(revoke).toHaveBeenCalledWith('blob:fixture'));
  expect(names).toEqual(['nonbiri-logs.csv']);
  expect(screen.queryByRole('alert')).toBeNull();
  const [path, init] = send.mock.calls[1];
  expect(path).toBe('/api/logs/export.csv?status=400');
  expect(init).toMatchObject({ redirect: 'error', cache: 'no-store', credentials: 'same-origin' });
  const headers = new Headers(init.headers);
  expect(headers.get('X-Expected-User-ID')).toBe('original-reader');
  expect(headers.get('Accept')).toBe('text/csv');
});

it.each([
  [401, 'unauthorized'],
  [403, 'forbidden'],
  [409, 'account_changed'],
] as const)('propagates %s with no file or replay', async (status, code) => {
  const { create, send, lost, start } = await setup(
    Response.json({ error: { code, message: 'Access changed.' } }, { status }),
  );
  await start();
  await waitFor(() => expect(lost).toHaveBeenCalledWith(expect.objectContaining({ status, code })));
  expect(create).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledTimes(1);
});

it.each(['unmount', 'session refresh'] as const)(
  'discards a late body after %s',
  async (action) => {
    const file = attachment();
    let finish!: (blob: Blob) => void;
    const pending = new Promise<Blob>((resolve) => {
      finish = resolve;
    });
    vi.spyOn(file, 'blob').mockReturnValue(pending);
    const { start, send, create, view, login, lost, trigger } = await setup(file);
    await start();
    expect(file.blob).toHaveBeenCalledTimes(1);
    await view.user.click(trigger);
    for (const item of screen.getAllByRole('button')) expect(item).toBeDisabled();
    if (action === 'unmount') {
      view.unmount();
      expect(send.mock.calls[0][1].signal?.aborted).toBe(true);
    } else login('next-reader');
    await act(async () => {
      finish(new Blob());
      await pending;
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(create).not.toHaveBeenCalled();
    if (action === 'unmount') expect(lost).not.toHaveBeenCalled();
    else expect(lost).toHaveBeenCalledWith(expect.objectContaining({ code: 'account_changed' }));
  },
);
