import { useTranslation } from 'react-i18next';
import { PageHeader } from '@shared/components/States';
import { Note } from '@shared/components/ui';
import { usePublicConfig } from '@shared/query/publicConfig';
import { LegalLayout, LegalParagraphs } from '../components/LegalLayout';
import { FeatureCopy } from '@shared/i18n/FeatureCopy';
import { termsCopy } from '../i18n/legalCopy';
import { LegalSections } from '../components/LegalSections';

export function TermsPage() {
  return (
    <FeatureCopy catalog={termsCopy}>
      <TermsPageContent />
    </FeatureCopy>
  );
}

function TermsPageContent() {
  const { t, i18n } = useTranslation();
  const config = usePublicConfig();
  const locale = i18n.language.startsWith('en') ? 'en' : 'zh';
  const override =
    locale === 'en' ? config.data?.legalTermsOverrideEn : config.data?.legalTermsOverrideZh;
  const hasOverride = Boolean(override);
  const authoritative = config.data?.legalAuthoritativeLocale ?? '';
  const authoritativeName = authoritative ? t(`user.legal.localeName.${authoritative}`) : '';

  return (
    <article className="page legal-copy nb-stack">
      <PageHeader
        eyebrow={t('app.name')}
        title={t('user.legal.terms.title')}
        description={t('user.legal.terms.intro')}
      />
      {!hasOverride ? <Note>{t('user.legal.terms.notice')}</Note> : null}
      {authoritative ? (
        <Note>{t('user.legal.authoritativeNotice', { locale: authoritativeName })}</Note>
      ) : null}
      <LegalLayout documentKey="terms">
        {hasOverride && override ? (
          <LegalSections override={override} />
        ) : (
          <>
            <section>
              <h2>{t('user.legal.terms.operatorTitle')}</h2>
              <LegalParagraphs>{t('user.legal.terms.operatorBody')}</LegalParagraphs>
            </section>
            <section>
              <h2>{t('user.legal.terms.accessTitle')}</h2>
              <LegalParagraphs>{t('user.legal.terms.accessBody')}</LegalParagraphs>
            </section>
            <section>
              <h2>{t('user.legal.terms.useTitle')}</h2>
              <LegalParagraphs>{t('user.legal.terms.useBody')}</LegalParagraphs>
            </section>
            <section>
              <h2>{t('user.legal.terms.upstreamTitle')}</h2>
              <LegalParagraphs>{t('user.legal.terms.upstreamBody')}</LegalParagraphs>
            </section>
            <section>
              <h2>{t('user.legal.terms.credentialsTitle')}</h2>
              <LegalParagraphs>{t('user.legal.terms.credentialsBody')}</LegalParagraphs>
            </section>
            <section>
              <h2>{t('user.legal.terms.availabilityTitle')}</h2>
              <LegalParagraphs>{t('user.legal.terms.availabilityBody')}</LegalParagraphs>
            </section>
            <section>
              <h2>{t('user.legal.terms.donationTitle')}</h2>
              <LegalParagraphs>{t('user.legal.terms.donationBody')}</LegalParagraphs>
              <LegalParagraphs>{t('user.legal.terms.donationReviewBody')}</LegalParagraphs>
            </section>
            <section>
              <h2>{t('user.legal.terms.imageTitle')}</h2>
              <LegalParagraphs>{t('user.legal.terms.imageBody')}</LegalParagraphs>
            </section>
            <section>
              <h2>{t('user.legal.terms.fatFishTitle')}</h2>
              <LegalParagraphs>{t('user.legal.terms.fatFishBody')}</LegalParagraphs>
            </section>
            <section>
              <h2>{t('user.legal.terms.gachaTitle')}</h2>
              <LegalParagraphs>{t('user.legal.terms.gachaBody')}</LegalParagraphs>
            </section>
            <section>
              <h2>{t('user.legal.terms.adultArtworkTitle')}</h2>
              <LegalParagraphs>{t('user.legal.terms.adultArtworkBody')}</LegalParagraphs>
            </section>
            <section>
              <h2>{t('user.legal.terms.aiPlayersTitle')}</h2>
              <LegalParagraphs>{t('user.legal.terms.aiPlayersBody')}</LegalParagraphs>
            </section>
            <section>
              <h2>{t('user.legal.terms.inactivityTitle')}</h2>
              <LegalParagraphs>{t('user.legal.terms.inactivityBody')}</LegalParagraphs>
            </section>
            <section>
              <h2>{t('user.legal.terms.dataTitle')}</h2>
              <LegalParagraphs>{t('user.legal.terms.dataBody')}</LegalParagraphs>
            </section>
            <section>
              <h2>{t('user.legal.terms.suspensionTitle')}</h2>
              <LegalParagraphs>{t('user.legal.terms.suspensionBody')}</LegalParagraphs>
            </section>
            <section>
              <h2>{t('user.legal.terms.liabilityTitle')}</h2>
              <LegalParagraphs>{t('user.legal.terms.liabilityBody')}</LegalParagraphs>
            </section>
            <section>
              <h2>{t('user.legal.terms.ipTitle')}</h2>
              <LegalParagraphs>{t('user.legal.terms.ipBody')}</LegalParagraphs>
            </section>
            <section>
              <h2>{t('user.legal.terms.changesTitle')}</h2>
              <LegalParagraphs>{t('user.legal.terms.changesBody')}</LegalParagraphs>
            </section>
          </>
        )}
      </LegalLayout>
    </article>
  );
}
