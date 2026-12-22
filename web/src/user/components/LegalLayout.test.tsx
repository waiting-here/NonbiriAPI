import { useTranslation } from 'react-i18next';
import { act, screen, within, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderWithProviders } from '../../../test/unit/support';
import { LegalLayout, LegalParagraphs } from './LegalLayout';
import { LegalSections } from './LegalSections';

describe('legal navigation', () => {
  it('uses real override headings, retains safe text blocks and stable anchors on rerender', async () => {
    const document = (
      <LegalLayout documentKey="privacy">
        <LegalSections
          override={
            '## Data\nSafe <script> text\n### Retention\n- One\n- Two\n\n**Bounded retention**\n\n| Data | Duration |\n| --- | --- |\n| Logs | 30 days |\n\n[Contact](https://example.test/contact)'
          }
        />
      </LegalLayout>
    );
    const view = await renderWithProviders(document, {
      station: 'user',
      role: 'user',
      locale: 'en',
    });
    await waitFor(() => expect(screen.getAllByRole('link', { name: 'Data' })).toHaveLength(3));
    expect(screen.getByRole('heading', { name: 'Data' })).toHaveAttribute('tabindex', '-1');
    expect(screen.getByRole('heading', { name: 'Retention' })).toBeVisible();
    expect(screen.getByText('Safe <script> text')).toBeVisible();
    expect(view.container.querySelector('script')).toBeNull();
    expect(view.container.querySelector('.legal-markdown strong')).toHaveTextContent(
      'Bounded retention',
    );
    expect(screen.getByRole('cell', { name: '30 days' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Contact' })).toHaveAttribute(
      'href',
      'https://example.test/contact',
    );
    const body = view.container.querySelector('.legal-layout__body')!;
    expect(
      within(body as HTMLElement)
        .getAllByRole('heading')
        .map((heading) => heading.id),
    ).toEqual(['privacy-section-1', 'privacy-section-2']);
    view.rerender(document);
    expect(body.querySelectorAll('.legal-heading-anchor')).toHaveLength(2);
    await view.i18n.changeLanguage('zh');
    await waitFor(() => expect(screen.getByRole('heading', { name: '目录' })).toBeInTheDocument());
    expect(body.querySelectorAll('.legal-heading-anchor')).toHaveLength(2);
  });
});

it.each([
  ['published', 'Changes and contact', 'contact'],
  ['published', '变更与联系', 'contact'],
  ['published', '使用规则', 'appeal'],
  ['template', 'Changes and contact', 'template'],
] as const)(
  'helps visitors find %s terms without changing numbered links (%s)',
  async (help, label, expected) => {
    const url = window.location.href;
    try {
      window.history.replaceState(null, '', '/terms#contact');
      const view = await renderWithProviders(
        <LegalLayout documentKey="terms" help={help}>
          <h2>Appeals</h2>
          <p>Ask for review</p>
          <h3>{label}</h3>
          <p>Example</p>
        </LegalLayout>,
        { station: 'user', role: 'user', locale: 'en' },
      );
      const appeal = screen.getByRole('heading', { name: 'Appeals' });
      const contact = screen.getByRole('heading', { name: label });
      expect(contact).toHaveAttribute('id', 'terms-section-2');
      if (expected === 'template') {
        expect(contact).not.toHaveFocus();
        expect(appeal).not.toHaveFocus();
        expect(screen.getByText(view.i18n.t('user.legal.helpTemplate'))).toBeVisible();
      } else expect(expected === 'contact' ? contact : appeal).toHaveFocus();
    } finally {
      window.history.replaceState(null, '', url);
    }
  },
);

function TranslatedLegal() {
  const { t } = useTranslation();
  return (
    <LegalLayout documentKey="privacy">
      <h2>{t('user.legal.privacy.operatorTitle')}</h2>
      <p>{t('user.legal.privacy.operatorBody')}</p>
    </LegalLayout>
  );
}

it('updates the directory when translated body headings change without duplicating anchors', async () => {
  const view = await renderWithProviders(<TranslatedLegal />, {
    station: 'user',
    role: 'user',
    locale: 'en',
  });
  const english = view.i18n.t('user.legal.privacy.operatorTitle');
  await waitFor(() => expect(screen.getAllByRole('link', { name: english })).toHaveLength(3));
  await act(async () => {
    await view.i18n.changeLanguage('zh');
  });
  const chinese = view.i18n.t('user.legal.privacy.operatorTitle');
  expect(chinese).not.toBe(english);
  await waitFor(() => expect(screen.getAllByRole('link', { name: chinese })).toHaveLength(3));
  expect(screen.queryByRole('link', { name: english })).not.toBeInTheDocument();
  expect(view.container.querySelectorAll('.legal-heading-anchor')).toHaveLength(1);
  expect(view.container.querySelector('.legal-layout__body h2')).toHaveAttribute(
    'id',
    'privacy-section-1',
  );
});

it('preserves shared heading links when a named section is added between paragraphs', async () => {
  const view = await renderWithProviders(
    <LegalLayout documentKey="privacy">
      <h2>Account data</h2>
      <h2 data-legal-anchor="privacy-participation">Active accounts</h2>
      <LegalParagraphs>{'Your own dates.\n\nThe site counts.'}</LegalParagraphs>
      <h2>Other settings</h2>
    </LegalLayout>,
    { station: 'user', role: 'user', locale: 'en' },
  );
  const body = view.container.querySelector('.legal-layout__body')!;
  await waitFor(() =>
    expect(Array.from(body.querySelectorAll('h2'), (node) => node.id)).toEqual([
      'privacy-section-1',
      'privacy-participation',
      'privacy-section-2',
    ]),
  );
  expect(Array.from(body.querySelectorAll('p'), (node) => node.textContent)).toEqual([
    'Your own dates.',
    'The site counts.',
  ]);
});
