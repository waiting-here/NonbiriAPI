import { useTranslation } from 'react-i18next';
import { PageHeader } from '@shared/components/States';
import { Note } from '@shared/components/ui';
import { usePublicConfig } from '@shared/query/publicConfig';
import { LegalLayout, LegalParagraphs } from '../components/LegalLayout';
import { FeatureCopy } from '@shared/i18n/FeatureCopy';
import { privacyCopy } from '../i18n/legalCopy';
import { LegalSections } from '../components/LegalSections';

export function PrivacyPage() {
  return (
    <FeatureCopy catalog={privacyCopy}>
      <PrivacyPageContent />
    </FeatureCopy>
  );
}

function PrivacyPageContent() {
  const { t, i18n } = useTranslation();
  const config = usePublicConfig();
  const locale = i18n.language.startsWith('en') ? 'en' : 'zh';
  const override =
    locale === 'en' ? config.data?.legalPrivacyOverrideEn : config.data?.legalPrivacyOverrideZh;
  const hasOverride = Boolean(override);
  const authoritative = config.data?.legalAuthoritativeLocale ?? '';
  const authoritativeName = authoritative ? t(`user.legal.localeName.${authoritative}`) : '';

  return (
    <article className="page legal-copy nb-stack">
      <PageHeader
        eyebrow={t('app.name')}
        title={t('user.legal.privacy.title')}
        description={t('user.legal.privacy.intro')}
      />
      {!hasOverride ? <Note>{t('user.legal.privacy.notice')}</Note> : null}
      {authoritative ? (
        <Note>{t('user.legal.authoritativeNotice', { locale: authoritativeName })}</Note>
      ) : null}
      <LegalLayout documentKey="privacy">
        {hasOverride && override ? (
          <LegalSections override={override} />
        ) : (
          <>
            <section>
              <h2>{t('user.legal.privacy.operatorTitle')}</h2>
              <LegalParagraphs>{t('user.legal.privacy.operatorBody')}</LegalParagraphs>
            </section>
            <section>
              <h2>{t('user.legal.privacy.identityTitle')}</h2>
              <LegalParagraphs>{t('user.legal.privacy.identityBody')}</LegalParagraphs>
            </section>
            <section>
              <h2 data-legal-anchor="privacy-participation">
                {t('user.legal.privacy.participationTitle')}
              </h2>
              <LegalParagraphs>{t('user.legal.privacy.participationBody')}</LegalParagraphs>
            </section>
            <section>
              <h2>{t('user.legal.privacy.dataTitle')}</h2>
              <LegalParagraphs>{t('user.legal.privacy.dataBody')}</LegalParagraphs>
            </section>
            <section>
              <h2>{t('user.legal.privacy.economyTitle')}</h2>
              <LegalParagraphs>{t('user.legal.privacy.economyBody')}</LegalParagraphs>
              <LegalParagraphs>{t('user.legal.privacy.creditHistoryBody')}</LegalParagraphs>
            </section>
            <section>
              <h2>{t('user.legal.privacy.credentialsTitle')}</h2>
              <LegalParagraphs>{t('user.legal.privacy.credentialsBody')}</LegalParagraphs>
            </section>
            <section>
              <h2>{t('user.legal.privacy.trafficTitle')}</h2>
              <LegalParagraphs>{t('user.legal.privacy.trafficBody')}</LegalParagraphs>
              <LegalParagraphs>{t('user.legal.privacy.routingBody')}</LegalParagraphs>
              <LegalParagraphs>{t('user.legal.privacy.activityCoverBody')}</LegalParagraphs>
            </section>
            <section>
              <h2>{t('user.legal.privacy.diagnosticsTitle')}</h2>
              <LegalParagraphs>{t('user.legal.privacy.diagnosticsBody')}</LegalParagraphs>
              <LegalParagraphs>{t('user.legal.privacy.sourcesBody')}</LegalParagraphs>
            </section>
            <section>
              <h2>{t('user.legal.privacy.auditTitle')}</h2>
              <LegalParagraphs>{t('user.legal.privacy.auditBody')}</LegalParagraphs>
              <LegalParagraphs>{t('user.legal.privacy.scanBody')}</LegalParagraphs>
              <LegalParagraphs>{t('user.legal.privacy.browserAuditBody')}</LegalParagraphs>
              <LegalParagraphs>{t('user.legal.privacy.returnAlertBody')}</LegalParagraphs>
            </section>
            <section>
              <h2>{t('user.legal.privacy.imageTitle')}</h2>
              <LegalParagraphs>{t('user.legal.privacy.imageBody')}</LegalParagraphs>
            </section>
            <section>
              <h2>{t('user.legal.privacy.fatFishTitle')}</h2>
              <LegalParagraphs>{t('user.legal.privacy.fatFishBody')}</LegalParagraphs>
            </section>
            <section>
              <h2>{t('user.legal.privacy.gachaTitle')}</h2>
              <LegalParagraphs>{t('user.legal.privacy.gachaBody')}</LegalParagraphs>
            </section>
            <section>
              <h2>{t('user.legal.privacy.aiPlayersTitle')}</h2>
              <LegalParagraphs>{t('user.legal.privacy.aiPlayersBody')}</LegalParagraphs>
            </section>
            <section>
              <h2>{t('user.legal.privacy.sharingTitle')}</h2>
              <LegalParagraphs>{t('user.legal.privacy.sharingBody')}</LegalParagraphs>
              <LegalParagraphs>{t('user.legal.privacy.keyLimitsBody')}</LegalParagraphs>
              <LegalParagraphs>{t('user.legal.privacy.charityManagementBody')}</LegalParagraphs>
            </section>
            <section>
              <h2>{t('user.legal.privacy.retentionTitle')}</h2>
              <LegalParagraphs>{t('user.legal.privacy.retentionBody')}</LegalParagraphs>
            </section>
            <section>
              <h2>{t('user.legal.privacy.rightsTitle')}</h2>
              <LegalParagraphs>{t('user.legal.privacy.rightsBody')}</LegalParagraphs>
            </section>
            <section>
              <h2>{t('user.legal.privacy.securityTitle')}</h2>
              <LegalParagraphs>{t('user.legal.privacy.securityBody')}</LegalParagraphs>
            </section>
            <section>
              <h2>{t('user.legal.privacy.contactTitle')}</h2>
              <LegalParagraphs>{t('user.legal.privacy.contactBody')}</LegalParagraphs>
            </section>
          </>
        )}
      </LegalLayout>
    </article>
  );
}
