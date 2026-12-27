import { screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AdminNavigation } from '../../src/admin/layouts/AdminNavigation';
import { installJsonFetchFixtures, renderWithProviders } from './support';

vi.mock('@shared/components/DonationPendingBadge', () => ({ DonationPendingBadge: () => null }));

describe('finding a management page', () => {
  it('leaves composing, modified and already handled shortcuts alone in a closed menu', async () => {
    const open = vi.fn();
    const view = await renderWithProviders(
      <AdminNavigation accountId="" onNavigate={vi.fn()} onOpenSearch={open} />,
      { station: 'admin', route: '/alerts' },
    );
    const input = screen.getByRole('textbox', { name: 'Find a page' });
    input.style.visibility = 'hidden';
    for (const init of [{ isComposing: true }, { altKey: true }, { defaultPrevented: true }]) {
      const ev = new KeyboardEvent('keydown', {
        key: 'k',
        ctrlKey: true,
        cancelable: true,
        bubbles: true,
        ...init,
      });
      if (init.defaultPrevented) ev.preventDefault();
      document.dispatchEvent(ev);
    }
    expect(open).not.toHaveBeenCalled();
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }),
    );
    expect(open).toHaveBeenCalledExactlyOnceWith(input);
    view.unmount();
  });
  it('finds links inside collapsed groups, accepts full-width pasted paths, and restores the group on clear', async () => {
    localStorage.setItem('nb.admin.nav.collapsed', '["records"]');
    const follow = vi.fn();
    const view = await renderWithProviders(
      <AdminNavigation onOpenSearch={vi.fn()} accountId="admin" onNavigate={follow} />,
      { station: 'admin', route: '/settings' },
    );
    const menu = within(screen.getByRole('navigation'));
    const search = menu.getByRole('textbox', { name: 'Find a page' });
    expect(menu.queryByRole('link', { name: 'Logs & usage' })).toBeNull();
    await view.user.click(search);
    await view.user.paste('／ＬＯＧＳ');
    expect(menu.getByRole('link', { name: 'Logs & usage' })).toHaveAttribute('href', '/logs');
    await view.user.keyboard('{Escape}');
    expect(search).toHaveValue('');
    expect(search).toHaveFocus();
    expect(menu.queryByRole('link', { name: 'Logs & usage' })).toBeNull();
    await view.user.type(search, 'unknown-page');
    expect(menu.getByRole('status')).toHaveTextContent(/no matching page/i);
    await view.user.click(menu.getByRole('button', { name: 'Clear page search' }));
    await view.user.type(search, '/logs{Enter}');
    expect(follow).toHaveBeenCalledTimes(1);
    expect(search).toHaveValue('');
  });

  it('keeps alert and report badges distinct, including counts above 99', async () => {
    installJsonFetchFixtures([
      {
        method: 'GET',
        path: '/admin/api/alerts?resolved=false&page=1&page_size=20',
        body: {
          data: [],
          next_cursor: null,
          pagination: { page: '1', page_size: 20, total_items: '102', total_pages: '6' },
        },
      },
      {
        method: 'GET',
        path: '/admin/api/reports/badge',
        body: {
          total: '2',
          by_status: { pending_indexing: '1', pending_review: '1', approved_processing: '0' },
        },
      },
    ]);
    const view = await renderWithProviders(
      <AdminNavigation onOpenSearch={vi.fn()} accountId="admin" onNavigate={vi.fn()} />,
      { station: 'admin', locale: 'zh', route: '/alerts' },
    );
    const menu = within(screen.getByRole('navigation'));
    expect(
      await menu.findByRole('link', { name: '告警 尚未解决的告警共 102 条' }),
    ).toHaveTextContent('99+');
    expect(await menu.findByRole('link', { name: '举报 尚未结案的举报共 2 条' })).toHaveAttribute(
      'href',
      '/reports',
    );
    await view.user.type(menu.getByRole('textbox'), '告警');
    expect(menu.queryByRole('link', { name: /举报/ })).toBeNull();
    expect(menu.queryByRole('link', { name: '告警设置' })).toBeNull();
    await view.user.clear(menu.getByRole('textbox'));
    await view.user.paste('举报');
    expect(menu.getByRole('link', { name: '举报设置' })).toHaveAttribute(
      'href',
      '/settings?group=reports',
    );
  });

  it('ranks the destination above pages that mention it in related settings', async () => {
    const view = await renderWithProviders(
      <AdminNavigation onOpenSearch={vi.fn()} accountId="" onNavigate={vi.fn()} />,
      {
        station: 'admin',
        locale: 'zh',
        route: '/settings',
      },
    );
    const menu = within(screen.getByRole('navigation'));
    const search = menu.getByRole('textbox');
    for (const [term, path] of [
      ['兑换码', '/rewards?form=code'],
      ['公益', '/charity'],
      ['游戏', '/games'],
    ]) {
      await view.user.clear(search);
      await view.user.paste(term);
      expect(menu.getAllByRole('link')[0]).toHaveAttribute('href', path);
    }
  });

  it.each([
    { locale: 'zh', query: '游戏设置', label: '游戏', href: '/games' },
    { locale: 'zh', query: '活动设置', label: '活动', href: '/activities' },
    { locale: 'zh', query: '成人内容', label: 'R-18 内置美术', href: '/settings?group=activities' },
    { locale: 'en', query: '兑换码', label: 'Redemption code', href: '/rewards?form=code' },
    { locale: 'zh', query: '协管 权限', label: '用户管理', href: '/users' },
    { locale: 'zh', query: 'Discord 身份组', label: '访问设置', href: '/settings?group=access' },
    { locale: 'en', query: '蹭饭', label: 'Whale Haven', href: '/games/whale-haven' },
    { locale: 'zh', query: '磁盘', label: '数据库空间', href: '/alerts?resolved=false&storage=1' },
    {
      locale: 'en',
      query: '蓝鲸 A20',
      label: 'Blue Whale settings',
      href: '/games?game=bluewhale',
    },
    {
      locale: 'zh',
      query: '门票 首通',
      label: '稳稳地接住你设置',
      href: '/games?game=steadycatch',
    },
    { locale: 'en', query: '派发', label: 'Rewards and redemption codes', href: '/rewards' },
    {
      locale: 'zh',
      query: '价格',
      label: '价格模板',
      href: '/charity?charity_section=templates',
    },
    {
      locale: 'en',
      query: '模型绑定',
      label: 'Charity models and bindings',
      href: '/charity?charity_section=models',
    },
    {
      locale: 'zh',
      query: 'binding preset',
      label: '渠道绑定预设',
      href: '/charity/channel-presets',
    },
    {
      locale: 'en',
      query: 'redeem code',
      label: 'Rewards and redemption codes',
      href: '/rewards',
    },
    {
      locale: 'zh',
      query: '请求日志',
      label: '日志与用量',
      href: '/logs',
    },
    {
      locale: 'en',
      query: 'activity logs',
      label: 'Discovery and activity',
      href: '/logs?log_view=activity',
    },
    {
      locale: 'zh',
      query: '抽卡预设',
      label: '抽卡配置模板',
      href: '/activities/gacha?gacha_view=presets',
    },
  ] as const)('finds $label for "$query" in $locale', async ({ locale, query, label, href }) => {
    const view = await renderWithProviders(
      <AdminNavigation onOpenSearch={vi.fn()} accountId="admin" onNavigate={vi.fn()} />,
      { station: 'admin', locale, route: '/settings' },
    );
    const menu = within(screen.getByRole('navigation'));
    const search = menu.getByRole('textbox');
    if (href.includes('?') || href === '/charity/channel-presets')
      expect(menu.queryByRole('link', { name: label })).toBeNull();
    await view.user.click(search);
    await view.user.paste(query);
    expect(menu.getByRole('link', { name: label })).toHaveAttribute('href', href);
  });
});
