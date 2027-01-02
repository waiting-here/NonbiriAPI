import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../test/unit/support';
import { SettingsPage } from './SettingsPage';
import { SettingsReview } from './settings/SettingsReview';
import { ApiError } from '@shared/query/http';
import {
  adminCoreKeys,
  type SiteConfigBundle,
  type SiteConfigCatalogEntry,
} from '../features/operations/core';

const api = vi.hoisted(() => ({ getSiteConfigBundle: vi.fn(), patchSiteSettings: vi.fn() }));
vi.mock('../features/operations/core', async (original) => ({
  ...(await original<typeof import('../features/operations/core')>()),
  ...api,
}));
vi.mock('@shared/operations/MaintenancePanel', () => ({ MaintenancePanel: () => null }));
vi.mock('../features/operations/LegalHoldPanel', () => ({
  LegalHoldPanel: function HoldDraft() {
    const [value, setValue] = useState('');
    return (
      <input
        type="password"
        autoComplete="current-password"
        aria-label="Hold password"
        value={value}
        onChange={(event) => setValue(event.target.value)}
      />
    );
  },
}));

const pair = (en: string, zh: string) => ({ en, zh });
function entry(
  key: string,
  group: string,
  title: SiteConfigCatalogEntry['title'],
): SiteConfigCatalogEntry {
  return {
    key,
    group,
    title,
    type: 'integer',
    description: pair('How long to wait.', '等待多长时间。'),
    unit: pair('seconds', '秒'),
    nullable: false,
    null_writable: false,
    raw_default: 120,
    effective_fallback: 120,
    minimum: 1,
    maximum: 600,
    step: 1,
    allowed_values: [],
    zero_semantics: pair('Not allowed.', '不可为零。'),
    null_semantics: pair('Use default.', '使用默认。'),
    empty_semantics: pair('Enter a duration.', '填写时长。'),
    independent_gates: [],
    write_endpoint: '/admin/api/site-config/settings',
  };
}
let bundle: SiteConfigBundle;
beforeEach(() => {
  bundle = {
    revision: '1',
    values: { response_wait_seconds: 130 },
    catalog: [entry('response_wait_seconds', 'limits', pair('Response wait', '响应等待'))],
  };
  api.getSiteConfigBundle.mockImplementation(async () => structuredClone(bundle));
  api.patchSiteSettings.mockImplementation(
    async (input: { values: SiteConfigBundle['values'] }) => {
      bundle = { ...bundle, revision: '2', values: { ...bundle.values, ...input.values } };
      return { revision: '2' };
    },
  );
  api.patchSiteSettings.mockClear();
});

function textEntry(
  key: string,
  title: string,
  maximum: number,
  group = 'identity',
): SiteConfigCatalogEntry {
  return {
    ...entry(key, group, pair(title, title)),
    type: 'string',
    unit: key.startsWith('level_display_name_')
      ? pair('characters', '字符')
      : pair('UTF-8 bytes', 'UTF-8 字节'),
    minimum: 0,
    maximum,
    step: null,
    raw_default: '',
    effective_fallback: '',
  };
}

