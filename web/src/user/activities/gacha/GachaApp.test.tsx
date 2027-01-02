import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { GachaApp } from './GachaApp';
import { ApiError } from '@shared/query/http';
import { Shop } from './Shop';
import { themes } from './catalog';
import { ArtworkPolicyProvider } from '@shared/artwork/policy';
import { formatDateTime } from '@shared/utils/datetime';
import { gachaSnapshot } from '../../../../test/fixtures/gacha';
import type { GachaPort, HistoryPage, Outcome, Snapshot } from './types';

function snapshot(): Snapshot {
  return { ...gachaSnapshot(), visible_themes: themes.map((theme) => theme.id) };
}

it.each([
  ['never offered', ['g'], ['g-chatgpt'], false, 1, 5],
  ['previously offered', ['g', 'i'], ['i-chatgpt'], false, 1, 10],
  ['owned limited theme', ['g', 'l'], ['l-chatgpt'], false, 1, 6],
  ['rated artwork hidden', ['g', 's'], ['g-chatgpt', 's-chatgpt'], true, 1, 5],
  ['rated artwork allowed', ['g', 's'], ['g-chatgpt', 's-chatgpt'], false, 2, 7],
] as const)(
  'uses the same collection progress on the home and atlas pages: %s',
  async (name, visibleThemes, owned, disabled, collected, total) => {
    const state = gachaSnapshot();
    state.visible_themes = [...visibleThemes];
    for (const id of owned) state.owned[id] = { at: state.server_time, source: 'draw' };
    const port: GachaPort = {
      scope: 'collection-progress:' + name,
      load: async () => state,
      act: async () => ({ snapshot: state }),
      history: async () => ({ items: [] }),
    };
    const view = render(
      <ArtworkPolicyProvider disabled={disabled}>
        <GachaApp port={port} english />
      </ArtworkPolicyProvider>,
    );
    const open = await screen.findByRole('button', { name: /Open your collection/ });
    expect(within(open).getByText(`${collected} / ${total}`, { exact: true })).toBeVisible();
    fireEvent.click(open);
    expect(view.container.querySelector('.gacha-section-heading')).toHaveTextContent(
      `${collected} / ${total} collected`,
    );
  },
);

it.each([false, true])(
  'updates collection progress when artwork policy changes and retains restricted placeholders, English=%s',
  async (english) => {
    const state = gachaSnapshot();
    state.visible_themes = ['g', 's'];
    for (const id of ['g-chatgpt', 's-chatgpt'])
      state.owned[id] = { at: state.server_time, source: 'draw' };
    const port: GachaPort = {
      scope: 'collection-policy:' + english,
      load: async () => state,
      act: async () => ({ snapshot: state }),
      history: async () => ({ items: [] }),
    };
    const tree = (disabled: boolean) => (
      <ArtworkPolicyProvider disabled={disabled}>
        <GachaApp port={port} english={english} />
      </ArtworkPolicyProvider>
    );
    const view = render(tree(false));
    const label = english ? /Open your collection/ : /翻开收藏册/;
    const note = english
      ? 'Restricted cards are not included in collection progress.'
      : '未开放的分级卡牌不计入收藏进度。';
    expect(
      within(await screen.findByRole('button', { name: label })).getByText('2 / 7'),
    ).toBeVisible();
    expect(screen.queryByText(note)).not.toBeInTheDocument();
    view.rerender(tree(true));
    const open = screen.getByRole('button', { name: label });
    expect(within(open).getByText('1 / 5')).toBeVisible();
    expect(screen.getByText(note)).toBeVisible();
    fireEvent.click(open);
    expect(view.container.querySelector('.gacha-collection-progress')).toHaveTextContent('1 / 5');
    expect(view.container.querySelectorAll('.gacha-catalog .gacha-card')).toHaveLength(7);
    expect(view.container.querySelectorAll('.gacha-catalog .nb-artwork-placeholder')).toHaveLength(
      2,
    );
    expect(screen.getByText(note)).toBeVisible();
    view.rerender(tree(false));
    expect(view.container.querySelector('.gacha-collection-progress')).toHaveTextContent('2 / 7');
    expect(screen.queryByText(note)).not.toBeInTheDocument();
    expect(view.container.querySelectorAll('.gacha-catalog .nb-artwork-placeholder')).toHaveLength(
      0,
    );
  },
);

it.each([
  ['-1', '10000', '10000', '10,000 游戏积分 + 0 通用积分', true, false],
  ['10000', '-0.001', '10000', '0 游戏积分 + 10,000 通用积分', true, true],
  ['-1', '-0.001', '10000', '0 游戏积分 + 10,000 通用积分', false, false],
  ['0', '0', '10000', '0 游戏积分 + 10,000 通用积分', false, false],
  ['0.999', '0.001', '1', '0.001 游戏积分 + 0.999 通用积分', true, false],
] as const)(
  'renders wallets %s/%s and previews ticket payment without spending debt',
  async (general, game, price, split, standardAllowed, limitedAllowed) => {
    const state = snapshot();
    state.credits = { general, game };
    state.shop.permanent_price = state.shop.limited_price = price;
    const port: GachaPort = {
      scope: `user:wallet:${general}:${game}`,
      load: async () => state,
      act: async () => ({ snapshot: state }),
      history: async () => ({ items: [] }),
    };
    render(<GachaApp port={port} />);
    fireEvent.click(await screen.findByTitle('兑换常驻抽奖券'));
    const dialog = within(screen.getByRole('dialog', { name: '兑换抽奖券' }));
    fireEvent.change(dialog.getByLabelText('兑换数量'), {
      target: { value: '1' },
    });
    expect(dialog.getByText(/优先消耗游戏积分：/)).toHaveTextContent('优先消耗游戏积分：' + split);
    for (const [name, balance] of [
      ['通用积分余额', general],
      ['游戏积分余额', game],
    ]) {
      if (balance.startsWith('-'))
        expect(dialog.getByText(name).nextElementSibling).toHaveTextContent(balance + ' 积分');
    }
    const standard = dialog.getByRole('button', {
      name: standardAllowed ? '兑换 1 张' : '积分不足',
    });
    if (standardAllowed) expect(standard).toBeEnabled();
    else expect(standard).toBeDisabled();
    fireEvent.click(dialog.getByRole('tab', { name: '限定抽奖券' }));
    expect(dialog.getByText('仅消耗通用积分。')).toBeVisible();
    const limited = dialog.getByRole('button', { name: limitedAllowed ? '兑换 1 张' : '积分不足' });
    if (limitedAllowed) expect(limited).toBeEnabled();
    else expect(limited).toBeDisabled();
  },
);

