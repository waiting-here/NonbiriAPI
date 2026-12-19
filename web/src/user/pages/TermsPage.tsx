import { useTranslation } from 'react-i18next';
import { useLegalConfig } from '@shared/query/publicConfig';
import { LegalDocument, LegalParagraphs } from '../components/LegalLayout';

export function TermsPage() {
  const { t } = useTranslation();
  const config = useLegalConfig();
  const authoritative = config.data?.legalAuthoritativeLocale;
  return (
    <LegalDocument
      documentKey="terms"
      config={config}
      authoritativeName={authoritative ? t(`user.legal.localeName.${authoritative}`) : ''}
    >
      <TermsTemplate />
    </LegalDocument>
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
        <h2 data-legal-anchor="terms-billing">{t('user.legal.terms.billingTitle')}</h2>
        <LegalParagraphs>{t('user.legal.terms.billingBody')}</LegalParagraphs>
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
        <h2 data-legal-anchor="terms-games">{t('user.legal.terms.gamesTitle')}</h2>
        <LegalParagraphs>{t('user.legal.terms.gamesBody')}</LegalParagraphs>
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
