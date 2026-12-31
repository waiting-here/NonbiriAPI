import { beforeEach, expect, it, vi } from 'vitest';
import { attendanceAssets, attendancePage, attendancePeriod } from '../../../test/unit/attendance';
import { apiFetch } from '@shared/query/http';
import { getAssets } from '../rewards/api';
import { listAttendance } from './api';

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