it('does not replace an invalid ticket quantity on blur or when switching tickets', async () => {
  const state = snapshot();
  state.credits = { game: '10000', general: '10000000' };
  const act = vi.fn<GachaPort['act']>(async () => ({ snapshot: state }));
  render(
    <GachaApp
      port={{
        scope: 'user:ticket-count',
        load: async () => state,
        act,
        history: async () => ({ items: [] }),
      }}
    />,
  );
  fireEvent.click(await screen.findByTitle('兑换常驻抽奖券'));
  const dialog = within(screen.getByRole('dialog', { name: '兑换抽奖券' }));
  const count = () => dialog.getByLabelText('兑换数量');
  for (const value of ['0', '-1', '101', '1e2', '1e', '2.5', '1.0000000000000001', '']) {
    fireEvent.change(count(), { target: { value } });
    fireEvent.blur(count());
    expect(dialog.getByRole('alert')).toHaveTextContent('整数');
    expect(count()).toHaveAttribute('aria-invalid', 'true');
    expect(count()).toHaveValue(value);
    expect(dialog.queryByText('本次花费')).not.toBeInTheDocument();
    expect(dialog.queryByText(/优先消耗游戏积分/)).not.toBeInTheDocument();
    const button = dialog.getByRole('button', { name: '请检查张数' });
    expect(button).toBeDisabled();
    fireEvent.click(button);
  }
  fireEvent.change(count(), { target: { value: '' } });
  fireEvent.paste(count(), { clipboardData: { getData: () => '1\r\n2' } });
  expect(count()).toHaveValue('1 2');
  expect(dialog.getByRole('button', { name: '请检查张数' })).toBeDisabled();
  expect(act.mock.calls.filter(([input]) => input.action === 'buy')).toHaveLength(0);
  fireEvent.change(count(), { target: { value: '2.5' } });
  fireEvent.click(dialog.getByRole('tab', { name: '限定抽奖券' }));
  expect(count()).toHaveValue('2.5');
  expect(dialog.getByRole('button', { name: '请检查张数' })).toBeDisabled();
  fireEvent.change(count(), { target: { value: '0002.00' } });
  fireEvent.blur(count());
  expect(dialog.queryByRole('alert')).not.toBeInTheDocument();
  expect(dialog.getByText('本次花费').nextElementSibling).toHaveTextContent('20,000 积分');
  fireEvent.click(dialog.getByRole('button', { name: '兑换 2 张' }));
  await waitFor(() =>
    expect(act).toHaveBeenCalledWith(
      { action: 'buy', ticket: 'limited', quantity: 2, revision: state.shop.revision },
      expect.any(String),
    ),
  );
});

it('keeps a check-in rejection outside a new exchange', async () => {
  const state = snapshot();
  const act = vi.fn<GachaPort['act']>(async (input) => {
    if (input.action === 'check-in') throw new Error('already-claimed');
    return { snapshot: state };
  });
  render(
    <GachaApp
      port={{
        scope: 'user:check-in-refused',
        load: async () => state,
        act,
        history: async () => ({ items: [] }),
      }}
    />,
  );
  fireEvent.click(await screen.findByRole('button', { name: '签到 · 常驻券 +1' }));
  const reason = '这份奖励已经领取。';
  expect(await screen.findByText(reason)).toBeVisible();
  fireEvent.click(screen.getByTitle('兑换常驻抽奖券'));
  const dialog = within(screen.getByRole('dialog', { name: '兑换抽奖券' }));
  expect(dialog.queryByText(reason)).not.toBeInTheDocument();
  fireEvent.click(dialog.getByRole('button', { name: '关闭' }));
  expect(screen.getByText(reason)).toBeVisible();
  expect(act.mock.calls.map(([input]) => input.action)).toEqual(['enter', 'check-in']);
});

it('clears a rejected exchange on editing or reopening without losing its quantity', async () => {
  const state = snapshot();
  state.credits = { game: '0', general: '10000000' };
  const act = vi.fn<GachaPort['act']>(async (input) => {
    if (input.action === 'buy') throw new Error('credits-insufficient');
    return { snapshot: state };
  });
  render(
    <GachaApp
      port={{
        scope: 'user:exchange-refused',
        load: async () => state,
        act,
        history: async () => ({ items: [] }),
      }}
    />,
  );
  fireEvent.click(await screen.findByTitle('兑换常驻抽奖券'));
  const dialog = within(screen.getByRole('dialog', { name: '兑换抽奖券' }));
  const count = () => dialog.getByLabelText('兑换数量');
  const reason = '可用积分不足，请调整兑换数量。';
  const submit = async (quantity: number) => {
    fireEvent.click(dialog.getByRole('button', { name: `兑换 ${quantity} 张` }));
    expect(await dialog.findByText(reason)).toBeVisible();
    expect(screen.getAllByText(reason)).toHaveLength(1);
  };
  await submit(10);
  fireEvent.change(count(), { target: { value: '3' } });
  expect(dialog.queryByText(reason)).not.toBeInTheDocument();
  await submit(3);
  fireEvent.click(dialog.getByRole('tab', { name: '限定抽奖券' }));
  expect(dialog.queryByText(reason)).not.toBeInTheDocument();
  await submit(3);
  fireEvent.click(dialog.getByRole('button', { name: '关闭' }));
  expect(screen.queryByText(reason)).not.toBeInTheDocument();
  fireEvent.click(screen.getByTitle('兑换限定抽奖券'));
  const reopened = within(screen.getByRole('dialog', { name: '兑换抽奖券' }));
  expect(reopened.getByLabelText('兑换数量')).toHaveValue('3');
  expect(reopened.queryByText(reason)).not.toBeInTheDocument();
  expect(act.mock.calls.map(([input]) => input.action)).toEqual(['enter', 'buy', 'buy', 'buy']);
});