describe('site setting values and labels', () => {
  it.each(['en', 'zh'] as const)(
    'checks byte and character limits without clipping the draft in %s',
    async (locale) => {
      bundle.values = { site_name: 'After rain', site_logo_url: '', level_display_name_1: '' };
      bundle.catalog = [
        textEntry('site_name', 'Name', 256),
        textEntry('site_logo_url', 'Logo', 2048),
        { ...textEntry('level_display_name_1', 'Level', 64), effective_fallback: 'Lv. 1' },
      ];
      const view = await renderWithProviders(<SettingsPage />, {
        station: 'admin',
        role: 'admin',
        locale,
      });
      view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture' } });
      const defaultName = locale === 'en' ? 'When blank · NonbiriAPI' : '留空使用 NonbiriAPI';
      const name = await screen.findByLabelText('Name');
      const field = within(name.closest<HTMLElement>('.nb-setting')!);
      await view.user.click(field.getByLabelText(view.i18n.t('admin.settings.fieldDetails')));
      expect(field.getAllByText(defaultName)).toHaveLength(1);
      expect(field.getByText(/site_name/)).toBeVisible();
      expect(field.queryByText(/""|null/)).toBeNull();
      expect(screen.getByText(/Lv\. 1/)).toBeVisible();
      for (const [label, limit] of [
        ['Name', '云'.repeat(84) + '𠮷'],
        ['Logo', 'https://logo.test/' + '雪'.repeat(676) + 'oo'],
        ['Level', '𠮷'.repeat(64)],
      ]) {
        const input = screen.getByLabelText(label);
        const save = () =>
          screen.getByRole('button', { name: view.i18n.t('admin.settings.saveAll') });
        fireEvent.change(input, { target: { value: limit + 'x' } });
        expect(input).toHaveValue(limit + 'x');
        expect(input).toHaveAttribute('aria-invalid', 'true');
        expect(save()).toBeDisabled();
        fireEvent.change(input, { target: { value: limit } });
        expect(save()).toBeEnabled();
      }
      expect(api.patchSiteSettings).not.toHaveBeenCalled();
      await view.user.click(
        field.getByRole('button', { name: view.i18n.t('admin.settings.restoreDefault') }),
      );
      expect(name).toHaveValue('');
      await view.user.click(
        screen.getByRole('button', { name: view.i18n.t('admin.settings.saveAll') }),
      );
      await screen.findByText(view.i18n.t('admin.settings.saved'));
      expect(api.patchSiteSettings.mock.calls[0][0].values).toEqual({
        site_name: '',
        site_logo_url: 'https://logo.test/' + '雪'.repeat(676) + 'oo',
        level_display_name_1: '𠮷'.repeat(64),
      });
    },
  );

  it('updates just the public name and logo after a confirmed save', async () => {
    bundle.values = { site_name: 'Before', site_logo_url: '', default_endpoint_limit: 15 };
    bundle.catalog = [
      textEntry('site_name', 'Name', 256),
      textEntry('site_logo_url', 'Logo', 2048),
      entry('default_endpoint_limit', 'limits', pair('Limit', '上限')),
    ];
    const view = await renderWithProviders(<SettingsPage />, { station: 'admin', role: 'admin' });
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture' } });
    const configKey = ['public-config', '/admin/api/config'];
    const brandKey = ['admin-public-branding'];
    const previous = { siteName: 'Before', siteLogoURL: '' };
    view.queryClient.setQueryData(brandKey, previous);
    view.queryClient.setQueryData(configKey, { ...previous, registrationOpen: true });
    await view.user.click(await screen.findByRole('button', { name: 'Restore default' }));
    const logo = screen.getByLabelText('Logo');
    fireEvent.change(logo, { target: { value: '/unavailable-logo.svg' } });
    expect(screen.getByText(/admin site cannot use this URL/)).toBeVisible();
    expect(
      within(logo.closest<HTMLElement>('.nb-setting')!).queryByRole('button', {
        name: 'Restore default',
      }),
    ).toBeNull();
    expect(view.queryClient.getQueryData(brandKey)).toEqual(previous);
    const save = () => screen.getByRole('button', { name: 'Save all changes' });
    await view.user.click(save());
    await screen.findByText('Settings saved.');
    expect(view.queryClient.getQueryData(brandKey)).toEqual({ siteName: '', siteLogoURL: '' });
    expect(view.queryClient.getQueryData(configKey)).toEqual({
      siteName: '',
      siteLogoURL: '',
      registrationOpen: true,
    });
    const valid = 'https://cdn.example.test/test.svg';
    fireEvent.change(logo, { target: { value: valid } });
    expect(screen.queryByText(/admin site cannot use this URL/)).toBeNull();
    await view.user.click(save());
    await screen.findByText('Settings saved.');
    expect(view.queryClient.getQueryData(brandKey)).toEqual({ siteName: '', siteLogoURL: valid });
  });

  it('distinguishes an absent value from zero, false, and a literal text zero', async () => {
    const offset = {
      ...entry('site_timezone_offset_minutes', 'economy', pair('Offset', '偏移')),
      minimum: -720,
      maximum: 840,
      step: 30,
      raw_default: null,
      effective_fallback: null,
      nullable: true,
      unit: pair('minutes', '分钟'),
      null_semantics: pair('No timezone selected.', '未配置时区。'),
    };
    const choice: SiteConfigCatalogEntry = {
      ...entry('registration_open', 'economy', pair('Allow registration', '允许注册')),
      type: 'boolean',
      raw_default: false,
      effective_fallback: true,
      unit: null,
      minimum: null,
      maximum: null,
      step: null,
      zero_semantics: pair('Registration is closed.', '注册已关闭。'),
    };
    const cap: SiteConfigCatalogEntry = {
      ...entry('credits_cap_milli', 'economy', pair('Credits', '积分')),
      type: 'amount',
      raw_default: '0',
      effective_fallback: '0',
      minimum: '0',
      maximum: '3000',
      step: '0.001',
      unit: pair('credits', '积分'),
      zero_semantics: pair('No credit threshold.', '无积分门槛。'),
    };
    bundle.values = {
      site_timezone_offset_minutes: null,
      registration_open: false,
      site_name: '0',
      credits_cap_milli: '1',
    };
    bundle.catalog = [offset, choice, textEntry('site_name', 'Name', 256, 'economy'), cap];
    const view = await renderWithProviders(<SettingsPage />, { station: 'admin', role: 'admin' });
    const input = await screen.findByLabelText('Offset');
    expect(screen.getByText('No timezone selected.')).toBeVisible();
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.change(input, { target: { value: '0' } });
    expect(screen.getByText(/UTC\+00:00/)).toBeVisible();
    expect(screen.queryByText('No timezone selected.')).toBeNull();
    fireEvent.change(input, { target: { value: '' } });
    expect(screen.getByText('No timezone selected.')).toBeVisible();
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.change(screen.getByLabelText('Credits'), { target: { value: '0.000' } });
    for (const fold of screen.getAllByLabelText('Setting details')) await view.user.click(fold);
    expect(screen.getByText('Registration is closed.')).toBeVisible();
    expect(screen.getByText('No credit threshold.')).toBeVisible();
    expect(screen.queryByText('Not allowed.')).toBeNull();
    expect(screen.getByText('Default · Disabled')).toBeVisible();
    expect(screen.getByText(/missing from storage.+Enabled/)).toBeVisible();
  });
});

it.each(['checkin_mode', 'game_checkin_mode'])(
  'links %s to an unset timezone and accepts UTC zero',
  async (mode) => {
    bundle.values = { site_timezone_offset_minutes: null, [mode]: 'disabled' };
    bundle.catalog = [
      {
        ...entry(mode, 'economy', pair('Check-in', '签到')),
        type: 'enum',
        allowed_values: ['disabled', 'enabled', 'level_gated'],
        raw_default: 'disabled',
        effective_fallback: 'disabled',
        minimum: null,
        maximum: null,
        step: null,
        unit: null,
      },
      {
        ...entry(
          'site_timezone_offset_minutes',
          'economy',
          pair('Site timezone offset', '站点时区偏移'),
        ),
        minimum: -720,
        maximum: 840,
        step: 30,
        raw_default: null,
        effective_fallback: null,
        nullable: true,
        unit: pair('minutes', '分钟'),
      },
    ];
    const view = await renderWithProviders(<SettingsPage />, { station: 'admin', role: 'admin' });
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture' } });
    await screen.findByLabelText('Site timezone offset');
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: mode } });
    await view.user.click(screen.getByRole('radio', { name: 'Enabled' }));
    const save = () => screen.getByRole('button', { name: 'Save all changes' });
    expect(save()).toBeDisabled();
    expect(screen.getByText('Set the site timezone before enabling check-in.')).toBeVisible();
    await view.user.click(screen.getByRole('button', { name: 'Go to Site timezone offset' }));
    const input = screen.getByLabelText('Site timezone offset');
    expect(input).toHaveFocus();
    fireEvent.change(input, { target: { value: '0' } });
    expect(screen.getByText(/UTC\+00:00/)).toBeVisible();
    expect(save()).toBeEnabled();
    await view.user.click(save());
    await screen.findByText('Settings saved.');
    expect(api.patchSiteSettings.mock.calls[0][0].values).toEqual({
      site_timezone_offset_minutes: 0,
      [mode]: 'enabled',
    });
  },
);

