import { useTranslation } from 'react-i18next';
import { useLegalConfig } from '@shared/query/publicConfig';
import { LegalDocument, LegalParagraphs } from '../components/LegalLayout';

export function PrivacyPage() {
  const { t } = useTranslation();
  const config = useLegalConfig();
  const authoritative = config.data?.legalAuthoritativeLocale;
  return (
    <LegalDocument
      documentKey="privacy"
      config={config}
      authoritativeName={authoritative ? t(`user.legal.localeName.${authoritative}`) : ''}
    >
      <PrivacyTemplate />
    </LegalDocument>
  );
}

function PrivacyTemplate() {
  const { t } = useTranslation();
  return (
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
        <h2 data-legal-anchor="privacy-haven">{t('user.legal.privacy.havenTitle')}</h2>
        <LegalParagraphs>{t('user.legal.privacy.havenBody')}</LegalParagraphs>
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
        <h2 data-legal-anchor="privacy-game-history">{t('user.legal.privacy.gameHistoryTitle')}</h2>
        <LegalParagraphs>{t('user.legal.privacy.gameHistoryBody')}</LegalParagraphs>
      </section>
      <section>
        <h2>{t('user.legal.privacy.sharingTitle')}</h2>
        <LegalParagraphs>{t('user.legal.privacy.sharingBody')}</LegalParagraphs>
      </section>
      <section>
        <h2 data-legal-anchor="privacy-donor">{t('user.legal.privacy.donorTitle')}</h2>
        <LegalParagraphs>{t('user.legal.privacy.keyLimitsBody')}</LegalParagraphs>
        <LegalParagraphs>{t('user.legal.privacy.charityManagementBody')}</LegalParagraphs>
      </section>
      <section>
        <h2 data-legal-anchor="privacy-management">{t('user.legal.privacy.managementTitle')}</h2>
        <LegalParagraphs>{t('user.legal.privacy.managementBody')}</LegalParagraphs>
      </section>
      <section>
        <h2>{t('user.legal.privacy.retentionTitle')}</h2>
        <LegalParagraphs>{t('user.legal.privacy.retentionBody')}</LegalParagraphs>
      </section>
      <section>
        <h2 data-legal-anchor="privacy-deletion">{t('user.legal.privacy.deletionTitle')}</h2>
        <LegalParagraphs>{t('user.legal.privacy.deletionBody')}</LegalParagraphs>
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
  );
}