it('requires a fresh price after a rejected exchange without buying on reload', async () => {
  const state = snapshot();
  state.credits = { general: '100000', game: '0' };
  const fresh = structuredClone(state);
  fresh.shop.revision++;
  fresh.shop.permanent_price = '15000';
  const load = vi
    .fn<GachaPort['load']>()
    .mockRejectedValueOnce(new TypeError('offline'))
    .mockRejectedValueOnce(new TypeError('still offline'))
    .mockResolvedValue(fresh);
  const act = vi.fn<GachaPort['act']>(async (input) => {
    if (input.action === 'buy' && input.revision === state.shop.revision)
      throw new Error('price-changed');
    return { snapshot: input.action === 'enter' ? state : fresh };
  });
  render(
    <GachaApp
      port={{ scope: 'user:new-price', load, act, history: async () => ({ items: [] }) }}
    />,
  );
  fireEvent.click(await screen.findByTitle('兑换常驻抽奖券'));
  const dialog = within(screen.getByRole('dialog', { name: '兑换抽奖券' }));
  fireEvent.change(dialog.getByLabelText('兑换数量'), { target: { value: '3' } });
  fireEvent.click(dialog.getByRole('button', { name: '兑换 3 张' }));
  const reload = await dialog.findByRole('button', { name: '刷新价格' });
  expect(dialog.queryByText('本次花费')).not.toBeInTheDocument();
  expect(dialog.queryByRole('button', { name: '兑换 3 张' })).not.toBeInTheDocument();
  fireEvent.click(reload);
  await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(reload).toBeEnabled());
  fireEvent.click(dialog.getByRole('button', { name: '关闭' }));
  fireEvent.click(screen.getByRole('button', { name: '刷新价格' }));
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: '刷新价格' })).not.toBeInTheDocument(),
  );
  expect(load).toHaveBeenCalledTimes(3);
  expect(act).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByTitle('兑换常驻抽奖券'));
  const updated = within(screen.getByRole('dialog', { name: '兑换抽奖券' }));
  expect(updated.getByText(/兑换价格已更新/)).toBeVisible();
  expect(updated.getByLabelText('兑换数量')).toHaveValue('3');
  expect(updated.getByText('本次花费').nextElementSibling).toHaveTextContent('45,000 积分');
  fireEvent.click(updated.getByRole('button', { name: '兑换 3 张' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(act).toHaveBeenCalledTimes(3);
  expect(act).toHaveBeenLastCalledWith(
    { action: 'buy', ticket: 'permanent', quantity: 3, revision: fresh.shop.revision },
    expect.any(String),
  );
});

it('keeps rendering when an authoritative purchase response changes a wallet below zero', async () => {
  const state = snapshot();
  const act = vi.fn<GachaPort['act']>(async (input) => {
    if (input.action === 'buy') {
      state.credits = { general: '-0.001', game: '10000' };
      state.tickets.permanent++;
    }
    return { snapshot: structuredClone(state) };
  });
  render(
    <GachaApp
      port={{
        scope: 'user:purchase-balance',
        load: async () => state,
        act,
        history: async () => ({ items: [] }),
      }}
    />,
  );
  fireEvent.click(await screen.findByTitle('兑换常驻抽奖券'));
  fireEvent.change(screen.getByLabelText('兑换数量'), {
    target: { value: '1' },
  });
  fireEvent.click(screen.getByRole('button', { name: '兑换 1 张' }));
  await waitFor(() =>
    expect(act).toHaveBeenCalledWith(
      { action: 'buy', ticket: 'permanent', quantity: 1, revision: state.shop.revision },
      expect.any(String),
    ),
  );
  fireEvent.click(await screen.findByTitle('兑换限定抽奖券'));
  await waitFor(() =>
    expect(screen.getByText('通用积分余额').nextElementSibling).toHaveTextContent('-0.001 积分'),
  );
  expect(screen.getByRole('button', { name: '积分不足' })).toBeDisabled();
});

it('keeps entry identity through a lost response and language change', async () => {
  const act = vi
    .fn<GachaPort['act']>()
    .mockRejectedValueOnce(new TypeError('response lost'))
    .mockResolvedValue({ snapshot: snapshot() });
  const port: GachaPort = {
    scope: 'user:entry-retry',
    act,
    load: async () => snapshot(),
    history: async () => ({ items: [] }),
  };
  const view = render(<GachaApp port={port} />);
  await screen.findByRole('button', { name: '重试' });
  view.rerender(<GachaApp port={port} english />);
  expect(screen.getByRole('status')).toHaveTextContent('Could not open the activity.');
  expect(act).toHaveBeenCalledTimes(1);
  view.rerender(<GachaApp port={port} />);
  expect(screen.getByRole('status')).toHaveTextContent('暂时无法打开活动');
  fireEvent.click(screen.getByRole('button', { name: '重试' }));
  await screen.findByRole('button', { name: '签到 · 常驻券 +1' });
  expect(act).toHaveBeenCalledTimes(2);
  expect(act.mock.calls[0][1]).toBe(act.mock.calls[1][1]);
  view.rerender(<GachaApp port={port} english />);
  expect(await screen.findByRole('button', { name: /Check in.*standard/i })).toBeEnabled();
  expect(act).toHaveBeenCalledTimes(2);
});

it.each([
  [false, false],
  [true, false],
  [false, true],
  [true, true],
])(
  'explains an upcoming limited pool and respects its time boundaries, English=%s paused=%s',
  async (english, paused) => {
    const state = snapshot();
    const localNow = 1_700_000_000_000;
    state.tickets.limited = 10;
    state.pools.push({
      ...state.pools[0],
      id: 'future',
      name: '未来奖池',
      name_en: 'Future pool',
      kind: 'limited',
      cover: 'i',
      group: 'future',
      featured: ['i-chatgpt'],
      starts_at: state.server_time + 60,
      ends_at: state.server_time + 120,
      paused,
    });
    const action = vi.fn<GachaPort['act']>(async () => ({ snapshot: state }));
    const clock = vi.spyOn(Date, 'now').mockReturnValue(localNow);
    const originalLang = document.documentElement.lang;
    document.documentElement.lang = english ? 'en' : 'zh';
    try {
      render(
        <GachaApp
          port={{
            scope: `upcoming:${english}:${paused}`,
            load: async () => state,
            act: action,
            history: async () => ({ items: [] }),
          }}
          initialPoolId="future"
          english={english}
        />,
      );

      const once = await screen.findByRole('button', {
        name: english ? /Summon once/ : /召唤一次/,
      });
      const ten = screen.getByRole('button', { name: english ? /Summon ten/ : /十次召唤/ });
      const status = english ? 'LIMITED · NOT STARTED' : '限定召唤 · 尚未开始';
      const notice = english
        ? 'Pool not started yet. Summoning unavailable.'
        : '奖池尚未开始，暂不可召唤。';
      expect(screen.getByText(status)).toBeVisible();
      const starts = screen.getByText(english ? 'Starts' : '开始时间');
      expect(starts).toBeVisible();
      expect(starts.textContent).toBe(
        (english ? 'Starts ' : '开始时间 ') + formatDateTime(state.pools[1].starts_at),
      );
      expect(screen.getByText(notice)).toBeVisible();
      expect(once).toBeDisabled();
      expect(ten).toBeDisabled();
      expect(once).toHaveAccessibleDescription(notice);
      expect(ten).toHaveAccessibleDescription(notice);

      clock.mockReturnValue(localNow + 59_000);
      await act(async () => {
        fireEvent.focus(window);
      });
      expect(screen.getByText(status)).toBeVisible();
      expect(ten).toBeDisabled();

      clock.mockReturnValue(localNow + 60_000);
      await act(async () => {
        fireEvent.focus(window);
      });
      expect(screen.queryByText(status)).not.toBeInTheDocument();
      expect(screen.queryByText(notice)).not.toBeInTheDocument();
      const open = english ? 'LIMITED · OPEN NOW' : '限定召唤 · 限时开放';
      if (paused) {
        const reason = english ? 'This pool is paused.' : '奖池已暂停，暂不可召唤。';
        expect(screen.queryByText(open)).not.toBeInTheDocument();
        expect(screen.getByText(english ? 'LIMITED · PAUSED' : '限定召唤 · 已暂停')).toBeVisible();
        expect(screen.getByText(reason)).toBeVisible();
        expect(once).toHaveAccessibleDescription(reason);
        expect(ten).toHaveAccessibleDescription(reason);
        expect(once).toBeDisabled();
        expect(ten).toBeDisabled();
      } else {
        expect(screen.getByText(open)).toBeVisible();
        expect(once).not.toHaveAttribute('aria-describedby');
        expect(ten).not.toHaveAttribute('aria-describedby');
        expect(once).toBeEnabled();
        expect(ten).toBeEnabled();
      }

      clock.mockReturnValue(localNow + 120_000);
      await act(async () => {
        fireEvent.focus(window);
      });
      expect(screen.queryByText(open)).not.toBeInTheDocument();
      expect(screen.getByText(english ? 'LIMITED · ENDED' : '限定召唤 · 已结束')).toBeVisible();
      const ends = screen.getByText(english ? 'Ended' : '结束时间');
      expect(ends).toBeVisible();
      expect(ends.textContent).toBe(
        (english ? 'Ended ' : '结束时间 ') + formatDateTime(state.pools[1].ends_at),
      );
      const ended = english ? 'This pool has ended.' : '奖池已结束，不可召唤。';
      expect(screen.getByText(ended)).toBeVisible();
      expect(once).toHaveAccessibleDescription(ended);
      expect(ten).toHaveAccessibleDescription(ended);
      expect(once).toBeDisabled();
      expect(ten).toBeDisabled();

      fireEvent.click(screen.getByRole('tab', { name: '永续智能' }));
      expect(
        screen.getByText(english ? 'STANDARD · ALWAYS OPEN' : '常驻召唤 · 永久开放'),
      ).toBeVisible();
      expect(screen.queryByText(ended)).not.toBeInTheDocument();
      expect(once).toBeEnabled();
      expect(ten).toBeEnabled();
      expect(action).toHaveBeenCalledTimes(1);
    } finally {
      document.documentElement.lang = originalLang;
      clock.mockRestore();
    }
  },
);

it.each([false, true])(
  'labels every shop card with its actual shard cost, English=%s',
  (english) => {
    const state = snapshot();
    state.pools.push({
      ...state.pools[0],
      id: 'limited',
      kind: 'limited',
      starts_at: state.server_time - 60,
      ends_at: state.server_time + 60,
      featured: ['h-chatgpt', 'j-chatgpt', 'l-chatgpt'],
    });
    const view = render(
      <Shop state={state} english={english} busy={false} act={vi.fn()} inspect={vi.fn()} />,
    );
    const prices = [...view.container.querySelectorAll('.gacha-shop-card__price')].map(
      (node) => node.textContent,
    );
    if (english) {
      expect(prices).toContain('Cost: 30 N shards and 15 R shards');
      expect(prices).toContain('Cost: 10 SR shards');
      expect(prices).toContain('Cost: 3 SSR shards');
      expect(prices).toContain('Cost: 9 SSR shards');
    } else {
      expect(prices).toContain('兑换需要：30 N 碎片 和 15 R 碎片');
      expect(prices).toContain('兑换需要：10 SR 碎片');
      expect(prices).toContain('兑换需要：3 SSR 碎片');
      expect(prices).toContain('兑换需要：9 SSR 碎片');
    }
  },
);
it.each(['standard', 'limited', 'once', 'ten'] as const)(
  'marks only the active pool control while waiting for %s',
  async (kind) => {
    const state = snapshot();
    state.tickets.limited = 10;
    state.pools.push({
      ...state.pools[0],
      id: 'summer',
      name: '夏夜花火',
      kind: 'limited',
      cover: 'i',
      featured: ['i-chatgpt'],
      starts_at: state.server_time - 10,
      ends_at: state.server_time + 60,
    });
    let complete!: (result: Outcome) => void;
    const action = vi.fn<GachaPort['act']>(async (input) => {
      if (input.action === 'enter') return { snapshot: state };
      return new Promise<Outcome>((resolve) => {
        complete = resolve;
      });
    });
    render(
      <GachaApp
        port={{
          scope: 'waiting:' + kind,
          load: async () => state,
          act: action,
          history: async () => ({ items: [] }),
        }}
      />,
    );
    const controls = {
      standard: await screen.findByRole('button', { name: /签到 · 常驻券/ }),
      limited: screen.getByRole('button', { name: /签到 · 限定券/ }),
      once: screen.getByRole('button', { name: /召唤一次/ }),
      ten: screen.getByRole('button', { name: /十次召唤/ }),
    };
    const names = {
      standard: '常驻券 · 领取中…',
      limited: '限定券 · 领取中…',
      once: '单抽中…',
      ten: '十连中…',
    };
    const before = Object.values(controls).map((b) => b.textContent);
    fireEvent.click(controls[kind]);
    Object.entries(controls).forEach(([id, button], i) => {
      expect(button).toBeDisabled();
      if (id === kind) {
        expect(button).toHaveAttribute('aria-busy', 'true');
        expect(button).toHaveTextContent(names[kind]);
      } else {
        expect(button).not.toHaveAttribute('aria-busy', 'true');
        expect(button.textContent).toBe(before[i]);
      }
    });
    fireEvent.click(screen.getByRole('tab', { name: '夏夜花火' }));
    expect(controls.once).toHaveTextContent('召唤一次');
    expect(controls.ten).toHaveTextContent('十次召唤');
    if (kind === 'limited' || kind === 'standard') {
      expect(controls[kind]).toHaveAttribute('aria-busy', 'true');
    }
    fireEvent.click(screen.getByRole('tab', { name: '永续智能' }));
    expect(controls[kind]).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(controls[kind]);
    await act(async () => {
      if (kind === 'once' || kind === 'ten') {
        const draw = drawPage('Standard').items[0];
        draw.items = Array.from({ length: kind === 'ten' ? 10 : 1 }, (_, i) => ({
          ...draw.items[0],
          duplicate: i > 0,
        }));
        complete({ snapshot: state, draw });
      } else {
        complete({ snapshot: state });
      }
    });
    expect(controls[kind]).toBeEnabled();
    expect(controls[kind]).not.toHaveAttribute('aria-busy', 'true');
    expect(action).toHaveBeenCalledTimes(2);
  },
);

it('claims both daily tickets independently', async () => {
  const state = snapshot();
  const port: GachaPort = {
    scope: 'user:both-daily-tickets',
    load: async () => structuredClone(state),
    history: async () => ({ items: [] }),
    act: async (input) => {
      if (input.action === 'check-in') {
        state.checked_in = true;
        state.tickets.permanent++;
      }
      if (input.action === 'limited-check-in') {
        state.limited_checked_in = true;
        state.tickets.limited++;
      }
      return { snapshot: structuredClone(state) };
    },
  };
  render(<GachaApp port={port} />);
  fireEvent.click(await screen.findByRole('button', { name: '签到 · 常驻券 +1' }));
  expect(await screen.findByRole('button', { name: '常驻券已领取' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: '签到 · 限定券 +1' }));
  expect(await screen.findByRole('button', { name: '限定券已领取' })).toBeDisabled();
  expect(state.tickets).toEqual({ permanent: 11, limited: 1 });
});

beforeEach(() => {
  localStorage.setItem(
    'nb.gacha.preferences',
    JSON.stringify({ music: false, sound: false, reduced: true }),
  );
});

it.each(['draw', 'shop', 'reward'])(
  'a single %s acquisition unlocks both replay choices without a mutation',
  async (source) => {
    const state = snapshot();
    state.owned['n-gemini'] = { at: state.server_time, source };
    const act = vi.fn<GachaPort['act']>(async () => ({ snapshot: state }));
    render(
      <GachaApp
        port={{
          scope: 'replay:' + source,
          load: async () => state,
          act,
          history: async () => ({ items: [] }),
        }}
        english
      />,
    );
    fireEvent.click(await screen.findByRole('tab', { name: /^Collection/ }));
    fireEvent.click(screen.getByRole('button', { name: /Across the Mirror Sea · Gemini/ }));
    expect(screen.getByRole('button', { name: 'Replay first encounter' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Replay reunion' })).toBeEnabled();
    const calls = act.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Replay reunion' }));
    expect(await screen.findByText('Reunion memory')).toBeVisible();
    expect(screen.queryByText(/Together again · \+1/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Close replay' }));
    expect(act).toHaveBeenCalledTimes(calls);
  },
);

it('reopens the activity without sending a purchase and only retries the identified exchange', async () => {
  const state = snapshot();
  state.credits = { general: '100000', game: '0' };
  const load = vi
    .fn<GachaPort['load']>()
    .mockRejectedValueOnce(new TypeError('unavailable'))
    .mockResolvedValue(state);
  const buys: { input: unknown; key: string }[] = [];
  const port: GachaPort = {
    scope: 'user:review-exchange',
    load,
    history: async () => ({ items: [] }),
    act: async (input, key) => {
      if (input.action === 'buy') {
        buys.push({ input, key });
        if (buys.length === 1) throw new TypeError('response lost');
      }
      return { snapshot: state };
    },
  };
  const first = render(<GachaApp port={port} />);
  fireEvent.click(await screen.findByTitle('兑换限定抽奖券'));
  const dialog = within(screen.getByRole('dialog', { name: '兑换抽奖券' }));
  fireEvent.change(dialog.getByLabelText('兑换数量'), { target: { value: '3' } });
  fireEvent.click(dialog.getByRole('button', { name: '兑换 3 张' }));
  await dialog.findByRole('button', { name: '重试原操作' });
  expect(dialog.getByText(/3 张限定抽奖券/)).toBeVisible();
  expect(dialog.queryByLabelText('兑换数量')).not.toBeInTheDocument();
  fireEvent.click(dialog.getByRole('button', { name: '关闭' }));
  expect(screen.queryByRole('dialog', { name: '兑换抽奖券' })).not.toBeInTheDocument();
  expect(screen.getByTitle('兑换常驻抽奖券')).toBeDisabled();
  first.unmount();
  const second = render(<GachaApp port={port} english />);
  fireEvent.click(await screen.findByRole('button', { name: 'Reload activity' }));
  const retry = await screen.findByRole('button', { name: 'Retry original action' });
  expect(screen.getByText(/3 limited tickets/)).toBeVisible();
  expect(load).toHaveBeenCalledTimes(2);
  expect(buys).toHaveLength(1);
  fireEvent.click(retry);
  await waitFor(() => expect(screen.getByTitle('Buy standard tickets')).toBeEnabled());
  expect(buys).toHaveLength(2);
  expect(buys[1]).toEqual(buys[0]);
  second.unmount();
});

it.each([true, false])(
  'preserves only unresolved draws on account change (retry: %s)',
  async (retry) => {
    const state = snapshot();
    const keys: string[] = [];
    const port: GachaPort = {
      scope: 'account-change:' + String(retry),
      load: vi.fn(async () => state),
      history: async () => ({ items: [] }),
      act: async (input, key) => {
        if (input.action === 'draw') {
          keys.push(key);
          if (retry && keys.length === 1) throw new Error('lost after sending');
          throw new ApiError('refresh_required', 'Refresh the account', 409);
        }
        return { snapshot: state };
      },
    };
    const stored = 'nb.gacha.pending:' + port.scope;
    render(<GachaApp port={port} />);
    fireEvent.click(await screen.findByRole('button', { name: /十次召唤/ }));
    if (retry) fireEvent.click(await screen.findByRole('button', { name: '重试原操作' }));
    expect(await screen.findByText(/登录账号已切换/)).toBeVisible();
    expect(port.load).not.toHaveBeenCalled();
    if (retry) {
      expect(screen.getByRole('group', { name: '未确认的操作' })).toHaveTextContent(
        /登录账号已切换/,
      );
      expect(screen.getAllByRole('alert')).toHaveLength(1);
      expect(keys).toEqual([keys[0], keys[0]]);
      expect(JSON.parse(sessionStorage.getItem(stored)!)).toMatchObject({ key: keys[0] });
      expect(screen.getByRole('button', { name: '重试原操作' })).toBeEnabled();
    } else {
      expect(keys).toHaveLength(1);
      expect(sessionStorage.getItem(stored)).toBeNull();
      expect(screen.queryByRole('button', { name: '重试原操作' })).toBeNull();
    }
    sessionStorage.removeItem(stored);
  },
);

it.each([false, true])(
  'keeps an expired draw result readable until dismissed (english %s)',
  async (english) => {
    const state = snapshot();
    const keys: string[] = [];
    const port: GachaPort = {
      scope: 'expired-draw:' + String(english),
      load: async () => state,
      history: async () => ({ items: [] }),
      act: async (input, key) => {
        if (input.action !== 'draw') return { snapshot: state };
        keys.push(key);
        if (keys.length === 1) throw new Error('lost after sending');
        return { snapshot: state, message: 'receipt-expired' };
      },
    };
    const view = render(<GachaApp port={port} english={english} />);
    fireEvent.click(
      await screen.findByRole('button', { name: english ? /Summon once/ : /召唤一次/ }),
    );
    const retry = await screen.findByRole('button', {
      name: english ? 'Retry original action' : '重试原操作',
    });
    fireEvent.click(retry);
    const dialog = await screen.findByRole('dialog', {
      name: english ? 'Previous draw' : '上次抽卡',
    });
    expect(dialog).toHaveTextContent(
      english ? /went through.*No more tickets.*180 days/ : /已经抽过.*没有再扣券.*180 天/,
    );
    expect(sessionStorage.getItem('nb.gacha.pending:' + port.scope)).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: english ? 'Got it' : '知道了' }));
    expect(dialog).not.toBeInTheDocument();
    expect(keys).toEqual([keys[0], keys[0]]);
    view.unmount();
  },
);

function drawPage(label: string, next_cursor?: string): HistoryPage {
  return {
    items: [
      {
        id: label,
        pool_id: 'permanent',
        pool_name: label,
        created_at: 1800000000,
        items: [{ card_id: 'a-chatgpt', duplicate: false, guarantee: 'none' }],
      },
    ],
    next_cursor,
  };
}

async function openHistory(history: GachaPort['history']) {
  const port: GachaPort = {
    scope: 'draw-history',
    load: async () => snapshot(),
    act: async () => ({ snapshot: snapshot() }),
    history,
  };
  const view = render(<GachaApp port={port} />);
  const open = await screen.findByRole('button', { name: '抽卡记录' });
  fireEvent.click(open);
  return { open, view };
}

it('keeps earlier history and retries the same page for an unrecognized card', async () => {
  const broken = drawPage('Older');
  broken.items[0].items[0].card_id = 'not-in-this-catalog';
  const history = vi
    .fn<GachaPort['history']>()
    .mockResolvedValueOnce(drawPage('Newest', 'next'))
    .mockResolvedValueOnce(broken)
    .mockResolvedValueOnce(drawPage('Older'));
  await openHistory(history);
  const more = await screen.findByRole('button', { name: '加载更多' });
  more.focus();
  fireEvent.click(more);
  const retry = await screen.findByRole('button', { name: '重试' });
  expect(screen.getByText('Newest')).toBeVisible();
  expect(screen.queryByText('Older')).not.toBeInTheDocument();
  expect(retry).toHaveFocus();
  fireEvent.click(retry);
  expect(await screen.findByText('Older')).toBeVisible();
  expect(screen.getByText('Newest')).toBeVisible();
  expect(history.mock.calls.map(([cursor]) => cursor)).toEqual([undefined, 'next', 'next']);
});

it('keeps prior draws and retries the failed cursor exactly once', async () => {
  const history = vi
    .fn<GachaPort['history']>()
    .mockRejectedValueOnce(new Error('first page'))
    .mockResolvedValueOnce(drawPage('Newest', 'older'))
    .mockRejectedValueOnce(new Error('next page'))
    .mockResolvedValueOnce(drawPage('Older'));
  await openHistory(history);
  const retry = () => screen.findByRole('button', { name: '重试' });
  fireEvent.click(await retry());
  const more = await screen.findByRole('button', { name: '加载更多' });
  more.focus();
  fireEvent.click(more);
  const again = await retry();
  expect(again).toHaveFocus();
  expect(screen.getByText('Newest')).toBeVisible();
  expect(screen.queryByRole('button', { name: '加载更多' })).not.toBeInTheDocument();
  again.focus();
  fireEvent.click(again);
  const older = await screen.findByText('Older');
  expect(within(older.closest('article')!).getByRole('button')).toHaveFocus();
  expect(screen.getByText('Newest')).toBeVisible();
  expect(history.mock.calls.map((args) => args[0])).toEqual([
    undefined,
    undefined,
    'older',
    'older',
  ]);
  expect(screen.queryByRole('button', { name: '重试' })).not.toBeInTheDocument();
});

it.each(['success', 'failure'])(
  'ignores a closed history page after reopening: %s',
  async (outcome) => {
    let send!: (page: HistoryPage) => void, fail!: (e: Error) => void;
    const held = new Promise<HistoryPage>((resolve, reject) => {
      send = resolve;
      fail = reject;
    });
    const history = vi
      .fn<GachaPort['history']>()
      .mockResolvedValueOnce(drawPage('Previous', 'old-cursor'))
      .mockReturnValueOnce(held)
      .mockResolvedValueOnce(drawPage('Current', 'new-cursor'))
      .mockResolvedValueOnce(drawPage('Next'));
    const { open, view } = await openHistory(history);
    const more = () => screen.findByRole('button', { name: '加载更多' });
    const button = await more();
    fireEvent.click(button);
    fireEvent.click(button);
    expect(history).toHaveBeenCalledTimes(2);
    const dialog = screen.getByRole('dialog', { name: '抽卡记录' });
    fireEvent.click(within(dialog).getByRole('button', { name: '关闭' }));
    fireEvent.click(open);
    await screen.findByText('Current');
    await act(async () => {
      if (outcome === 'success') send(drawPage('Late'));
      else fail(new Error('late failure'));
    });
    expect(screen.queryByText('Late')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '重试' })).not.toBeInTheDocument();
    expect(history.mock.calls[1][1]?.aborted).toBe(true);
    fireEvent.click(await more());
    await screen.findByText('Next');
    expect(history.mock.calls.map((args) => args[0])).toEqual([
      undefined,
      'old-cursor',
      undefined,
      'new-cursor',
    ]);
    view.unmount();
  },
);

it('cancels an unfinished first page on unmount', async () => {
  const history = vi.fn<GachaPort['history']>(() => new Promise<HistoryPage>(() => {}));
  const { view } = await openHistory(history);
  expect(history.mock.calls[0][1]?.aborted).toBe(false);
  view.unmount();
  expect(history.mock.calls[0][1]?.aborted).toBe(true);
});

it('lets the reader move focus while waiting for more history', async () => {
  let resolve!: (page: HistoryPage) => void;
  const history = vi
    .fn<GachaPort['history']>()
    .mockResolvedValueOnce(drawPage('First', 'older'))
    .mockImplementationOnce(
      () =>
        new Promise<HistoryPage>((ok) => {
          resolve = ok;
        }),
    );
  await openHistory(history);
  const more = await screen.findByRole('button', { name: '加载更多' });
  more.focus();
  fireEvent.click(more);
  const close = within(screen.getByRole('dialog', { name: '抽卡记录' })).getByRole('button', {
    name: '关闭',
  });
  close.focus();
  await act(async () => resolve(drawPage('Second')));
  expect(screen.getByText('Second')).toBeVisible();
  expect(close).toHaveFocus();
});

function summerSnapshot() {
  const state = snapshot();
  state.tickets.limited = 10;
  state.pools.push({
    ...state.pools[0],
    id: 'summer',
    name: '夏夜花火',
    name_en: 'Summer lights',
    kind: 'limited',
    cover: 'i',
    featured: ['i-chatgpt'],
    starts_at: state.server_time - 60,
    ends_at: state.server_time + 60,
  });
  return state;
}

it.each([false, true])(
  'asks for a new pool before drawing from a stale link, English=%s',
  async (english) => {
    const state = english ? summerSnapshot() : snapshot();
    state.pools[0].name_en = 'Standard collection';
    const send = vi.fn<GachaPort['act']>(async () => ({ snapshot: state }));
    const port: GachaPort = {
      scope: 'missing-pool:' + String(english),
      load: async () => state,
      history: async () => ({ items: [] }),
      act: send,
    };
    render(<GachaApp port={port} initialPoolId="missing-id" english={english} />);
    const choose = await screen.findByRole('button', {
      name: english ? /Summer lights/ : /永续智能/,
    });
    expect(
      screen.getByText(english ? /original pool is no longer listed/i : /原奖池已不在列表中/),
    ).toBeVisible();
    expect(screen.queryByText(/missing-id/)).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Summon once|Summon ten|召唤一次|十次召唤/ }),
    ).not.toBeInTheDocument();
    fireEvent.click(choose);
    expect(
      screen.getByRole('heading', { name: english ? 'Summer lights' : '永续智能' }),
    ).toHaveFocus();
    expect(send.mock.calls.map(([v]) => v.action)).toEqual(['enter']);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: english ? /Summon once/ : /召唤一次/ }));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    expect(send.mock.calls[1][0]).toEqual({
      action: 'draw',
      pool_id: english ? 'summer' : 'permanent',
      quantity: 1,
    });
  },
);