describe('saving from more than one settings page', () => {
  const save = () => screen.getByRole('button', { name: 'Save all changes' });
  const conflict = new ApiError('conflict', 'configuration conflict', 409);
  async function open(route = '/settings?group=limits') {
    const view = await renderWithProviders(<SettingsPage />, {
      station: 'admin',
      role: 'admin',
      route,
    });
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture' } });
    return view;
  }
  function publish(
    view: Awaited<ReturnType<typeof open>>,
    revision: string,
    changes: SiteConfigBundle['values'],
  ) {
    bundle = { ...bundle, revision, values: { ...bundle.values, ...changes } };
    act(() => {
      view.queryClient.setQueryData(adminCoreKeys.settings, structuredClone(bundle));
    });
  }
  it('lists hidden edits before discarding, keeps them on cancel and only resets this page', async () => {
    const key = 'legal_terms_override_zh';
    bundle.catalog.push({ ...textEntry(key, 'Chinese terms', 65536, 'legal'), type: 'text' });
    bundle.values[key] = 'Original';
    const view = await open();
    fireEvent.change(await screen.findByLabelText('Response wait'), { target: { value: '160' } });
    const search = screen.getByRole('searchbox');
    const find = (value: string) => fireEvent.change(search, { target: { value } });
    find(key);
    const doc = screen.getByLabelText<HTMLTextAreaElement>('Chinese terms');
    fireEvent.change(doc, { target: { value: 'First line\nSecond line' } });
    doc.setSelectionRange(9, 14, 'backward');
    find('no matching settings');
    expect(doc.closest('[inert]')).not.toBeNull();
    const review = () =>
      view.user.click(screen.getByRole('button', { name: 'Discard all 2 changes' }));
    await review();
    const dialog = within(screen.getByRole('alertdialog'));
    expect(dialog.getAllByRole('listitem')).toHaveLength(2);
    expect(dialog.getByText('Chinese terms')).toBeVisible();
    expect(dialog.getByText('Response wait')).toBeVisible();
    expect(dialog.queryByText(/Second line/)).toBeNull();
    await view.user.click(dialog.getByRole('button', { name: 'Keep editing' }));
    find(key);
    expect(screen.getByLabelText('Chinese terms')).toBe(doc);
    expect([doc.selectionStart, doc.selectionEnd, doc.selectionDirection]).toEqual([
      9,
      14,
      'backward',
    ]);
    find('Response wait');
    await view.user.click(screen.getByRole('button', { name: /Undo this change/ }));
    expect(screen.getByLabelText('Response wait')).toHaveValue(130);
    publish(view, '2', { [key]: 'Saved on another page' });
    const single = () => view.user.click(screen.getByRole('button', { name: 'Discard 1 change' }));
    await single();
    await view.user.keyboard('{Escape}');
    find(key);
    expect(doc).toHaveValue('First line\nSecond line');
    await single();
    await view.user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Discard 1 change' }),
    );
    expect(doc).not.toBeInTheDocument();
    expect(screen.getByLabelText('Chinese terms')).toHaveValue('Saved on another page');
    expect(api.patchSiteSettings).not.toHaveBeenCalled();
  });

  it('only submits reviewed documents and keeps the rest on this page', async () => {
    const keys = [
      'legal_privacy_override_en',
      'legal_terms_override_en',
      'legal_privacy_override_zh',
      'legal_terms_override_zh',
    ];
    bundle.values = Object.fromEntries(keys.map((key) => [key, '']));
    bundle.catalog = keys.map((key) => ({ ...textEntry(key, key, 65536, 'legal'), type: 'text' }));
    const view = await open('/settings?group=legal');
    await screen.findByLabelText(keys[0]!);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'legal_' } });
    const editors = keys.map((key) => screen.getByLabelText(key));
    const docs = keys.map((_, index) => String(index).repeat(65536));
    keys.forEach((key, i) =>
      fireEvent.change(screen.getByLabelText(key), { target: { value: docs[i] } }),
    );
    const dialog = () => within(screen.getByRole('alertdialog'));
    const choose = () => view.user.click(screen.getByRole('button', { name: 'Choose changes' }));
    const review = () => dialog().getByRole('button', { name: 'Review selection' });
    await choose();
    expect(review()).toBeDisabled();
    expect(dialog().getByText(/262300 bytes/)).toBeVisible();
    await view.user.click(dialog().getByRole('checkbox', { name: keys[2] }));
    await view.user.click(review());
    expect(dialog().queryByText(keys[2]!)).toBeNull();
    expect(dialog().getByText(keys[3]!)).toBeVisible();
    await view.user.click(dialog().getByRole('button', { name: 'Back to selection' }));
    expect(dialog().getByRole('checkbox', { name: keys[2] })).not.toBeChecked();
    await view.user.click(review());
    expect(api.patchSiteSettings).not.toHaveBeenCalled();
    await view.user.click(dialog().getByRole('button', { name: 'Save selected' }));
    await screen.findByText(/Unsaved changes on this page/);
    expect(api.patchSiteSettings).toHaveBeenCalledTimes(1);
    expect(api.patchSiteSettings.mock.calls[0][0]).toEqual({
      expected_revision: '1',
      values: { [keys[0]!]: docs[0], [keys[1]!]: docs[1], [keys[3]!]: docs[3] },
    });
    expect(screen.getByLabelText(keys[2]!)).toHaveValue(docs[2]);
    expect(screen.getByLabelText(keys[2]!)).toBe(editors[2]);
    expect(screen.getByLabelText(keys[0]!)).not.toBe(editors[0]);
    await view.user.click(save());
    expect(dialog().getByText(keys[2]!)).toBeVisible();
    await view.user.click(dialog().getByRole('button', { name: 'Save all changes' }));
    await waitFor(() => expect(api.patchSiteSettings).toHaveBeenCalledTimes(2));
    expect(api.patchSiteSettings.mock.calls[1][0]).toEqual({
      expected_revision: '2',
      values: { [keys[2]!]: docs[2] },
    });
  });
  it('lets a single document fit after shortening unusually dense markup', async () => {
    const key = 'legal_terms_override_en';
    bundle.values = { [key]: '' };
    bundle.catalog = [{ ...textEntry(key, key, 65536, 'legal'), type: 'text' }];
    const view = await open('/settings?group=legal');
    fireEvent.change(await screen.findByRole('searchbox'), { target: { value: key } });
    const field = await screen.findByLabelText(key);
    const heavy = '&'.repeat(43680);
    fireEvent.change(field, { target: { value: heavy } });
    expect(field).toHaveValue(heavy);
    expect(save()).toBeDisabled();
    expect(screen.getByText(/Shorten this entry/)).toBeVisible();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'other' } });
    await view.user.click(screen.getByRole('button', { name: 'Go to ' + key }));
    const shown = await screen.findByLabelText(key);
    expect(shown).toHaveValue(heavy);
    fireEvent.change(shown, { target: { value: heavy.slice(1) } });
    expect(save()).toBeEnabled();
    expect(api.patchSiteSettings).not.toHaveBeenCalled();
  });
  it('checks the selection against saved settings and pauses when another page saves', async () => {
    const rows = [
      'charity_enabled',
      'donation_accept_enabled',
      ...Array.from({ length: 63 }, (_, index) => 'option' + index),
    ];
    const values = Object.fromEntries(rows.map((key) => [key, true]));
    bundle.catalog = rows.map((key) => ({
      ...entry(key, 'limits', pair(key, key)),
      type: 'boolean',
    }));
    bundle.values = Object.fromEntries(rows.map((key) => [key, false]));
    const props = {
      choose: true,
      request: { expected_revision: '1', values },
      catalogLabels: Object.fromEntries(rows.map((key) => [key, key])),
      disabled: false,
      busy: false,
      onCancel: vi.fn(),
      onSubmit: vi.fn(),
    };
    const view = await renderWithProviders(<SettingsReview {...props} bundle={bundle} />, {
      station: 'admin',
      role: 'admin',
    });
    const dialog = within(screen.getByRole('alertdialog'));
    const review = dialog.getByRole('button', { name: 'Review selection' });
    expect(review).toBeDisabled();
    expect(dialog.getByText(/65 settings selected/)).toBeVisible();
    const toggle = (key: string) => view.user.click(dialog.getByRole('checkbox', { name: key }));
    await toggle('charity_enabled');
    expect(dialog.getByText(view.i18n.t('admin.settings.dependencies.donations'))).toBeVisible();
    expect(review).toBeDisabled();
    await toggle('donation_accept_enabled');
    expect(review).toBeEnabled();
    await view.user.click(review);
    view.rerender(
      <SettingsReview
        {...props}
        bundle={{ ...bundle, revision: '2', values: { ...bundle.values, option0: true } }}
      />,
    );
    const current = within(screen.getByRole('alertdialog'));
    expect(await current.findByText(/Settings changed while/)).toBeVisible();
    expect(current.getByRole('button', { name: 'Save selected' })).toBeDisabled();
    expect(props.onSubmit).not.toHaveBeenCalled();
  });
  it('refreshes unrelated changes without overwriting them on the next save', async () => {
    bundle.values.other_wait = 120;
    bundle.catalog.push(entry('other_wait', 'limits', pair('Other wait', '其他等待')));
    const view = await open();
    const field = await screen.findByLabelText('Response wait');
    fireEvent.change(field, { target: { value: '145' } });
    bundle.revision = '2';
    bundle.values.other_wait = 175;
    api.patchSiteSettings.mockRejectedValueOnce(conflict);
    await view.user.click(save());
    await screen.findByText(/Other settings changed/);
    expect(screen.getByLabelText('Other wait')).toHaveValue(175);
    expect(field).toHaveValue(145);
    expect(api.patchSiteSettings).toHaveBeenCalledTimes(1);
    await view.user.click(save());
    await screen.findByText('Settings saved.');
    expect(api.patchSiteSettings.mock.calls[1][0]).toEqual({
      expected_revision: '2',
      values: { response_wait_seconds: 145 },
    });
  });

  it('reveals the right hidden legal document, keeps the whole draft, and rechecks after another change', async () => {
    const terms = 'legal_terms_override_zh';
    const saved = 'The other page\n' + 'second paragraph '.repeat(90) + 'at the end.';
    const mine = 'First line\n' + 'My long draft. '.repeat(80) + 'My last line.';
    bundle.values = {
      legal_privacy_override_en: 'Privacy',
      [terms]: 'Old terms',
      legal_terms_override_en: 'Terms',
      legal_privacy_override_zh: 'Other privacy',
    };
    bundle.catalog = Object.keys(bundle.values).map((key) => ({
      ...textEntry(key, key, 65536, 'legal'),
      type: 'text',
    }));
    const view = await open('/settings?group=legal');
    await screen.findByLabelText('legal_privacy_override_en');
    const search = screen.getByRole('searchbox');
    fireEvent.change(search, { target: { value: terms } });
    fireEvent.change(screen.getByLabelText(terms), { target: { value: mine } });
    fireEvent.change(search, { target: { value: '' } });
    expect(screen.getByLabelText(terms).closest('[inert]')).not.toBeNull();
    publish(view, '2', { [terms]: saved });
    await view.user.click(await screen.findByRole('button', { name: 'Review conflicts (1)' }));
    const editor = await screen.findByLabelText(terms);
    expect(editor).toHaveValue(mine);
    expect(editor).toHaveFocus();
    const compare = within(screen.getByRole('group', { name: 'Compare ' + terms }));
    expect(compare.getByText(/at the end\./).textContent).toEqual(saved);
    expect(compare.getByText(/My last line\./).textContent).toEqual(mine);
    expect(save()).toBeDisabled();
    await view.user.click(compare.getByRole('button', { name: 'Keep my edit' }));
    await view.user.click(save());
    const review = within(screen.getByRole('alertdialog'));
    publish(view, '3', { legal_terms_override_en: 'Another change' });
    expect(await review.findByText(/Settings changed while this window/)).toBeVisible();
    expect(review.getByRole('button', { name: 'Save all changes' })).toBeDisabled();
    await view.user.keyboard('{Escape}');
    expect(screen.getByLabelText(terms)).toHaveValue(mine);
    publish(view, '4', { [terms]: 'Newer terms' });
    await waitFor(() => expect(save()).toBeDisabled());
    await view.user.click(screen.getByRole('button', { name: 'Use saved value' }));
    expect(screen.getByLabelText(terms)).toHaveValue('Newer terms');
    expect(screen.queryByRole('button', { name: 'Save all changes' })).toBeNull();
    expect(api.patchSiteSettings).not.toHaveBeenCalled();
  });

  it('does not restore a draft edited back to its starting value when another tab saves', async () => {
    const view = await open();
    const field = await screen.findByLabelText('Response wait');
    fireEvent.change(field, { target: { value: '132' } });
    fireEvent.change(field, { target: { value: '130' } });
    publish(view, '2', { response_wait_seconds: 200 });
    await waitFor(() => expect(field).toHaveValue(200));
    expect(screen.queryByRole('button', { name: 'Save all changes' })).toBeNull();
  });

  it('retries only the read if a confirmed update could not be refreshed', async () => {
    const view = await open();
    const field = await screen.findByLabelText('Response wait');
    fireEvent.change(field, { target: { value: '145' } });
    api.getSiteConfigBundle.mockRejectedValueOnce(
      new ApiError('service_unavailable', 'No current values', 503),
    );
    await view.user.click(save());
    await screen.findByText(/Your changes were saved/);
    expect(field).toHaveValue(145);
    expect(screen.queryByRole('button', { name: 'Retry original save' })).toBeNull();
    await view.user.click(screen.getByRole('button', { name: view.i18n.t('common.retry') }));
    expect(await screen.findByText('Settings saved.')).toBeVisible();
    expect(api.patchSiteSettings).toHaveBeenCalledTimes(1);
  });

  it('uses the original operation after a lost reply and never replaces a later known value', async () => {
    const view = await open();
    const field = await screen.findByLabelText('Response wait');
    fireEvent.change(field, { target: { value: '145' } });
    api.patchSiteSettings.mockRejectedValueOnce(new ApiError('network_error', 'Lost reply', 0));
    bundle.values.response_wait_seconds = 145;
    bundle.revision = '2';
    await view.user.click(save());
    const retry = await screen.findByRole('button', { name: 'Retry original save' });
    expect(retry.closest('[role="alert"]')).toHaveFocus();
    await view.user.tab();
    expect(retry).toHaveFocus();
    expect(field).toBeDisabled();
    publish(view, '3', { response_wait_seconds: 165 });
    const seen: number[] = [];
    const unsubscribe = view.queryClient.getQueryCache().subscribe(() => {
      const latest = view.queryClient.getQueryData<SiteConfigBundle>(adminCoreKeys.settings);
      if (latest) seen.push(Number(latest.values.response_wait_seconds));
    });
    api.patchSiteSettings.mockResolvedValueOnce({ revision: '2' });
    await view.user.click(retry);
    const confirmation = await screen.findByText(/including later changes/);
    await waitFor(() => expect(confirmation).toHaveFocus());
    unsubscribe();
    expect(seen.length).toBeGreaterThan(0);
    expect(new Set(seen)).toEqual(new Set([165]));
    expect(field).toHaveValue(165);
    expect(api.patchSiteSettings.mock.calls[1]).toEqual(api.patchSiteSettings.mock.calls[0]);
  });
});

