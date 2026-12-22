import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CopyValue } from '@shared/components/CopyValue';
import { Segmented, StatusBadge } from '@shared/components/ui';
import type { ModelType } from '@shared/modelTypes';
import { shellQuote } from './sampleRequest';
import './api-access.css';

export type ClientPresetKind = 'desktop' | 'tavern' | 'coding' | 'curl';

export function ClientSetupPresets({
  modelName,
  modelTypes,
  example,
  resumeCurl = false,
  showModelCopy = false,
}: {
  modelName?: string;
  modelTypes?: readonly ModelType[];
  example?: ReactNode;
  resumeCurl?: boolean;
  showModelCopy?: boolean;
}) {
  const { t } = useTranslation();
  const [preset, setPreset] = useState<ClientPresetKind>(resumeCurl ? 'curl' : 'desktop');

  const origin = window.location.origin;
  const v1Url = `${origin}/v1`;
  const effectiveTypes: readonly ModelType[] = modelTypes ?? [];
  const showCurl = Boolean(example);

  const supportsResponses = effectiveTypes.includes('responses');
  const supportsChat = effectiveTypes.includes('chat_completions');

  const options = [
    { value: 'desktop' as const, label: t('user.core.clientPresets.tabDesktop') },
    { value: 'tavern' as const, label: t('user.core.clientPresets.tabTavern') },
    { value: 'coding' as const, label: t('user.core.clientPresets.tabCoding') },
    ...(showCurl ? [{ value: 'curl' as const, label: t('user.core.clientPresets.tabCurl') }] : []),
  ];

  const activePreset = !showCurl && preset === 'curl' ? 'desktop' : preset;

  return (
    <div className="api-client-presets">
      <Segmented<ClientPresetKind>
        label={t('user.core.clientPresets.groupLabel')}
        value={activePreset}
        onChange={setPreset}
        options={options}
      />

      {activePreset === 'desktop' ? (
        <div className="api-client-preset-card">
          <p className="nb-small nb-muted">{t('user.core.clientPresets.desktopHelp')}</p>
          <div className="api-client-preset-fields">
            <div className="api-client-preset-field">
              <span className="api-client-preset-label">
                {t('user.core.clientPresets.rootUrlLabel')}
              </span>
              <CopyValue
                value={origin}
                label={t('user.core.clientPresets.rootUrlCopyLabel')}
                variant="secondary"
              />
            </div>
            <div className="api-client-preset-field">
              <span className="api-client-preset-label">
                {t('user.core.clientPresets.v1UrlLabel')}
              </span>
              <CopyValue
                value={v1Url}
                label={t('user.core.clientPresets.v1UrlCopyLabel')}
                variant="secondary"
              />
            </div>
            {modelName && showModelCopy ? (
              <div className="api-client-preset-field">
                <span className="api-client-preset-label">{t('user.core.keys.modelName')}</span>
                <CopyValue value={modelName} label={modelName} variant="secondary" />
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {activePreset === 'tavern' ? (
        <div className="api-client-preset-card">
          <p className="nb-small nb-muted">{t('user.core.clientPresets.tavernHelp')}</p>
          <div className="api-client-preset-fields">
            <div className="api-client-preset-field">
              <span className="api-client-preset-label">
                {t('user.core.clientPresets.tavernEndpointLabel')}
              </span>
              <CopyValue
                value={v1Url}
                label={t('user.core.clientPresets.tavernEndpointLabel')}
                variant="secondary"
              />
            </div>
            {modelName && showModelCopy ? (
              <div className="api-client-preset-field">
                <span className="api-client-preset-label">
                  {t('user.core.clientPresets.tavernModelLabel')}
                </span>
                <CopyValue value={modelName} label={modelName} variant="secondary" />
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {activePreset === 'coding' ? (
        <div className="api-client-preset-card">
          <p className="nb-small nb-muted">{t('user.core.clientPresets.codingHelp')}</p>
          {modelName ? (
            <div className="nb-actions">
              <StatusBadge tone={supportsChat ? 'ok' : 'neutral'}>
                {supportsChat
                  ? t('user.core.clientPresets.chatSupported')
                  : t('user.core.clientPresets.chatUnsupported')}
              </StatusBadge>
              <StatusBadge tone={supportsResponses ? 'ok' : 'neutral'}>
                {supportsResponses
                  ? t('user.core.clientPresets.responsesSupported')
                  : t('user.core.clientPresets.responsesUnsupported')}
              </StatusBadge>
            </div>
          ) : null}
          <div className="api-client-preset-fields">
            <div className="api-client-preset-field">
              <span className="api-client-preset-label">
                {t('user.core.clientPresets.codingBaseLabel')}
              </span>
              <CopyValue
                value={v1Url}
                label={t('user.core.clientPresets.codingBaseLabel')}
                variant="secondary"
              />
            </div>
            <div className="api-client-preset-field">
              <span className="api-client-preset-label">
                {t('user.core.clientPresets.codingEnvLabel')}
              </span>
              <CopyValue
                value={`export OPENAI_BASE_URL=${shellQuote(v1Url)}`}
                label="OPENAI_BASE_URL"
                variant="secondary"
              />
            </div>
          </div>
        </div>
      ) : null}

      {activePreset === 'curl' ? <div className="api-client-preset-card">{example}</div> : null}
    </div>
  );
}