it('keeps a removed pool distinct from the standard pool after a rejected draw', async () => {
  const state = summerSnapshot();
  const fresh = snapshot();
  fresh.tickets.permanent = 0;
  const send = vi.fn<GachaPort['act']>(async (input) => {
    if (input.action === 'draw') throw new Error('pool-closed');
    return { snapshot: state };
  });
  const port: GachaPort = {
    scope: 'closed-pool',
    load: async () => fresh,
    history: async () => ({ items: [] }),
    act: send,
  };
  render(<GachaApp port={port} initialPoolId="summer" />);
  fireEvent.click(await screen.findByRole('button', { name: /十次召唤/ }));
  const select = await screen.findByRole('button', { name: /永续智能/ });
  expect(screen.queryByRole('button', { name: /召唤一次|十次召唤/ })).not.toBeInTheDocument();
  expect(send.mock.calls[1][0]).toEqual({ action: 'draw', pool_id: 'summer', quantity: 10 });
  fireEvent.click(select);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /十次召唤/ }));
  expect(await screen.findByRole('dialog', { name: '兑换抽奖券' })).toBeVisible();
  expect(send).toHaveBeenCalledTimes(2);
});

it.each([false, true])(
  'reviews the original pool after switching pools without retrying on focus, English=%s',
  async (english) => {
    const state = summerSnapshot();
    const keys: string[] = [];
    const port: GachaPort = {
      scope: 'original-pool:' + String(english),
      load: async () => state,
      history: async () => ({ items: [] }),
      act: async (input, key) => {
        if (input.action !== 'draw') return { snapshot: state };
        expect(input).toEqual({ action: 'draw', pool_id: 'summer', quantity: 10 });
        keys.push(key);
        if (keys.length === 1) throw new Error('lost after sending');
        return { snapshot: state };
      },
    };
    render(<GachaApp port={port} initialPoolId="summer" english={english} />);
    fireEvent.click(
      await screen.findByRole('button', { name: english ? /Summon ten/ : /十次召唤/ }),
    );
    const retry = await screen.findByRole('button', {
      name: english ? 'Retry original action' : '重试原操作',
    });
    const original = screen.getByRole('tab', {
      name: english && state.pools[0].name_en ? state.pools[0].name_en : state.pools[0].name,
    });
    fireEvent.click(original);
    expect(original).toHaveAttribute('aria-selected', 'true');
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(english ? 'Summer lights' : '夏夜花火');
    expect(alert).toHaveTextContent(english ? '10 limited tickets' : '10 张限定券');
    const review = screen.getByRole('button', {
      name: english ? 'Review pending action' : '查看未确认的操作',
    });
    fireEvent.click(review);
    expect(alert).toContainElement(document.activeElement as HTMLElement);
    expect(retry).not.toHaveFocus();
    expect(keys).toHaveLength(1);
    fireEvent.click(retry);
    await waitFor(() => expect(retry).not.toBeInTheDocument());
    expect(keys).toEqual([keys[0], keys[0]]);
    expect(original).toHaveAttribute('aria-selected', 'true');
  },
);