describe('Discord access rules', () => {
  const serverId = '112233445566778899';
  const roleId = '998877665544332211';
  async function editor(
    withBot: boolean,
    issues: { retry_at?: number; unavailable_guilds?: string[] } = {},
  ) {
    bundle.values = { discord_access_rules: '' };
    bundle.catalog = [
      {
        ...entry(
          'discord_access_rules',
          'access',
          pair('Discord access rules', 'Discord 准入条件'),
        ),
        type: 'string',
        minimum: 0,
        maximum: 65536,
        step: null,
        unit: pair('UTF-8 bytes', 'UTF-8 字节'),
        raw_default: '',
        effective_fallback: '',
      },
    ];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        Response.json({
          ...issues,
          configured: withBot,
          connected: withBot,
          allowed: bundle.revision === '2' ? 5 : 2,
          denied: bundle.revision === '2' ? 0 : 3,
          unknown: 0,
          last_event_at: 0,
          last_check_at: 0,
          guild: url.includes('guild_id=' + serverId)
            ? {
                id: serverId,
                name: 'Library',
                roles: [
                  { id: roleId, name: 'Reader' },
                  { id: '20', name: 'Staff' },
                ],
              }
            : undefined,
        }),
      ),
    );
    const view = await renderWithProviders(<SettingsPage />, { station: 'admin', role: 'admin' });
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture' } });
    fireEvent.change(await screen.findByLabelText('Server ID'), { target: { value: serverId } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Role ID' }), {
      target: { value: roleId },
    });
    return view.user;
  }
  afterEach(() => vi.unstubAllGlobals());

  it('shows bot retry time and names for affected servers while manual edits remain available', async () => {
    const user = await editor(true, {
      retry_at: 1_900_000_000,
      unavailable_guilds: [serverId, '77'],
    });
    await user.type(screen.getByLabelText('Server name'), 'Library');
    expect(await screen.findByText(/Discord is rate limiting requests/)).toBeVisible();
    expect(screen.getByText('Library · 112233445566778899')).toBeVisible();
    expect(screen.getByText('77')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Save all changes' })).toBeEnabled();
  });
  it('shows the recomputed decision counts after saving without repeating a name lookup', async () => {
    const user = await editor(true);
    await user.selectOptions(screen.getByLabelText('Verification'), 'query');
    await user.click(await screen.findByRole('button', { name: 'Look up names' }));
    await user.click(await screen.findByRole('button', { name: 'Use Discord names' }));
    const stats = () => screen.getByRole('status', { name: 'Saved rules' });
    expect(stats()).toHaveTextContent(/Eligible\s*2\s*Ineligible\s*3\s*Pending\s*0/);
    await user.click(screen.getByRole('button', { name: 'Save all changes' }));
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Save all changes' }),
    );
    await waitFor(() =>
      expect(stats()).toHaveTextContent(/Eligible\s*5\s*Ineligible\s*0\s*Pending\s*0/),
    );
    await user.selectOptions(screen.getByLabelText('Verification'), 'login');
    await user.click(screen.getByRole('button', { name: 'Save all changes' }));
    const review = screen.getByRole('alertdialog');
    expect(review).toHaveAccessibleDescription(/clears the stored membership results/);
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Clear access rules' }));
    await user.click(screen.getByRole('button', { name: 'Save all changes' }));
    expect(screen.getByRole('alertdialog')).toHaveAccessibleDescription(
      /unable to sign in.+clears the stored membership results/,
    );
    expect(
      vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes('guild_id=')),
    ).toHaveLength(1);
  });
  it('saves hand-entered names and presents the change without JSON', async () => {
    const user = await editor(false);
    await screen.findByText('No bot configured. Sign-in checks still work.');
    await user.type(screen.getByLabelText('Server name'), 'Library');
    await user.type(screen.getByLabelText('Role name'), 'Reader');
    await user.click(screen.getByRole('button', { name: 'Save all changes' }));
    const review = within(screen.getByRole('alertdialog'));
    expect(review.getByText(/Reader · 998877665544332211/)).toBeInTheDocument();
    expect(review.queryByText(/guild_id/)).not.toBeInTheDocument();
    await user.click(review.getByRole('button', { name: 'Save all changes' }));
    await waitFor(() => expect(api.patchSiteSettings).toHaveBeenCalledTimes(1));
    const saved = JSON.parse(api.patchSiteSettings.mock.calls[0][0].values.discord_access_rules);
    expect(saved.guilds).toEqual([
      { id: serverId, name: 'Library', mode: 'login', roles: [{ id: roleId, name: 'Reader' }] },
    ]);
    expect(saved.rule.children[0]).toEqual({ op: 'role', guild_id: serverId, role_id: roleId });
  });
  it('loads names for a pasted role, combines servers, and guards against admitting outsiders', async () => {
    const user = await editor(true);
    await user.click(await screen.findByRole('button', { name: 'Look up names' }));
    await user.click(await screen.findByRole('button', { name: 'Use Discord names' }));
    expect(screen.getByLabelText('Role name')).toHaveValue('Reader');
    await user.selectOptions(screen.getByLabelText('Condition'), 'excluded');
    expect(screen.getByRole('button', { name: 'Save all changes' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Add server' }));
    fireEvent.change(screen.getAllByLabelText('Server ID')[1], { target: { value: '77' } });
    await user.selectOptions(screen.getAllByLabelText('Verification')[1], 'events');
    await user.click(screen.getByRole('button', { name: 'Add group' }));
    await user.selectOptions(screen.getAllByLabelText('Condition')[1], 'member');
    await user.selectOptions(screen.getAllByLabelText('Server')[1], '1');
    await user.click(screen.getByRole('button', { name: 'Save all changes' }));
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Save all changes' }),
    );
    await waitFor(() => expect(api.patchSiteSettings).toHaveBeenCalledTimes(1));
    const saved = JSON.parse(api.patchSiteSettings.mock.calls[0][0].values.discord_access_rules);
    expect(saved.guilds[0].roles).toEqual([{ id: roleId, name: 'Reader' }]);
    expect(saved.guilds[1].mode).toBe('events');
    expect(saved.rule).toEqual({
      op: 'all',
      children: [
        { op: 'role', guild_id: serverId, role_id: roleId, negate: true },
        { op: 'any', children: [{ op: 'member', guild_id: '77' }] },
      ],
    });
  });
});

