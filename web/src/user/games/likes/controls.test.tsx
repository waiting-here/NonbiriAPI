import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import rawCatalog from '../../../../../internal/game/likes/catalog/quick.json';
import wire from './testdata/authority.json';
import { likesCatalog } from './catalog';
import { likesView } from './normalize';
import { PlanEditor } from './PlanEditor';
import { Arena } from './Arena';
import { ResourceMeter } from './ResourceMeter';
import { planControls } from './planControls';
import type { DuelState } from '../common/duel/types';
import type { LikesEvent, LikesView, Presentation, Status } from './types';

vi.mock('../common/duel/copy', async () => {
  const actual = await vi.importActual<typeof import('../common/duel/copy')>('../common/duel/copy');
  const { testDuelText } = await import('../common/duel/copy.test-support');
  return { ...actual, useDuelText: () => testDuelText(actual.duelCopyKeys, 'en') };
});
vi.mock('./Glossary', () => ({ SkillCost: () => null }));

const config = structuredClone(rawCatalog) as unknown as Record<string, unknown>;
const parameters = config.parameters as Record<string, number>;
delete parameters.POINT_TICKET;
delete parameters.FOLLOWUP_CAP;
config.paramMeta = (config.paramMeta as { id: string }[]).filter(
  (p) => !['POINT_TICKET', 'FOLLOWUP_CAP'].includes(p.id),
);
const mode = {
  rules_version: 1,
  design_version: '0.20.0',
  schema_version: 17,
  content_hash: 'a'.repeat(64),
  config,
};
const catalog = likesCatalog({
  rules_version: 1,
  design_version: '0.20.0',
  schema_version: 17,
  content_hash: 'a'.repeat(64),
  modes: { quick: mode, standard: { ...mode, config: { ...config, mode: 'standard' } } },
}).modes.quick;
function stateFixture(): DuelState<LikesView, Presentation, LikesEvent[]> {
  return {
    id: 'lik_' + 'A'.repeat(22),
    game: 'likes',
    mode: 'quick',
    contentHash: 'a'.repeat(64),
    revision: '1',
    phaseSeq: '1',
    phase: 'plan',
    round: 1,
    deadline: 120,
    serverNow: 100,
    you: 0,
    locked: [false, false],
    ticket: '0',
    rates: { platform: 0, welfare: 0, thursday: 0 },
    payment: { general: '0', game: '0' },
    profiles: [{ kind: 'anonymous' }, { kind: 'anonymous' }],
    view: likesView(wire.initial),
    resolution: null,
    roundStart: null,
  };
}
function stun(key: string): Status {
  return {
    key,
    kind: 'STUN',
    name: key,
    positive: false,
    p: 0,
    q: 0,
    remaining: 1,
    layers: 0,
    buffId: key,
    activeFrom: 1,
  };
}
describe('resource and casting controls', () => {
  it('shows inaccessible capacity and preserved balance inside the burst bar', () => {
    const { container } = render(
      <ResourceMeter
        label="Burst"
        from={300}
        to={220}
        cap={400}
        lockedCap={180}
        lockedBalance={80}
        reduced
      />,
    );
    expect(
      screen.getByText('Usable capacity 220 K · Locked capacity 180 K (balance 80 K)'),
    ).toBeInTheDocument();
    expect(container.querySelector('.likes-meter-locked')).toHaveStyle({ width: '45%' });
    const locked = container.querySelector<HTMLElement>('.likes-meter-locked-balance')!;
    expect(locked).toHaveStyle({ width: '20%' });
    expect(Number.parseFloat(locked.style.left)).toBeCloseTo(55);
    expect(screen.getByRole('meter')).toHaveAttribute('aria-valuenow', '220');
  });
  it('groups subscription and image quota while keeping uncapped balances outside', () => {
    const state = stateFixture();
    render(
      <Arena
        catalog={catalog}
        view={state.view}
        profiles={state.profiles}
        you={0}
        round={1}
        locked={[false, false]}
        resolution={null}
        roundStart={null}
        now={100}
        reduced
        onInspect={vi.fn()}
      />,
    );
    const subscriptions = screen.getAllByRole('group', { name: 'SUBSCRIPTION USAGE' });
    expect(subscriptions).toHaveLength(2);
    for (const group of subscriptions) {
      expect(within(group).getByRole('meter', { name: 'Subscription burst' })).toBeInTheDocument();
      expect(within(group).getByRole('meter', { name: 'Subscription total' })).toBeInTheDocument();
      expect(within(group).queryByText('API reserve')).not.toBeInTheDocument();
      expect(within(group).queryByText('Gold')).not.toBeInTheDocument();
    }
    expect(
      within(subscriptions[0]).getByRole('meter', { name: 'Image quota' }),
    ).toBeInTheDocument();
    expect(within(subscriptions[1]).queryByText('Image quota')).not.toBeInTheDocument();
    expect(screen.queryByRole('meter', { name: 'API reserve' })).not.toBeInTheDocument();
    expect(screen.queryByRole('meter', { name: 'Gold' })).not.toBeInTheDocument();
  });
  it('animates uncapped values without presenting a capacity bar', () => {
    const { rerender } = render(
      <ResourceMeter label="API reserve" from={100} to={200} progress={0.2} />,
    );
    const first = screen.getByLabelText('API reserve: 200').textContent;
    expect(screen.queryByRole('meter')).not.toBeInTheDocument();
    expect(screen.getByText('+100')).toBeInTheDocument();
    rerender(<ResourceMeter label="API reserve" from={100} to={200} progress={0.7} />);
    expect(screen.getByLabelText('API reserve: 200').textContent).not.toBe(first);
    rerender(<ResourceMeter label="Gold" from={100} to={20} progress={0.2} reduced />);
    expect(screen.queryByRole('meter')).not.toBeInTheDocument();
    expect(screen.getByText('100 → 20')).toBeInTheDocument();
    expect(screen.getByLabelText('Gold: 20').textContent).toBe('20');
    rerender(<ResourceMeter label="Subscription" from={100} to={200} cap={400} />);
    expect(screen.getByRole('meter')).toHaveAttribute('aria-valuemax', '400');
  });
  it('requires a main skill and never offers an independent skip button normally', () => {
    const state = stateFixture(),
      onLock = vi.fn();
    render(
      <PlanEditor
        catalog={catalog}
        state={state}
        blocked={false}
        onLock={onLock}
        onInspect={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: 'Lock in plan' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: /Skip/ })).not.toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', {
        name: new RegExp(
          catalog.skills.find((s) => s.id === state.view.players[0].loadout![0])!.name + 'Basic',
        ),
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Lock in plan' }));
    expect(onLock.mock.calls[0][0].main).not.toBeNull();
  });
  it('uses one skip action while stunned, then requires a cast after cleansing', () => {
    const state = stateFixture(),
      onLock = vi.fn();
    state.view.players[0].stunned = true;
    state.view.players[0].effects = [stun('stun-a')];
    render(
      <PlanEditor
        catalog={catalog}
        state={state}
        blocked={false}
        onLock={onLock}
        onInspect={vi.fn()}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Lock in plan' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Skip casting' }));
    expect(onLock).toHaveBeenCalledWith({ purchases: [], main: null, extra: [] });
    fireEvent.click(screen.getByRole('button', { name: /^Shop/ }));
    const card = screen.getByText('Cleansing item').parentElement!;
    fireEvent.click(card.querySelector('button')!);
    expect(screen.queryByRole('button', { name: 'Skip casting' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Lock in plan' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Skills' }));
    fireEvent.click(
      screen.getByRole('button', {
        name: new RegExp(
          catalog.skills.find((s) => s.id === state.view.players[0].loadout![0])!.name + 'Basic',
        ),
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Lock in plan' }));
    expect(onLock.mock.calls[1][0].main).not.toBeNull();
    expect(onLock.mock.calls[1][0].purchases).toEqual([{ item: 'cleanse', target: 'stun-a' }]);
  });
  it('charges discounted shopping and both skill slots without blocking legal overloads', () => {
    const state = stateFixture();
    const p = state.view.players[0];
    p.harness = 'H06';
    p.gold = 29;
    p.loadout = ['GEM61', 'PUB42', 'GPT41'];
    p.used = { GEM61: 1, GPT41: 2 };
    state.view.energy = 0;
    const { container } = render(
      <PlanEditor
        catalog={catalog}
        state={state}
        blocked={false}
        onLock={vi.fn()}
        onInspect={vi.fn()}
      />,
    );
    const cast = (id: string) =>
      fireEvent.click(container.querySelector('[data-guide="cast:' + id + '"]')!);
    const lock = screen.getByRole('button', { name: 'Lock in plan' });
    fireEvent.click(screen.getByRole('button', { name: /^Shop/ }));
    const upgrade = container.querySelector('[data-guide="buy:sub"]')!;
    expect(upgrade.parentElement).toHaveTextContent('10 Gold');
    fireEvent.click(upgrade);
    fireEvent.click(screen.getByRole('button', { name: 'Skills' }));
    cast('PUB42');
    expect(lock).toBeDisabled();
    cast('GEM61');
    expect(lock).toBeEnabled();
    expect(container.querySelector('option[value="GEM61"]')).toBeDisabled();
    expect(container.querySelector('option[value="GPT41"]')).toBeDisabled();
    const extra = container.querySelector('.likes-extra select')!;
    fireEvent.change(extra, { target: { value: 'PUB42' } });
    expect(lock).toBeDisabled();
    p.gold = 30;
    fireEvent.change(extra, { target: { value: '' } });
    fireEvent.change(extra, { target: { value: 'PUB42' } });
    expect(lock).toBeEnabled();
  });

  it('distinguishes a subscription ban from a legal image shortage and accounts for a shop cleanse', () => {
    const state = stateFixture();
    const player = state.view.players[0];
    player.loadout = ['GPT22', 'PUB02'];
    player.gold = 100;
    player.effects = [{ ...stun('ban'), kind: 'SUBSCRIPTION_BAN' }];
    const { container } = render(
      <PlanEditor
        catalog={catalog}
        state={state}
        blocked={false}
        onLock={vi.fn()}
        onInspect={vi.fn()}
      />,
    );
    const lock = screen.getByRole('button', { name: 'Lock in plan' });
    fireEvent.click(container.querySelector('[data-guide="cast:PUB02"]')!);
    expect(screen.getByText(/Subscription-only skills/)).toBeVisible();
    expect(lock).toBeEnabled();
    fireEvent.click(container.querySelector('[data-guide="cast:GPT22"]')!);
    expect(screen.getByText(/blocks image quota/)).toBeVisible();
    expect(lock).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /^Shop/ }));
    fireEvent.click(container.querySelector('[data-guide="buy:cleanse"]')!);
    expect(lock).toBeEnabled();
    expect(screen.queryByText(/blocks image quota/)).toBeNull();
  });

  it('uses the post-shopping targets without removing a matching opponent key', () => {
    const state = stateFixture();
    const p = state.view.players[0];
    p.loadout = ['GLM41'];
    p.gold = 100;
    p.effects = [stun('target')];
    state.view.players[1].effects = [{ ...stun('target'), positive: true }];
    const onLock = vi.fn();
    const { container } = render(
      <PlanEditor
        catalog={catalog}
        state={state}
        blocked={false}
        onLock={onLock}
        onInspect={vi.fn()}
      />,
    );
    fireEvent.click(container.querySelector('[data-guide="cast:GLM41"]')!);
    const target = screen.getByRole('checkbox', { name: 'target' });
    fireEvent.click(target);
    fireEvent.click(screen.getByRole('button', { name: /^Shop/ }));
    fireEvent.click(container.querySelector('[data-guide="buy:cleanse"]')!);
    fireEvent.click(screen.getByRole('button', { name: 'Skills' }));
    expect(screen.queryByRole('checkbox')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Lock in plan' }));
    expect(onLock.mock.calls[0][0].main.targets).toEqual([]);
    fireEvent.change(
      container.querySelector('.likes-choice-options select:last-of-type option[value="opponent"]')!
        .parentElement!,
      { target: { value: 'opponent' } },
    );
    fireEvent.click(screen.getByRole('checkbox', { name: 'target' }));
    fireEvent.click(screen.getByRole('button', { name: 'Lock in plan' }));
    expect(onLock.mock.calls[1][0].main.targets).toEqual(['target']);
  });

  it('handles multiple stuns, unrelated cleansing, and insufficient shopping gold', () => {
    const p = stateFixture().view.players[0];
    p.stunned = true;
    p.effects = [stun('a'), stun('b')];
    const plan = { purchases: [{ item: 'cleanse' as const, target: 'a' }], main: null, extra: [] };
    expect(planControls(catalog, p, 1, plan).skipCasting).toBe(true);
    p.effects = [stun('a')];
    expect(planControls(catalog, p, 1, plan).skipCasting).toBe(false);
    p.gold = 0;
    expect(planControls(catalog, p, 1, plan)).toEqual({ affordable: false, skipCasting: true });
    p.gold = 1000;
    plan.purchases[0].target = 'unrelated';
    expect(planControls(catalog, p, 1, plan).skipCasting).toBe(true);
  });
});
