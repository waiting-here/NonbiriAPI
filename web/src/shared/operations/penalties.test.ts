import { describe, expect, it } from 'vitest';
import {
  evidencePage,
  penalty,
  penaltyAction,
  penaltyPage,
} from '../../../test/fixtures/penalties';
import {
  normalizePenaltyDetail,
  normalizePenaltyEvidence,
  normalizePenaltyList,
} from './penalties';
import { readLoginRestrictions } from './restrictions';

describe('penalty boundary', () => {
  it('preserves server pagination and rejects malformed penalty projections', () => {
    const value = { ...penaltyPage([penalty]), legacy_details_unavailable: false };
    expect(normalizePenaltyList(value, '1', 20).data[0].id).toBe(penalty.id);
    expect(
      normalizePenaltyList(
        { ...value, pagination: { ...value.pagination, total_items: '2' } },
        '1',
        20,
      ).pagination.total_items,
    ).toBe('2');
    expect(normalizePenaltyList({ ...value, data: [{ ...penalty, rules: {} }] }, '1', 20)).toEqual(
      normalizePenaltyList(value, '1', 20),
    );
    expect(
      normalizePenaltyList({ ...value, data: [{ ...penalty, state: 'appealed' }] }, '1', 20).data[0]
        .state,
    ).toBe('appealed');
    expect(
      normalizePenaltyList({ ...value, data: [{ ...penalty, state: 'active' }] }, '1', 20).data[0]
        .state,
    ).toBe('active');
    expect(
      normalizePenaltyDetail({ case: penalty, actions: penaltyPage([penaltyAction]) }, '1', 20)
        .actions.data[0].request_log_available,
    ).toBe(false);
  });
  it('requires complete frozen evidence and bounded unique members', () => {
    const value = evidencePage();
    expect(normalizePenaltyEvidence(value, '1', 20).members.data).toHaveLength(20);
    expect(normalizePenaltyEvidence(evidencePage('2'), '2', 20).members.data).toHaveLength(1);
    expect(normalizePenaltyEvidence({ ...value, rules: { version: 1 } }, '1', 20)).toMatchObject({
      partialRules: true,
      rules: { version: 1 },
      members: { data: value.members.data },
    });
    expect(
      normalizePenaltyEvidence(
        { ...value, statistics: { ...value.statistics, raw_body: 'secret' } },
        '1',
        20,
      ),
    ).toEqual(normalizePenaltyEvidence(value, '1', 20));
    expect(() =>
      normalizePenaltyEvidence(
        { ...value, members: { ...value.members, data: Array(20).fill(value.members.data[0]) } },
        '1',
        20,
      ),
    ).toThrow();
  });
  it('accepts only a safe bounded verified-login display projection', () => {
    const safe = {
      kind: 'ban',
      reason_code: 'charity_rpm',
      reason: 'Access restricted.',
      started_at: 1,
      ends_at: 10,
    };
    const fragment = (value: unknown) =>
      '#restrictions=' +
      btoa(JSON.stringify(value)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
    expect(readLoginRestrictions(fragment([safe]))).toEqual([safe]);
    for (const value of [
      [{ ...safe, threshold: 10 }],
      [{ ...safe, user_id: '7' }],
      [safe, safe],
      [{ ...safe, ends_at: 0 }],
      [{ ...safe, kind: 'admin' }],
    ])
      expect(readLoginRestrictions(fragment(value))).toEqual([]);
    expect(readLoginRestrictions('#restrictions=' + 'A'.repeat(6001))).toEqual([]);
    expect(readLoginRestrictions('#user_id=7')).toEqual([]);
  });
});

it('reads redemption penalties and preserves the original fields of historical rule snapshots', () => {
  const older = evidencePage();
  expect(normalizePenaltyEvidence(older, '1', 20).rules).toEqual(older.rules);
  const newer = {
    ...older,
    rules: {
      ...older.rules,
      version: 2,
      redemption_ban_threshold: 5,
      redemption_ban_window_seconds: 86400,
      redemption_ban_duration_seconds: 86400,
    },
    statistics: { ...older.statistics, rule: 'redemption_window', threshold: 5, count: 5 },
    members: {
      ...older.members,
      data: older.members.data.map((member) => ({ ...member, violation_kind: 'redemption_code' })),
    },
  };
  expect(normalizePenaltyEvidence(newer, '1', 20)).toEqual(newer);
  expect(
    normalizePenaltyDetail(
      {
        case: { ...penalty, reason_code: 'redemption_code' },
        actions: penaltyPage([{ ...penaltyAction, reason_code: 'redemption_code' }]),
      },
      '1',
      20,
    ).case.reason_code,
  ).toBe('redemption_code');
  const { redemption_ban_threshold: omitted, ...incomplete } = newer.rules;
  expect(omitted).toBe(5);
  expect(normalizePenaltyEvidence({ ...newer, rules: incomplete }, '1', 20)).toMatchObject({
    partialRules: true,
    rules: incomplete,
  });
  const future = {
    ...newer,
    rules: { ...newer.rules, version: 3 },
    statistics: { ...newer.statistics, rule: 'future_window' },
    members: {
      ...newer.members,
      data: newer.members.data.map((member) => ({ ...member, violation_kind: 'future' })),
    },
  };
  expect(normalizePenaltyEvidence(future, '1', 20)).toEqual({ ...future, partialRules: true });
  const extendedRules = { ...newer.rules, version: 1 };
  expect(normalizePenaltyEvidence({ ...newer, rules: extendedRules }, '1', 20).rules).toEqual(
    extendedRules,
  );
});
