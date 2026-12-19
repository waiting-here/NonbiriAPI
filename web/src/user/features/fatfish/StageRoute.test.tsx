import { screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../../test/unit/support';
import type { FatFishNode, FatFishPeriod } from '@shared/fatfish/api';
import { boundaryDelay, routeMap, routeSummary } from './routeMap';
import { Prerequisite, StageRoute } from './StageRoute';

function stage(order: number): FatFishNode {
  return {
    order,
    id: 'ffn_' + order,
    period_id: 'ffp_first',
    title: 'Pond ' + (order + 1),
    map_x: 200,
    map_y: 200,
    hidden: false,
    eligible: order < 4,
    progress: {
      unlocked: order === 1 || order === 2,
      passed: order === 1,
      best_stars: order === 1 ? 2 : 0,
      best_score_units: '0',
      best_at_ms: null,
    },
  };
}
it('separates all 128 coincident targets, centers a single node and limits dense edges', () => {
  const nodes = Array.from({ length: 128 }, (_, index) => stage(index));
  expect(routeMap([nodes[0]]).points[0]).toMatchObject({ x: 50, y: 50 });
  for (const n of nodes)
    n.condition_hint = {
      kind: 'all',
      met: false,
      children: nodes.slice(0, 2).map((node) => ({ kind: 'passed', node_id: node.id, met: false })),
    };
  const layout = routeMap(nodes, nodes[5]);
  expect(new Set(layout.points.map((p) => p.x + ',' + p.y)).size).toBe(128);
  expect(
    layout.points.every((point) => point.x > 0 && point.x < 100 && point.y > 0 && point.y < 100),
  ).toBe(true);
  expect(layout.focused).toBe(true);
  expect(layout.edges.map((e) => e.from.node.title)).toEqual(['Pond 1', 'Pond 2']);
  expect(nodes.every((node) => node.map_x === 200 && node.map_y === 200)).toBe(true);
  expect(routeSummary(nodes).next?.title).toBe('Pond 3');
});
it('keeps a tall path compact and limits a hub to the prerequisites of the chosen stage', () => {
  const nodes = Array.from({ length: 128 }, (_, index) => ({
    ...stage(index),
    map_x: (index % 5) * 152,
    map_y: Math.floor(index / 5) * 112,
    condition_hint:
      index === 0 ? undefined : { kind: 'passed' as const, node_id: 'ffn_0', met: false },
  }));
  const map = routeMap(nodes, nodes[93]);
  expect(map.columns).toBe(5);
  expect(map.rows).toBe(26);
  expect(map.focused).toBe(true);
  expect(map.edges.map(({ from, to }) => [from.node.id, to.node.id])).toEqual([
    ['ffn_0', 'ffn_93'],
  ]);
  expect(routeMap(nodes, nodes[0]).edges).toEqual([]);
});
it('numbers the period in display order through ties, gaps, searches and duplicate names', async () => {
  const nodes = Array.from({ length: 10 }, (_, index) => ({
    ...stage(index),
    order: index < 3 ? 0 : 127,
    title: index === 0 || index === 8 ? 'Harbor' : 'Pond ' + (index + 1),
  }));
  const view = await renderWithProviders(
    <StageRoute nodes={nodes} selected={nodes[8]} onChoose={vi.fn()} canEnter />,
    { station: 'user', role: 'user' },
  );
  expect(screen.getByRole('button', { name: '9. Harbor' })).toHaveTextContent('9');
  await view.user.type(screen.getByRole('searchbox'), 'harbor');
  const choices = within(screen.getByRole('list')).getAllByRole('button');
  expect(choices).toHaveLength(2);
  expect(choices[0]).toHaveTextContent('1Harbor');
  expect(choices[1]).toHaveTextContent('9Harbor');
});
it('describes different thresholds, links only visible stages and hides masked references', async () => {
  const onChoose = vi.fn();
  const hidden = { ...stage(3), title: undefined, hidden: true, eligible: false };
  const nodes = [stage(0), stage(1), stage(2), hidden];
  const view = await renderWithProviders(
    <Prerequisite
      summary={routeSummary(nodes)}
      onChoose={onChoose}
      hint={{
        kind: 'all',
        met: false,
        children: [
          { kind: 'passed_count', min: 3, met: false },
          { kind: 'total_stars', min: 4, met: false },
          { kind: 'passed_count', met: true },
          {
            kind: 'any',
            met: true,
            children: [
              { kind: 'stars', node_id: 'ffn_1', min: 2, met: true },
              { kind: 'passed', node_id: 'ffn_3', met: false },
            ],
          },
          { kind: 'hidden', node_id: 'ffn_secret', min: 99, met: false },
        ],
      }}
    />,
    { station: 'user', role: 'user' },
  );
  expect(screen.getByText('Clear 3 distinct stages')).toBeVisible();
  expect(screen.getByText('Clear 0 distinct stages')).toBeVisible();
  expect(screen.getByText('Earn a total of 4 stars')).toBeVisible();
  expect(screen.getByText('Currently 1 / 3')).toBeVisible();
  expect(screen.getByText('Currently 2 / 4')).toBeVisible();
  expect(screen.getAllByText('Complete a hidden prerequisite')).toHaveLength(2);
  expect(view.container).not.toHaveTextContent(/ffn_|99|Pond 4/);
  await view.user.click(screen.getByRole('button', { name: 'Pond 2' }));
  expect(onChoose).toHaveBeenCalledWith('ffn_1');
});
it('can recover from a search matching no stage without changing the selected stage', async () => {
  const nodes = Array.from({ length: 12 }, (_, index) => stage(index));
  const view = await renderWithProviders(
    <StageRoute nodes={nodes} selected={nodes[1]} onChoose={vi.fn()} canEnter />,
    { station: 'user', role: 'user' },
  );
  const list = screen.getByRole('list');
  await view.user.type(screen.getByRole('searchbox'), 'not in this list');
  expect(screen.getByText('No matching stages.')).toBeVisible();
  expect(within(list).queryAllByRole('button')).toHaveLength(0);
  await view.user.click(screen.getByRole('button', { name: 'Clear search' }));
  expect(within(list).queryAllByRole('button')).toHaveLength(12);
  expect(within(list).getByRole('button', { current: 'step' })).toHaveTextContent('Pond 2');
});
it('uses the next server boundary without consulting device time', () => {
  const info: FatFishPeriod = {
    id: 'p',
    title: 'P',
    description: '',
    state: 'open',
    visible: true,
    paused: false,
    past_public: false,
    starts_at: 0,
    ends_at: 200,
    revision: '1',
    leaderboard_final: false,
    entry: { state: 'scheduled', starts_at: 100, ends_at: 120, server_now_ms: 96000 },
  };
  expect(boundaryDelay([info])).toBe(4100);
  expect(
    boundaryDelay([{ ...info, entry: { ...info.entry, state: 'open', server_now_ms: 103000 } }]),
  ).toBe(17100);
  expect(boundaryDelay([{ ...info, entry: { ...info.entry, state: 'ended' } }])).toBe(false);
});