describe('site settings discovery and saving', () => {
  it('updates the cached administrator artwork policy only after saving', async () => {
    bundle.values = { artwork_r18_disabled: false };
    bundle.catalog = [
      {
        ...entry(
          'artwork_r18_disabled',
          'activities',
          pair('Disable R-18 artwork', '禁用 R-18 美术'),
        ),
        type: 'boolean',
        unit: null,
        minimum: null,
        maximum: null,
        step: null,
        raw_default: true,
        effective_fallback: true,
      },
    ];
    const view = await renderWithProviders(<SettingsPage />, {
      station: 'admin',
      role: 'admin',
      route: '/settings?group=activities',
    });
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture' } });
    const key = ['public-config', '/admin/api/config'];
    const previous = { siteName: 'Fixture', artworkR18Disabled: false };
    view.queryClient.setQueryData(key, previous);
    await view.user.click(await screen.findByRole('button', { name: 'Restore default' }));
    expect(view.queryClient.getQueryData(key)).toEqual(previous);
    await view.user.click(screen.getByRole('button', { name: 'Save all changes' }));
    await screen.findByText('Settings saved.');
    expect(view.queryClient.getQueryData(key)).toEqual({ ...previous, artworkR18Disabled: true });
  });

  it('searches immediately and resets without discarding setting edits', async () => {
    const view = await renderWithProviders(<SettingsPage />, { station: 'admin', role: 'admin' });
    const field = await screen.findByLabelText('Response wait');
    await view.user.clear(field);
    await view.user.type(field, '150');
    const search = screen.getByRole('searchbox');
    await view.user.type(search, 'no matching setting');
    expect(screen.queryByLabelText('Response wait')).not.toBeInTheDocument();
    await view.user.keyboard('{Enter}');
    expect(screen.queryByLabelText('Response wait')).not.toBeInTheDocument();
    await view.user.click(screen.getByRole('button', { name: 'Reset' }));
    expect(search).toHaveValue('');
    expect(screen.getByLabelText('Response wait')).toHaveValue(150);
    expect(api.patchSiteSettings).not.toHaveBeenCalled();
  });

  it.each(['en', 'zh'] as const)('edits both user concurrency defaults in %s', async (locale) => {
    const heavy = pair('Default heavy concurrency per user', '单用户重型并发默认值');
    const light = pair('Default light concurrency per user', '单用户轻型并发默认值');
    bundle.values = { default_concurrency_per_user: 5, default_light_concurrency_per_user: 15 };
    bundle.catalog = [
      { key: 'default_concurrency_per_user', title: heavy, value: 5 },
      { key: 'default_light_concurrency_per_user', title: light, value: 15 },
    ].map(({ key, title, value }) => ({
      ...entry(key, 'limits', title),
      raw_default: value,
      effective_fallback: value,
      maximum: 100000,
      unit: pair('requests', '请求'),
    }));
    const view = await renderWithProviders(<SettingsPage />, {
      station: 'admin',
      role: 'admin',
      locale,
    });
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture' } });
    const heavyInput = await screen.findByLabelText(heavy[locale]);
    const lightInput = screen.getByLabelText(light[locale]);
    expect(heavyInput).toHaveValue(5);
    expect(lightInput).toHaveValue(15);
    await view.user.clear(heavyInput);
    await view.user.type(heavyInput, '7');
    await view.user.clear(lightInput);
    await view.user.type(lightInput, '21');
    await view.user.click(
      screen.getByRole('button', { name: locale === 'en' ? 'Save all changes' : '保存所有修改' }),
    );
    await waitFor(() => expect(api.patchSiteSettings).toHaveBeenCalledTimes(1));
    expect(api.patchSiteSettings.mock.calls[0][0]).toEqual({
      expected_revision: '1',
      values: { default_concurrency_per_user: 7, default_light_concurrency_per_user: 21 },
    });
  });

  it('discovers and saves the light charity default from the backend catalog', async () => {
    bundle.values = { default_light_rpm_per_user: 30 };
    bundle.catalog = [
      {
        ...entry(
          'default_light_rpm_per_user',
          'limits',
          pair('Light charity requests per minute per user', '单用户每分钟轻型公益请求上限'),
        ),
        raw_default: 30,
        effective_fallback: 30,
        maximum: 4096,
        unit: pair('requests/minute', '次/分钟'),
      },
    ];
    const view = await renderWithProviders(<SettingsPage />, { station: 'admin', role: 'admin' });
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture' } });
    const input = await screen.findByLabelText('Light charity requests per minute per user');
    await view.user.clear(input);
    await view.user.type(input, '45');
    await view.user.click(screen.getByRole('button', { name: 'Save all changes' }));
    await waitFor(() => expect(api.patchSiteSettings).toHaveBeenCalledTimes(1));
    expect(api.patchSiteSettings.mock.calls[0][0]).toEqual({
      expected_revision: '1',
      values: { default_light_rpm_per_user: 45 },
    });
  });

  it('restores a default in the draft and saves only through the save bar', async () => {
    const view = await renderWithProviders(<SettingsPage />, { station: 'admin', role: 'admin' });
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture' } });
    expect(await screen.findByLabelText('Response wait')).toHaveValue(130);
    expect(screen.getByText('Custom value')).toBeVisible();
    expect(screen.queryByText('Unsaved')).toBeNull();
    await view.user.click(screen.getByRole('button', { name: 'Restore default' }));
    expect(screen.getByLabelText('Response wait')).toHaveValue(120);
    expect(screen.queryByText('Custom value')).toBeNull();
    expect(screen.getByText('Unsaved')).toBeVisible();
    expect(api.patchSiteSettings).not.toHaveBeenCalled();
    await view.user.click(screen.getByRole('button', { name: 'Save all changes' }));
    await waitFor(() => expect(api.patchSiteSettings).toHaveBeenCalledTimes(1));
    expect(api.patchSiteSettings.mock.calls[0][0]).toEqual({
      expected_revision: '1',
      values: { response_wait_seconds: 120 },
    });
  });
  it('opens legal text before mounting credential forms and isolates search autofill', async () => {
    bundle.catalog.push({
      ...entry('legal_terms_override_zh', 'legal', pair('Terms in Chinese', '中文服务条款')),
      type: 'text',
      unit: null,
      minimum: null,
      maximum: 100000,
      step: null,
      raw_default: '',
      effective_fallback: '',
    });
    bundle.values.legal_terms_override_zh = 'Reviewable terms';
    const view = await renderWithProviders(<SettingsPage />, { station: 'admin', role: 'admin' });
    await screen.findByLabelText('Response wait');
    expect(screen.queryByLabelText('Hold password')).toBeNull();
    const search = screen.getByRole('searchbox');
    expect(search).toHaveAttribute('autocomplete', 'off');
    expect(search.closest('form')).toBe(screen.getByRole('search'));
    await view.user.type(search, 'unmatched prior search');
    await view.user.keyboard('{Enter}');
    await view.user.click(screen.getByRole('button', { name: 'Legal text' }));
    expect(search).toHaveValue('');
    expect(screen.getByLabelText('Terms in Chinese')).toHaveValue('Reviewable terms');
    expect(screen.queryByLabelText('Hold password')).toBeNull();
    await view.user.click(screen.getByRole('button', { name: /^Legal holds$/ }));
    expect(screen.getByLabelText('Hold password')).toBeVisible();
    expect(search.closest('form')!.contains(screen.getByLabelText('Hold password'))).toBe(false);
  });
  it.each(['en', 'zh'] as const)(
    'reveals searched settings and keeps an edited field visible in %s',
    async (locale) => {
      const view = await renderWithProviders(<SettingsPage />, {
        station: 'admin',
        role: 'admin',
        locale,
      });
      view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture' } });
      const label = locale === 'en' ? 'Response wait' : '响应等待';
      expect(await screen.findByLabelText(label)).toHaveValue(130);
      const search = screen.getByRole('searchbox');
      await view.user.type(search, label);
      await view.user.keyboard('{Enter}');
      const field = screen.getByLabelText(label);
      expect(field).toHaveValue(130);
      await view.user.clear(field);
      await view.user.type(field, '150');
      await view.user.clear(search);
      await view.user.keyboard('{Enter}');
      expect(screen.getByLabelText(label)).toHaveValue(150);
      await view.user.click(
        screen.getByRole('button', { name: locale === 'en' ? 'Save all changes' : '保存所有修改' }),
      );
      await screen.findByText(locale === 'en' ? 'Settings saved.' : '设置已保存。');
      expect(api.patchSiteSettings).toHaveBeenCalledTimes(1);
      expect(api.patchSiteSettings.mock.calls[0][0]).toEqual({
        expected_revision: '1',
        values: { response_wait_seconds: 150 },
      });
      await view.user.type(search, label);
      await view.user.keyboard('{Enter}');
      await view.user.clear(screen.getByLabelText(label));
      expect(screen.queryByText(locale === 'en' ? 'Settings saved.' : '设置已保存。')).toBeNull();
      expect(screen.getByRole('alert')).toBeInTheDocument();
    },
  );

  it('keeps a rejected draft visible for correction', async () => {
    api.patchSiteSettings.mockRejectedValueOnce(new Error('Rejected save'));
    const view = await renderWithProviders(<SettingsPage />, { station: 'admin', role: 'admin' });
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture' } });
    await view.user.type(await screen.findByRole('searchbox'), 'Response wait');
    await view.user.keyboard('{Enter}');
    const field = screen.getByLabelText('Response wait');
    await view.user.clear(field);
    await view.user.type(field, '151');
    await view.user.click(screen.getByRole('button', { name: 'Save all changes' }));
    await waitFor(() => expect(api.patchSiteSettings).toHaveBeenCalledTimes(1));
    await screen.findByRole('alert');
    expect(screen.getByLabelText('Response wait')).toHaveValue(151);
  });
  it('retains edits across groups and confirms settings requiring care', async () => {
    bundle.catalog.push(entry('access_wait', 'access', pair('Access wait', '访问等待')));
    bundle.values.access_wait = 120;
    const view = await renderWithProviders(<SettingsPage />, {
      station: 'admin',
      role: 'admin',
      route: '/settings?group=limits',
    });
    view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture' } });
    const field = await screen.findByLabelText('Response wait');
    await view.user.clear(field);
    await view.user.type(field, '150');
    await view.user.click(screen.getByRole('button', { name: 'Access' }));
    expect(screen.queryByLabelText('Response wait')).toBeNull();
    await view.user.clear(screen.getByLabelText('Access wait'));
    await view.user.type(screen.getByLabelText('Access wait'), '140');
    await view.user.type(screen.getByRole('searchbox'), 'response_wait');
    await view.user.keyboard('{Enter}');
    expect(screen.getByLabelText('Response wait')).toHaveValue(150);
    await view.user.clear(screen.getByRole('searchbox'));
    await view.user.keyboard('{Enter}');
    expect(screen.getByLabelText('Access wait')).toHaveValue(140);
    await view.user.click(screen.getByRole('button', { name: 'Save all changes' }));
    expect(api.patchSiteSettings).not.toHaveBeenCalled();
    const dialog = screen.getByRole('alertdialog');
    await view.user.click(within(dialog).getByRole('button', { name: 'Save all changes' }));
    await waitFor(() => expect(api.patchSiteSettings).toHaveBeenCalledTimes(1));
    expect(api.patchSiteSettings.mock.calls[0][0]).toEqual({
      expected_revision: '1',
      values: { response_wait_seconds: 150, access_wait: 140 },
    });
  });

  it('allows discarding invalid edits while saving is disabled', async () => {
    const view = await renderWithProviders(<SettingsPage />, { station: 'admin', role: 'admin' });
    await view.user.clear(await screen.findByLabelText('Response wait'));
    expect(screen.getByRole('button', { name: 'Save all changes' })).toBeDisabled();
    await view.user.click(screen.getByRole('button', { name: 'Discard changes' }));
    expect(screen.getByLabelText('Response wait')).toHaveValue(130);
    expect(screen.queryByRole('button', { name: 'Save all changes' })).toBeNull();
    expect(api.patchSiteSettings).not.toHaveBeenCalled();
  });

  it('keeps independent form drafts when switching groups or searching', async () => {
    const view = await renderWithProviders(<SettingsPage />, { station: 'admin', role: 'admin' });
    await screen.findByLabelText('Response wait');
    await view.user.click(screen.getByRole('button', { name: /^Legal holds$/ }));
    await view.user.type(screen.getByLabelText('Hold password'), 'saved locally');
    await view.user.click(screen.getByRole('button', { name: 'Limits' }));
    expect(screen.getByLabelText('Hold password')).not.toBeVisible();
    await view.user.click(screen.getByRole('button', { name: /^Legal holds$/ }));
    await view.user.type(screen.getByRole('searchbox'), 'Response wait');
    await view.user.keyboard('{Enter}');
    expect(screen.getByLabelText('Hold password')).not.toBeVisible();
    await view.user.clear(screen.getByRole('searchbox'));
    await view.user.keyboard('{Enter}');
    expect(screen.getByLabelText('Hold password')).toHaveValue('saved locally');
    expect(api.patchSiteSettings).not.toHaveBeenCalled();
  });
});

