import { beforeEach, expect, it, vi } from 'vitest';
import { attendanceAssets, attendancePage, attendancePeriod } from '../../../test/unit/attendance';
import { apiFetch } from '@shared/query/http';
import { getAssets } from '../rewards/api';
import { responseOutcomeUnknown } from '../operations/api';
import { listAttendance, saveAttendance, signIn } from './api';

vi.mock('@shared/query/http', async (load) => ({
  ...(await load<typeof import('@shared/query/http')>()),
  apiFetch: vi.fn(),
}));
const reply = vi.mocked(apiFetch);
const user = { account: '7' };
const invalid = { code: 'invalid_response' };

beforeEach(() => {
  reply.mockReset();
});

it.each(['admin', user] as const)(
  'keeps unused extensions and optional fields independent for %o',
  async (viewer) => {
    const period = attendancePeriod({
      title: 'Day\tseven',
      description: 'Two lines.\nMore details.',
      can_sign_in: false,
      available: false,
      tiers: [{ days: 7, awarded: true, rewards: [{ asset: 'future', quantity: '2.500' }] }],
    });
    const page = { ...attendancePage([period]), available: false };
    reply.mockResolvedValueOnce({ ...page, more: true, items: [{ ...period, format: 'next' }] });
    await expect(listAttendance(viewer, '1', 20)).resolves.toEqual(page);
    reply.mockResolvedValueOnce(attendancePage([]));
    await expect(listAttendance(viewer, '1', 20)).resolves.toEqual(attendancePage([]));
    reply.mockResolvedValueOnce([]);
    await expect(getAssets(viewer)).resolves.toEqual([]);
    const extra = { ...attendanceAssets[0], id: 'future:asset', group: 'more' };
    reply.mockResolvedValueOnce([{ ...extra, more: true }]);
    await expect(getAssets(viewer)).resolves.toEqual([extra]);
  },
);

const period = attendancePeriod();
const tier = period.tiers[0];
const page = attendancePage();
it.each([
  ['missing list', {}],
  ['blank body', null],
  ['missing date', { ...page, site_date: undefined }],
  ['invalid date', { ...page, site_date: '2026-02-30' }],
  ['wrong items', { ...page, items: 'one' }],
  ['missing period', { ...page, items: [null] }],
  ['missing sign-in date', { ...page, items: [{ ...period, site_date: undefined }] }],
  ['invalid eligibility', { ...page, items: [{ ...period, can_sign_in: 'false' }] }],
  ['missing milestones', { ...page, items: [{ ...period, tiers: undefined }] }],
  ['missing rewards', { ...page, items: [{ ...period, tiers: [{}] }] }],
  [
    'missing quantity',
    { ...page, items: [{ ...period, tiers: [{ ...tier, rewards: [{ asset: 'game' }] }] }] },
  ],
  [
    'invalid grant',
    {
      ...page,
      items: [{ ...period, tiers: [{ ...tier, results: [{ ...tier.rewards[0], granted: {} }] }] }],
    },
  ],
] as const)('rejects unreadable sign-in data before rendering (%s)', async (_, value) => {
  for (const viewer of ['admin', user] as const) {
    reply.mockResolvedValueOnce(value);
    await expect(listAttendance(viewer, '1', 20)).rejects.toMatchObject(invalid);
  }
});

it.each(
  [null, {}, [null], [{}], [{ ...attendanceAssets[0], name: {} }]].map((value) => ({ value })),
)('rejects unreadable reward names in either station ($value)', async ({ value }) => {
  for (const viewer of [user, 'admin'] as const) {
    reply.mockResolvedValueOnce(value);
    await expect(getAssets(viewer)).rejects.toMatchObject(invalid);
  }
});

const receipt = {
  period,
  period_id: period.id,
  site_date: period.site_date,
  already_signed: false,
  signed_at: period.created_at + 3600,
  awards: [
    {
      days: 7,
      awarded_at: period.created_at + 3600,
      results: [
        {
          asset: 'general',
          quantity: '3.000',
          granted: '2.50',
          skipped: '0.50',
          converted: { asset: 'game', quantity: '1' },
        },
      ],
    },
  ],
};

it.each([
  ['another campaign', { period_id: 'other' }],
  ['another day', { site_date: '2026-11-02' }],
  ['other current period', { period: { ...period, id: 'other' } }],
  ['bad current period', { period: { id: period.id } }],
  ['no awards list', { awards: null }],
  ['missing award day', { awards: [{ ...receipt.awards[0], days: undefined }] }],
  ['missing results', { awards: [{ ...receipt.awards[0], results: null }] }],
  [
    'invalid granted amount',
    {
      awards: [
        { ...receipt.awards[0], results: [{ ...receipt.awards[0].results[0], granted: {} }] },
      ],
    },
  ],
  [
    'unreadable conversion',
    {
      awards: [
        { ...receipt.awards[0], results: [{ ...receipt.awards[0].results[0], converted: {} }] },
      ],
    },
  ],
] as const)('keeps a sign-in open for confirmation with %s', async (_, patch) => {
  reply.mockResolvedValueOnce({ ...receipt, ...patch });
  const request = signIn(period.id, period.site_date, 'retry-key', user.account);
  await expect(request).rejects.toMatchObject(invalid);
  await expect(request.catch(responseOutcomeUnknown)).resolves.toBe(true);
});

it('accepts the original receipt with a later view of the same campaign', async () => {
  const saved = {
    ...receipt,
    already_signed: true,
    period: { ...period, site_date: '2026-11-04', signed_today: false },
  };
  reply.mockResolvedValueOnce({ ...saved, extra: 'later' });
  await expect(signIn(period.id, period.site_date, 'retry-key', user.account)).resolves.toEqual(
    saved,
  );
  const [, options] = reply.mock.calls[0];
  expect(options?.json).toEqual({ site_date: '2026-11-03' });
  const headers = new Headers(options?.headers);
  expect(headers.get('Idempotency-Key')).toBe('retry-key');
  expect(headers.get('X-Expected-User-ID')).toBe(user.account);
  reply.mockResolvedValueOnce({ ...receipt, awards: [] });
  await expect(
    signIn(period.id, period.site_date, 'no-award', user.account),
  ).resolves.toMatchObject({ awards: [] });
});

it('checks the saved campaign before clearing an edit, without requiring a specific revision on replay', async () => {
  reply.mockResolvedValueOnce({ ...period, id: 'other' });
  await expect(saveAttendance(period, 'edit', period)).rejects.toMatchObject(invalid);
  reply.mockResolvedValueOnce({ ...period, revision: period.revision + 2 });
  await expect(saveAttendance(period, 'edit', period)).resolves.toMatchObject({ id: period.id });
  reply.mockResolvedValueOnce({});
  await expect(saveAttendance(period, 'create')).rejects.toMatchObject(invalid);
  reply.mockResolvedValueOnce({ ...period, id: 'new' });
  await expect(saveAttendance(period, 'create')).resolves.toMatchObject({ id: 'new' });
});