it.each([
  [
    { action: 'redeem', product: 'ticket-ssr-unlimited', revision: 3 },
    'SSR 碎片 · 不限量 · 限定券 ×2',
    'SSR shards · Unlimited · 2 limited tickets',
  ],
  [
    { action: 'redeem', product: 'ticket-n', revision: 3 },
    'N 碎片 · 月限量 · 常驻券 ×1',
    'N shards · Monthly · 1 standard ticket',
  ],
  [
    { action: 'redeem', product: 'bulk-permanent', revision: 3 },
    '积分购买 · 常驻券 ×10',
    'Credits · 10 standard tickets',
  ],
  [
    { action: 'redeem', product: 'bulk-limited', revision: 3 },
    '积分购买 · 限定券 ×10',
    'Credits · 10 limited tickets',
  ],
  [
    { action: 'redeem', product: 'g-chatgpt', revision: 3 },
    '碎片兑换 · 本源回响·ChatGPT',
    'Spend shards · Origin echo · ChatGPT',
  ],
  [{ action: 'redeem', product: 'constructor', revision: 3 }, '商店兑换', 'Shop exchange'],
  [{ action: 'claim', theme: 'g' }, '领取集齐奖励 · 本源回响', 'Claim reward · Origin echo'],
  [{ action: 'claim', theme: '__proto__' }, '领取集齐奖励', 'Claim reward'],
  [{ action: 'check-in' }, '签到 · 常驻券 ×1', 'Check in · 1 standard ticket'],
  [{ action: 'limited-check-in' }, '签到 · 限定券 ×1', 'Check in · 1 limited ticket'],
] as const)('identifies the pending action on return: %j', async (input, zh, en) => {
  const state = snapshot();
  state.shop.revision = 4;
  state.shop.ssr_tickets = 123456;
  state.shop.n_ticket = 123456;
  const scope = 'user:recover:' + zh;
  const key = crypto.randomUUID();
  const saved = 'nb.gacha.pending:' + scope;
  const raw = JSON.stringify({ input, key, message: 'unverified-success' });
  sessionStorage.setItem(saved, raw);
  const send = vi.fn<GachaPort['act']>(async () => ({ snapshot: state }));
  const port: GachaPort = {
    scope,
    act: send,
    load: async () => state,
    history: async () => ({ items: [] }),
  };
  try {
    const view = render(<GachaApp port={port} />);
    const info = await screen.findByRole('group', { name: '未确认的操作' });
    expect(info).toHaveTextContent(zh);
    expect(info).not.toHaveTextContent(/123,?456|unverified-success|constructor|__proto__/);
    view.rerender(<GachaApp port={port} english />);
    expect(screen.getByRole('group', { name: 'Pending action' })).toHaveTextContent(en);
    expect(send).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(saved)).toBe(raw);
    fireEvent.click(screen.getByRole('button', { name: 'Retry original action' }));
    await waitFor(() => expect(sessionStorage.getItem(saved)).toBeNull());
    expect(send.mock.calls).toEqual([[input, key]]);
  } finally {
    sessionStorage.removeItem(saved);
  }
});

