import { useTranslation } from 'react-i18next';
import type { CharityRole } from '@shared/operations/charity';
import { sessionIdleSeconds, type SessionHeaderFormat } from '@shared/sessionHeaders';
import { ModelTypesSummary } from '../ModelTypesField';
import { TransportRuleSummary } from '../TransportRuleField';
import { charityControlCopy } from '../charityControlCopy';
import { charityCopyKey } from './managementFields';
import type { ModelDraft } from './modelDraft';
import type { RevisionChange } from './priceRevision';
import { PriceRevisionReview } from './PriceRevisionReview';

export function ModelRevisionReview({
  role,
  changes,
  draft,
  decide,
}: {
  role: CharityRole;
  changes: RevisionChange<ModelDraft>[];
  draft: ModelDraft;
  decide: (change: RevisionChange<ModelDraft>, useSaved: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const copy = charityControlCopy(i18n.language);
  const empty = t('common.priceReview.empty');
  const yesNo = (enabled: boolean) => t(enabled ? 'common.enabled' : 'common.disabled');
  const formats: Record<SessionHeaderFormat, string> = {
    uuid_v4: 'UUID v4',
    hex_32: t('common.operations.charity.sessionHeaders.hex'),
    opencode_session: t('common.operations.charity.sessionHeaders.opencodeSession'),
    opencode_message: t('common.operations.charity.sessionHeaders.opencodeMessage'),
    opencode_part: t('common.operations.charity.sessionHeaders.opencodePart'),
  };
  return (
    <PriceRevisionReview
      role={role}
      changes={changes}
      draft={draft}
      decide={decide}
      describe={(field) => {
        switch (field) {
          case 'provider':
          case 'model':
            return {
              label: t('common.operations.charity.namePreview'),
              value: (item) => '[公益]' + item.provider + '/' + item.model,
            };
          case 'enabled':
            return {
              label: t('common.operations.charity.enableCharityModel'),
              value: (item) => yesNo(item.enabled),
            };
          case 'allowedLevels':
            return {
              label: t('common.operations.charity.allowedLevels'),
              value: (item) =>
                item.allowedLevels
                  .map((level) => t('common.operations.charity.levelLabel', { level }))
                  .join(', ') || t('common.operations.charity.noAllowedLevels'),
            };
          case 'publicDescription':
            return {
              label: t('common.operations.charity.publicDescription'),
              value: (item) => item.publicDescription || empty,
            };
          case 'affinityTTLSeconds':
            return {
              label: t('common.operations.charity.routeAffinityTTL'),
              value: (item) => item.affinityTTLSeconds || empty,
            };
          case 'routeStrategy': {
            const names: Record<string, string> = {
              ordered: t('common.operations.charity.routeOrdered'),
              random: t('common.operations.charity.routeRandom'),
              cache_balanced: t('common.operations.charity.routeCacheBalanced'),
              expiry_weighted: t('common.operations.charity.routeExpiryWeighted'),
            };
            return {
              label: t('common.operations.charity.routeStrategy'),
              value: (item) =>
                Object.hasOwn(names, item.routeStrategy)
                  ? names[item.routeStrategy]
                  : item.routeStrategy,
            };
          }
          case 'modelTypes':
            return {
              label: t('common.modelTypes.title'),
              value: (item) =>
                item.modelTypes.length ? <ModelTypesSummary value={item.modelTypes} /> : empty,
            };
          case 'isMainstream':
            return { label: copy.mainstream, value: (item) => yesNo(item.isMainstream) };
          case 'cloudflareProxy':
            return {
              label: t('common.cloudflareProxy.label'),
              value: (item) => yesNo(item.cloudflareProxy),
            };
          case 'autoIgnore':
            return { label: t('samplingPolicy.label'), value: (item) => yesNo(item.autoIgnore) };
          case 'flatten':
            return {
              label: t(charityCopyKey(role, 'flattenExperimental')),
              value: (item) => yesNo(item.flatten),
            };
          case 'transportRule':
            return {
              label: t('common.transportRule.label'),
              value: (item) => (
                <dl className="nb-kv">
                  <TransportRuleSummary value={item.transportRule} />
                </dl>
              ),
            };
          case 'rolePolicy':
            return {
              label: t('common.rolePolicy.title'),
              value: (item) =>
                [
                  t('common.rolePolicy.defaultAction') +
                    ' · ' +
                    t(`common.rolePolicy.action.${item.rolePolicy.defaultAction}`),
                  ...item.rolePolicy.rules.map(
                    (rule) => rule.role + ' · ' + t(`common.rolePolicy.action.${rule.action}`),
                  ),
                ].join('\n'),
            };
          case 'sessionHeaders':
            return {
              label: t('common.operations.charity.sessionHeaders.title'),
              value: (item) =>
                item.sessionHeaders
                  .map((row) =>
                    [
                      row.name,
                      formats[row.format],
                      t('common.operations.charity.sessionHeaders.idle') +
                        ' ' +
                        (sessionIdleSeconds(row.idle_seconds) ?? row.idle_seconds),
                    ].join(' · '),
                  )
                  .join('\n') || empty,
            };
          case 'excluded':
            return { label: copy.excluded, value: (item) => item.excluded || empty };
        }
      }}
    />
  );
}
