import { useQuery } from '@tanstack/react-query';
import { ApiError } from '@shared/query/http';
import { gameRequest } from '../common/request';
import {
  normalizeLinkLinkCurrent,
  normalizeLinkLinkLease,
  normalizeLinkLinkMatch,
  normalizeLinkLinkState,
  normalizeLinkLinkSummary,
  normalizeLinkLinkHint,
  normalizeLinkLinkLeaderboard,
  shouldApplyLinkLinkReplacement,
} from './normalize';
import type {
  LinkLinkCurrent,
  LinkLinkMatchIntent,
  LinkLinkState,
  LinkLinkSummary,
  LinkLinkMatchResult,
  LinkLinkHintIntent,
  LinkLinkHintResult,
} from './types';
import type { LinkLinkSpec } from '../common/types';

export const linkLinkKeys = {
  current: ['user', 'games', 'linklink', 'current', 'beta1'] as const,
  leaderboard: (spec: LinkLinkSpec, days: 7 | 30) =>
    ['user', 'games', 'linklink', 'leaderboard', spec, days] as const,
};

export async function readLinkLinkCurrent(signal?: AbortSignal): Promise<LinkLinkCurrent> {
  return normalizeLinkLinkCurrent(
    (await gameRequest<unknown>('/api/games/linklink/session', { signal, expectedStatuses: [200] }))
      .data,
  );
}
export async function startLinkLink(
  spec: LinkLinkSpec,
  idempotencyKey: string,
): Promise<LinkLinkState> {
  const response = await gameRequest<unknown>('/api/games/linklink/sessions', {
    method: 'POST',
    json: { spec },
    idempotencyKey,
    expectedStatuses: [200, 201],
  });
  const state = normalizeLinkLinkState(response.data);
  if (response.status === 201 && state.spec !== spec)
    throw new ApiError(
      'invalid_response',
      'The server started a different LinkLink board.',
      response.status,
    );
  return state;
}
export async function matchLinkLink(intent: LinkLinkMatchIntent): Promise<LinkLinkMatchResult> {
  const response = await gameRequest<unknown>(
    `/api/games/linklink/sessions/${encodeURIComponent(intent.sessionID)}/matches`,
    {
      method: 'POST',
      idempotencyKey: intent.idempotencyKey,
      expectedStatuses: [200],
      json: {
        expected_revision: intent.expectedRevision,
        first: intent.first,
        second: intent.second,
        include_path: true,
      },
    },
  );
  return normalizeLinkLinkMatch(response.data, intent);
}
export async function abandonLinkLink(
  sessionID: string,
  revision: string,
  idempotencyKey: string,
): Promise<LinkLinkSummary> {
  const result = normalizeLinkLinkSummary(
    (
      await gameRequest<unknown>(
        `/api/games/linklink/sessions/${encodeURIComponent(sessionID)}/abandon`,
        {
          method: 'POST',
          idempotencyKey,
          expectedStatuses: [200],
          json: { expected_revision: revision, confirmation: true },
        },
      )
    ).data,
  );
  if (result.sessionID !== sessionID || result.terminalReason !== 'abandoned')
    throw new ApiError(
      'invalid_response',
      'The server returned a different LinkLink terminal state.',
      200,
    );
  return result;
}
export async function renewLinkLinkLease(
  sessionID: string,
  leaseID: string,
  signal: AbortSignal,
): Promise<number> {
  return normalizeLinkLinkLease(
    (
      await gameRequest<unknown>(
        `/api/games/linklink/sessions/${encodeURIComponent(sessionID)}/lease`,
        {
          method: 'POST',
          signal,
          json: { lease_id: leaseID },
          expectedStatuses: [200],
        },
      )
    ).data,
  );
}
export function useLinkLinkCurrent(enabled: boolean) {
  return useQuery<LinkLinkCurrent>({
    queryKey: linkLinkKeys.current,
    // On re-entry, another device may already have finished and started a new board.
    gcTime: 0,
    queryFn: ({ signal }) => readLinkLinkCurrent(signal),
    enabled,
    staleTime: 0,
    retry: false,
    structuralSharing: (current, next) => {
      const cached = current as LinkLinkCurrent | undefined;
      const replacement = next as LinkLinkCurrent;
      return shouldApplyLinkLinkReplacement(cached, replacement) ? replacement : cached;
    },
  });
}

export async function hintLinkLink(intent: LinkLinkHintIntent): Promise<LinkLinkHintResult> {
  const response = await gameRequest<unknown>(
    `/api/games/linklink/sessions/${encodeURIComponent(intent.sessionID)}/hint`,
    {
      method: 'POST',
      idempotencyKey: intent.idempotencyKey,
      expectedStatuses: [200],
      json: { expected_revision: intent.expectedRevision },
    },
  );
  return normalizeLinkLinkHint(response.data, intent);
}
export function useLinkLinkLeaderboard(spec: LinkLinkSpec, days: 7 | 30) {
  return useQuery({
    queryKey: linkLinkKeys.leaderboard(spec, days),
    queryFn: async ({ signal }) => {
      const response = await gameRequest<unknown>(
        `/api/games/linklink/leaderboard?spec=${spec}&window=${days}d`,
        { signal, expectedStatuses: [200] },
      );
      return normalizeLinkLinkLeaderboard(response.data, spec, days);
    },
    staleTime: 0,
    retry: false,
  });
}