it('retains the exact pending draw if the linked pool is no longer listed', async () => {
  const state = snapshot();
  const scope = 'pending-missing-pool';
  const input = { action: 'draw', pool_id: 'summer', quantity: 10 };
  const key = crypto.randomUUID();
  sessionStorage.setItem('nb.gacha.pending:' + scope, JSON.stringify({ input, key, message: '' }));
  const send = vi.fn<GachaPort['act']>(async () => ({
    snapshot: state,
    message: 'receipt-expired',
  }));
  render(
    <GachaApp
      initialPoolId="summer"
      port={{
        scope,
        load: async () => state,
        history: async () => ({ items: [] }),
        act: send,
      }}
    />,
  );
  const retry = await screen.findByRole('button', { name: '重试原操作' });
  expect(screen.getByRole('group', { name: '未确认的操作' })).toHaveTextContent(
    '原奖池已不在列表中 · 召唤 10 次',
  );
  fireEvent.click(screen.getByRole('button', { name: /永续智能/ }));
  expect(screen.queryByRole('button', { name: /召唤一次|十次召唤/ })).not.toBeInTheDocument();
  expect(send).not.toHaveBeenCalled();
  fireEvent.click(retry);
  fireEvent.click(await screen.findByRole('button', { name: '知道了' }));
  expect(await screen.findByRole('button', { name: /召唤一次/ })).toBeEnabled();
  expect(send.mock.calls).toEqual([[input, key]]);
  expect(sessionStorage.getItem('nb.gacha.pending:' + scope)).toBeNull();
});