it('edits the catalog-driven redemption ban policy including a zero threshold', async () => {
  const values = {
    redemption_ban_threshold: 5,
    redemption_ban_window_seconds: 86400,
    redemption_ban_duration_seconds: 86400,
  };
  const names = {
    redemption_ban_threshold: pair('Redemption ban threshold', '兑换码违规封禁阈值'),
    redemption_ban_window_seconds: pair('Redemption window', '兑换码违规窗口'),
    redemption_ban_duration_seconds: pair('Redemption ban duration', '兑换码违规封禁时长'),
  };
  bundle.values = { ...bundle.values, ...values };
  for (const key of Object.keys(values) as (keyof typeof values)[]) {
    const threshold = key === 'redemption_ban_threshold';
    bundle.catalog.push({
      ...entry(key, 'abuse', names[key]),
      minimum: threshold ? 0 : 1,
      maximum: threshold ? 4096 : 316224000,
      raw_default: values[key],
      effective_fallback: values[key],
      unit: threshold ? pair('submissions', '次') : pair('seconds', '秒'),
      zero_semantics: threshold
        ? pair('Disable redemption bans.', '关闭兑换码自动封禁。')
        : pair('Not allowed.', '不可为零。'),
    });
  }
  const view = await renderWithProviders(<SettingsPage />, {
    station: 'admin',
    role: 'admin',
    route: '/settings?group=abuse',
  });
  view.queryClient.setQueryData(['admin', 'session'], { admin: { username: 'fixture' } });
  const threshold = await screen.findByLabelText('Redemption ban threshold');
  expect(threshold).toHaveValue(5);
  expect(threshold).toHaveAttribute('max', '4096');
  expect(screen.getByLabelText('Redemption window')).toHaveValue(86400);
  expect(screen.getByLabelText('Redemption ban duration')).toHaveAttribute('max', '316224000');
  await view.user.clear(threshold);
  await view.user.type(threshold, '0');
  await view.user.click(screen.getByRole('button', { name: 'Save all changes' }));
  await view.user.click(
    within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Save all changes' }),
  );
  await waitFor(() => expect(api.patchSiteSettings).toHaveBeenCalledTimes(1));
  expect(api.patchSiteSettings.mock.calls[0][0]).toEqual({
    expected_revision: '1',
    values: { redemption_ban_threshold: 0 },
  });
});

