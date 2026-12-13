import { useTranslation } from 'react-i18next';
import { FeatureCopy } from '@shared/i18n/FeatureCopy';
import { useLegalConfig } from '@shared/query/publicConfig';
import { LegalDocument, LegalParagraphs } from '../components/LegalLayout';
import { termsCopy } from '../i18n/legalCopy';

export function TermsPage() {
  const { t, i18n } = useTranslation();
  const config = useLegalConfig();
  const authoritative = config.data?.legalAuthoritativeLocale;
  const override = i18n.language.startsWith('en')
    ? config.data?.legalTermsOverrideEn
    : config.data?.legalTermsOverrideZh;
  return (
    <FeatureCopy catalog={termsCopy}>
      <LegalDocument
        documentKey="terms"
        config={config}
        override={override}
        authoritativeName={authoritative ? t(`user.legal.localeName.${authoritative}`) : ''}
      >
        <TermsTemplate />
      </LegalDocument>
    </FeatureCopy>
  );
}

function TermsTemplate() {
  const { t } = useTranslation();
  return (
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
  );
}