it.each(['missing', 'other pool', 'wrong count', 'empty', 'unknown card'])(
  'keeps the original summon available when its receipt is unusable: %s',
  async (problem) => {
    const state = snapshot();
    const scope = 'user:incomplete:' + problem;
    const good = drawPage('previous pool name').items[0];
    const draw = structuredClone(good);
    if (problem === 'other pool') draw.pool_id = 'summer';
    if (problem === 'wrong count') draw.items.push(draw.items[0]);
    if (problem === 'empty') draw.items = [];
    if (problem === 'unknown card') draw.items[0].card_id = 'unrecognized';
    const send = vi
      .fn<GachaPort['act']>()
      .mockResolvedValueOnce({ snapshot: state })
      .mockResolvedValueOnce({ snapshot: state, draw: problem === 'missing' ? undefined : draw })
      .mockResolvedValueOnce({ snapshot: state, draw: good });
    render(
      <GachaApp
        port={{ scope, act: send, load: async () => state, history: async () => ({ items: [] }) }}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: /召唤一次/ }));
    const retry = await screen.findByRole('button', { name: '重试原操作' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByText('已完成')).not.toBeInTheDocument();
    const pending = screen.getByRole('group', { name: '未确认的操作' });
    expect(pending).toHaveTextContent(/无法核对这次操作的明细/);
    expect(pending).toHaveTextContent(/不会再扣费/);
    expect(pending).not.toHaveTextContent(/还没收到结果/);
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    const stored = 'nb.gacha.pending:' + scope;
    expect(JSON.parse(sessionStorage.getItem(stored)!)).toMatchObject({
      key: send.mock.calls[1][1],
      input: { action: 'draw', pool_id: 'permanent', quantity: 1 },
    });
    fireEvent.click(retry);
    await waitFor(() => expect(screen.getByRole('dialog')).toBeVisible());
    expect(send.mock.calls).toHaveLength(3);
    expect(send.mock.calls[2]).toEqual(send.mock.calls[1]);
    expect(sessionStorage.getItem(stored)).toBeNull();
  },
);