describe('setting error navigation', () => {
  it.each(['en', 'zh'] as const)(
    'locates a hidden error once and retains category drafts (%s)',
    async (locale) => {
      bundle.catalog.push(entry('identity_wait', 'identity', pair('Identity wait', '标识等待')));
      bundle.values.identity_wait = 120;
      const view = await renderWithProviders(<SettingsPage />, {
        station: 'admin',
        role: 'admin',
        locale,
        route: '/settings?group=limits',
      });
      const fieldLabel = locale === 'en' ? 'Response wait' : '响应等待';
      const field = await screen.findByLabelText(fieldLabel);
      await view.user.clear(field);
      const category = screen.getByRole('combobox', {
        name: view.i18n.t('admin.settings.navigation'),
      });
      await view.user.selectOptions(category, 'identity');
      expect(screen.queryByLabelText(fieldLabel)).not.toBeInTheDocument();
      const summary = screen.getByRole('alert');
      expect(summary).toHaveTextContent(view.i18n.t('admin.settings.correctErrors'));
      expect(
        screen.getByRole('button', { name: locale === 'en' ? 'Save all changes' : '保存所有修改' }),
      ).toBeDisabled();
      await view.user.click(within(summary).getByRole('button', { name: new RegExp(fieldLabel) }));
      const returned = await screen.findByLabelText(fieldLabel);
      await waitFor(() => expect(returned).toHaveFocus());
      await view.user.type(returned, '150');
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      await view.user.selectOptions(category, 'identity');
      await view.user.selectOptions(category, 'limits');
      expect(screen.getByLabelText(fieldLabel)).toHaveValue(150);
      expect(category).toHaveFocus();
      expect(screen.getByLabelText(fieldLabel)).not.toHaveFocus();
      const search = screen.getByRole('searchbox');
      await view.user.clear(screen.getByLabelText(fieldLabel));
      await view.user.type(search, 'Identity wait');
      await view.user.keyboard('{Enter}');
      expect(screen.queryByLabelText(fieldLabel)).not.toBeInTheDocument();
      await view.user.click(
        within(screen.getByRole('alert')).getByRole('button', { name: new RegExp(fieldLabel) }),
      );
      await waitFor(() => expect(screen.getByLabelText(fieldLabel)).toHaveFocus());
      expect(search).toHaveValue('');
      expect(api.patchSiteSettings).not.toHaveBeenCalled();
    },
  );
});
