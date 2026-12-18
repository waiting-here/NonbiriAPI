import { afterEach, expect, it, vi } from 'vitest';
import { readSnapshot } from './readSnapshot';

afterEach(() => vi.unstubAllGlobals());

it('keeps each page on the clock of its own response, regardless of request order', async () => {
  const load = (id: number) => readSnapshot('/api/page/' + id, () => ({ id }), {});
  const replies: ((response: Response) => void)[] = [];
  vi.stubGlobal('fetch', () => new Promise<Response>((resolve) => replies.push(resolve)));
  const a = load(1);
  const b = load(2);
  replies[1]!(Response.json({}, { headers: { Date: new Date(2_000_000).toUTCString() } }));
  replies[0]!(Response.json({}, { headers: { Date: new Date(1_000_000).toUTCString() } }));
  expect(await b).toEqual({ id: 2, serverNow: 2000 });
  expect(await a).toEqual({ id: 1, serverNow: 1000 });
});

it.each(['', 'unreadable'])(
  'preserves usable data without a valid HTTP clock (%s)',
  async (date) => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(Response.json({ title: 'ok' }, { headers: date ? { Date: date } : {} })),
    );
    const decode = vi.fn().mockReturnValue({ title: 'ok' });
    expect(await readSnapshot('/api/page', decode, {})).toEqual({ title: 'ok' });
    expect(decode).toHaveBeenCalledWith({ title: 'ok' });
  },
);

it.each([null, false, -1, '123', 2.5, 253_402_300_800, 2_000_000_000])(
  'ignores an unusable refresh hint without losing the rows (%s)',
  async (refresh_at) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ refresh_at, data: [4] })));
    const page = await readSnapshot('/api/page', () => ({ data: [4] }), {});
    expect(page.data).toEqual([4]);
    expect(page.refreshAt).toBe(refresh_at === 2_000_000_000 ? refresh_at : undefined);
  },
);