it('uses secure random bytes to reopen the same entry and start a separate draw', async () => {
  const state = snapshot();
  const send = vi
    .fn<GachaPort['act']>()
    .mockRejectedValueOnce(new Error('lost entry reply'))
    .mockResolvedValueOnce({ snapshot: state })
    .mockRejectedValueOnce(new Error('lost draw reply'))
    .mockResolvedValue({ snapshot: state, message: 'receipt-expired' });
  const port: GachaPort = {
    scope: 'user:random-bytes',
    load: async () => state,
    history: async () => ({ items: [] }),
    act: send,
  };
  const bytes = crypto.getRandomValues.bind(crypto);
  try {
    vi.stubGlobal('crypto', { getRandomValues: bytes });
    const first = render(<GachaApp port={port} english />);
    const retry = await screen.findByRole('button', { name: 'Retry' });
    const entry = send.mock.calls[0][1];
    expect(entry).toMatch(/^[a-zA-Z0-9_-]{22,128}$/);
    expect(sessionStorage.getItem('nb.gacha.enter:' + port.scope)).toBe(entry);
    fireEvent.click(retry);
    fireEvent.click(await screen.findByRole('button', { name: /Summon ten/ }));
    await screen.findByRole('button', { name: 'Retry original action' });
    const draw = send.mock.calls[2][1];
    expect(draw).toMatch(/^[a-zA-Z0-9_-]{22,128}$/);
    expect(draw).not.toBe(entry);
    first.unmount();
    vi.stubGlobal('crypto', {});
    render(<GachaApp port={port} english />);
    fireEvent.click(await screen.findByRole('button', { name: 'Retry original action' }));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(4));
    expect(send.mock.calls.map(([input, key]) => [input.action, key])).toEqual([
      ['enter', entry],
      ['enter', entry],
      ['draw', draw],
      ['draw', draw],
    ]);
    expect(sessionStorage.getItem('nb.gacha.enter:' + port.scope)).toBeNull();
    expect(sessionStorage.getItem('nb.gacha.pending:' + port.scope)).toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
});

it('offers another try without sending or saving a new action when secure IDs fail', async () => {
  const state = snapshot();
  const send = vi.fn<GachaPort['act']>().mockResolvedValue({ snapshot: state });
  const port: GachaPort = {
    scope: 'user:no-random',
    load: async () => state,
    history: async () => ({ items: [] }),
    act: send,
  };
  const unavailable = () => {
    throw new Error('unavailable');
  };
  try {
    vi.stubGlobal('crypto', {});
    render(<GachaApp port={port} english />);
    const retry = await screen.findByRole('button', { name: 'Retry' });
    expect(send).not.toHaveBeenCalled();
    expect(sessionStorage.getItem('nb.gacha.enter:' + port.scope)).toBeNull();
    vi.unstubAllGlobals();
    fireEvent.click(retry);
    const draw = await screen.findByRole('button', { name: /Summon ten/ });
    vi.stubGlobal('crypto', { randomUUID: unavailable, getRandomValues: unavailable });
    fireEvent.click(draw);
    expect(await screen.findByText(/not sent/i)).toBeInTheDocument();
    expect(send).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem('nb.gacha.pending:' + port.scope)).toBeNull();
    expect(draw).toBeEnabled();
  } finally {
    vi.unstubAllGlobals();
  }
});

it('retries a lost draw response with the original operation after remounting', async () => {
  const state = snapshot(),
    keys: string[] = [];
  const receipt = {
    id: 'receipt',
    pool_id: 'permanent',
    pool_name: '永续智能',
    created_at: state.server_time,
    items: Array.from({ length: 10 }, (_, i) => ({
      card_id: 'g-chatgpt',
      duplicate: i > 0,
      guarantee: i === 0 ? ('newcomer' as const) : ('none' as const),
    })),
  };
  let committed = false;
  const port: GachaPort = {
    scope: 'user:retry-player',
    load: vi.fn(async () => structuredClone(state)),
    history: async () => ({ items: [] }),
    act: vi.fn(async (input, key) => {
      if (input.action === 'draw') {
        keys.push(key);
        if (!committed) {
          committed = true;
          state.tickets.permanent -= 10;
          throw new Error('response lost after commit');
        }
        return { snapshot: structuredClone(state), draw: receipt };
      }
      return { snapshot: structuredClone(state) };
    }),
  };
  const first = render(<GachaApp port={port} />);
  fireEvent.click(await screen.findByRole('button', { name: /十次召唤/ }));
  expect(await screen.findByRole('button', { name: '重试原操作' })).toBeEnabled();
  expect(state.tickets.permanent).toBe(0);
  first.unmount();
  render(<GachaApp port={port} />);
  fireEvent.click(await screen.findByRole('button', { name: '重试原操作' }));
  expect(await screen.findByRole('dialog', { name: '星光回应了你的期待' })).toBeVisible();
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBe(keys[1]);
  expect(state.tickets.permanent).toBe(0);
  expect(sessionStorage.getItem('nb.gacha.pending:' + port.scope)).toBeNull();
});

it('does not reveal a late result or reuse pending work for a different account', async () => {
  const state = snapshot();
  let complete!: (value: Outcome) => void;
  const oldPort: GachaPort = {
    scope: 'user:first',
    load: async () => state,
    history: async () => ({ items: [] }),
    act: vi.fn(async (input) =>
      input.action === 'draw'
        ? new Promise<Outcome>((resolve) => {
            complete = resolve;
          })
        : { snapshot: state },
    ),
  };
  const first = render(<GachaApp port={oldPort} />);
  fireEvent.click(await screen.findByRole('button', { name: /十次召唤/ }));
  await waitFor(() => expect(complete).toBeTypeOf('function'));
  first.unmount();
  const next: GachaPort = {
    scope: 'user:second',
    load: async () => state,
    history: async () => ({ items: [] }),
    act: vi.fn(async () => ({ snapshot: state })),
  };
  render(<GachaApp port={next} />);
  await screen.findByRole('button', { name: /十次召唤/ });
  complete({
    snapshot: {
      ...state,
      visible_themes: themes.map((theme) => theme.id),
      tickets: { permanent: 0, limited: 0 },
    },
  });
  await waitFor(() => expect(next.act).toHaveBeenCalledTimes(1));
  expect(vi.mocked(next.act).mock.calls[0][0]).toEqual({ action: 'enter' });
  expect(screen.queryByRole('button', { name: '重试原操作' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: /十次召唤/ })).toBeEnabled();
});

it.each([false, true])(
  'offers repeat draws only with tickets and an open original pool (paused=%s)',
  async (paused) => {
    const state = snapshot(),
      keys: string[] = [];
    state.tickets.permanent = 20;
    const port: GachaPort = {
      scope: 'user:repeat-' + paused,
      load: async () => structuredClone(state),
      history: async () => ({ items: [] }),
      act: vi.fn(async (input, key) => {
        if (input.action !== 'draw') return { snapshot: structuredClone(state) };
        keys.push(key);
        expect(input).toEqual({ action: 'draw', pool_id: 'permanent', quantity: 10 });
        state.tickets.permanent -= 10;
        state.pools[0].paused = paused;
        return {
          snapshot: structuredClone(state),
          draw: {
            id: key,
            pool_id: 'permanent',
            pool_name: '永续智能',
            created_at: state.server_time,
            items: Array.from({ length: 10 }, () => ({
              card_id: 'a-chatgpt',
              duplicate: true,
              guarantee: 'none' as const,
            })),
          },
        };
      }),
    };
    render(<GachaApp port={port} />);
    fireEvent.click(await screen.findByRole('button', { name: /十次召唤/ }));
    await screen.findByRole('dialog', { name: '此次相遇' });
    if (paused) {
      expect(screen.queryByRole('button', { name: /再抽|再来一次/ })).not.toBeInTheDocument();
      expect(keys).toHaveLength(1);
    } else {
      const repeat = screen.getByRole('button', { name: '再抽十次' });
      expect(repeat).toHaveAccessibleDescription('永续智能 · 10 张常驻券');
      expect(keys).toHaveLength(1);
      fireEvent.click(repeat);
      await waitFor(() => expect(keys).toHaveLength(2));
      await screen.findByRole('dialog', { name: '此次相遇' });
      expect(keys[1]).not.toBe(keys[0]);
      expect(state.tickets.permanent).toBe(0);
      expect(screen.queryByRole('button', { name: /再抽|再来一次/ })).not.toBeInTheDocument();
    }
  },
);
