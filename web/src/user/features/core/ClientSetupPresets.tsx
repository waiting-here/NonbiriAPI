import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CopyValue } from '@shared/components/CopyValue';
import { Segmented, StatusBadge } from '@shared/components/ui';
import { MODEL_TYPE_LABEL_KEYS, MODEL_TYPE_PATHS, type ModelType } from '@shared/modelTypes';
import './api-access.css';

export type ClientPresetKind = 'desktop' | 'tavern' | 'coding' | 'curl';

export function shellQuote(value: string) {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

export function sampleRequest(type: ModelType, name: string, input: string) {
  const url = shellQuote(window.location.origin + MODEL_TYPE_PATHS[type]);
  const curl = `curl --fail-with-body ${url} -H "Authorization: Bearer $NONBIRI_KEY"`;
  if (
    type === 'audio_transcriptions' ||
    type === 'audio_translations' ||
    type === 'images_edits' ||
    type === 'images_variations'
  ) {
    const file = type.startsWith('audio_') ? 'file=@audio.mp3' : 'image=@image.png';
    return {
      curl: `${curl} --form-string ${shellQuote('model=' + name)} -F ${shellQuote(file)}${type === 'images_edits' ? ' --form-string ' + shellQuote('prompt=' + input) : ''}`,
    };
  }
  const body: Record<string, unknown> = { model: name };
  switch (type) {
    case 'chat_completions':
      body.messages = [{ role: 'user', content: input }];
      break;
    case 'images_generations':
    case 'completions':
      body.prompt = input;
      break;
    case 'responses_compact':
      body.input = [{ role: 'user', content: input }];
      break;
    case 'decisions':
      body.input = input;
      body.questions = [{ type: 'predicate', instructions: input }];
      break;
    case 'systemone':
      body.state = 'question';
      body.questions = { q: { type: 'noul' } };
      break;
    case 'rerank':
      body.query = input;
      body.documents = [input];
      break;
    case 'audio_speech':
      body.input = input;
      body.voice = 'alloy';
      break;
    default:
      body.input = input;
  }
  return {
    body,
    curl: `${curl} -H 'Content-Type: application/json' --data-binary ${shellQuote(JSON.stringify(body))}${type === 'audio_speech' ? ' --output speech.mp3' : ''}`,
  };
}

export function ClientSetupPresets({
  modelName,
  modelTypes,
  showCurl = true,
  showModelCopy = false,
}: {
  modelName?: string;
  modelTypes?: readonly ModelType[];
  showCurl?: boolean;
  showModelCopy?: boolean;
}) {
  const { t } = useTranslation();
  const [preset, setPreset] = useState<ClientPresetKind>('desktop');
  const [selectedType, setSelectedType] = useState<ModelType>();

  const origin = window.location.origin;
  const v1Url = `${origin}/v1`;
  const effectiveTypes: readonly ModelType[] =
    modelTypes && modelTypes.length > 0 ? modelTypes : ['chat_completions'];
  const activeType =
    selectedType && effectiveTypes.includes(selectedType) ? selectedType : effectiveTypes[0];
  const effectiveModel = modelName || 'provider/model';
  const example = activeType
    ? sampleRequest(activeType, effectiveModel, t('user.core.keys.sampleInput'))
    : null;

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

      {activePreset === 'curl' && activeType && example ? (
        <div className="api-client-preset-card">
          {effectiveTypes.length > 1 ? (
            <select
              aria-label={t('user.core.keys.supportedPaths')}
              value={activeType}
              onChange={(event) => setSelectedType(event.target.value as ModelType)}
            >
              {effectiveTypes.map((item) => (
                <option key={item} value={item}>
                  {t(MODEL_TYPE_LABEL_KEYS[item])}
                </option>
              ))}
            </select>
          ) : null}
          <p className="nb-small nb-muted">
            {t('user.core.keys.exampleBilling', { path: MODEL_TYPE_PATHS[activeType] })}
          </p>
          {example.body ? (
            <CopyValue
              value={JSON.stringify(example.body, null, 2)}
              label={t('user.core.keys.exampleBody')}
              variant="secondary"
            />
          ) : null}
          <CopyValue value={example.curl} label="cURL" variant="secondary" />
        </div>
      ) : null}
    </div>
  );
}
