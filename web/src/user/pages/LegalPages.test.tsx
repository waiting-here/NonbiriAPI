import { act, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../test/unit/support';
import { PrivacyPage } from './PrivacyPage';
import { TermsPage } from './TermsPage';

const site = {
  site_name: 'Site A',
  site_logo_url: '',
  charity_donation_notice_zh: '',
  charity_donation_notice_en: '',
  legal_authoritative_locale: 'zh',
  maintenance_mode: true,
  registration_open: false,
  artwork_r18_disabled: true,
  announcement_epoch: 'b1e_AAAAAAAAAAAAAAAAAAAAAA',
};

const published = {
  ...site,
  legal_privacy_override_en: 'Published privacy',
  legal_privacy_override_zh: '本站隐私政策',
  legal_terms_override_en: 'Published terms',
  legal_terms_override_zh: '',
};

it('explains expired sign-in cookies separately from the browser audit cookie in both templates', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({ ...published, legal_privacy_override_en: '', legal_privacy_override_zh: '' }),
    ),
  );
  const view = await renderWithProviders(<PrivacyPage />, { station: 'user' });
  await screen.findByText(/browser may keep the cookie/);
  expect(screen.getByText(/separate random browser cookie/)).toBeVisible();
  await act(async () => {
    await view.i18n.changeLanguage('zh');
  });
  expect(screen.getByText(/主动退出会清除登录 Cookie/)).toBeVisible();
  expect(screen.getByText(/用户站登录后另设随机 Cookie/)).toBeVisible();
});

it('shares one confirmed response between the legal pages and uses a template only for an empty translation', async () => {
  const fetch = vi.fn(async () => Response.json(published));
  vi.stubGlobal('fetch', fetch);
  const view = await renderWithProviders(<PrivacyPage />, { station: 'user' });
  await screen.findByText('Published privacy');
  expect(screen.queryByText(/Deployment template/)).toBeNull();
  view.rerender(<TermsPage />);
  expect(screen.getByText('Published terms')).toBeVisible();
  await act(async () => {
    await view.i18n.changeLanguage('zh');
  });
  expect(view.container.querySelector('.legal-layout__body')).toHaveTextContent(
    view.i18n.t('user.legal.terms.operatorTitle'),
  );
  view.rerender(<PrivacyPage />);
  expect(screen.getByText('本站隐私政策')).toBeVisible();
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith('/api/config', expect.anything());
});

it('never shows template paragraphs while loading or after an incomplete response and retains the last success', async () => {
  let release!: (value: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    release = resolve;
  });
  const fetch = vi
    .fn()
    .mockReturnValueOnce(pending)
    .mockResolvedValueOnce(Response.json(published))
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(Response.json({ ...published, legal_terms_override_en: 'New terms' }));
  vi.stubGlobal('fetch', fetch);
  const view = await renderWithProviders(<TermsPage />, { station: 'user' });
  const expectNoTemplate = () => {
    expect(view.container.querySelector('.legal-layout__body')).toBeNull();
    for (const key of ['intro', 'notice', 'operatorTitle', 'operatorBody']) {
      expect(view.container).not.toHaveTextContent(view.i18n.t('user.legal.terms.' + key));
    }
  };
  expect(screen.getByRole('status')).toBeVisible();
  expectNoTemplate();
  release(Response.json(site));
  const retry = await screen.findByRole('button', { name: 'Retry' });
  expectNoTemplate();
  expect(screen.getByRole('alert')).toHaveTextContent(view.i18n.t('user.legal.loadFailed'));
  await view.user.click(retry);
  await screen.findByText('Published terms');
  await act(async () => {
    await view.queryClient.invalidateQueries({ queryKey: ['public-config', '/api/config'] });
  });
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/last version/));
  expect(screen.getByText('Published terms')).toBeVisible();
  await view.user.click(screen.getByRole('button', { name: 'Retry' }));
  await screen.findByText('New terms');
  expect(screen.queryByRole('alert')).toBeNull();
});
