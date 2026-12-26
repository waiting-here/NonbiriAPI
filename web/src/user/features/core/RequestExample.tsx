import { SamplingPolicyNotice } from '@shared/components/SamplingPolicy';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { CopyValue } from '@shared/components/CopyValue';
import { Note, WrappingSelect } from '@shared/components/ui';
import { ModelTypePath } from '@shared/components/ModelTypePath';
import { MODEL_TYPE_LABEL_KEYS, type ModelType } from '@shared/modelTypes';
import { sampleRequest } from './sampleRequest';
import type { ModelPreflightData } from './modelPreflight';
import './api-access.css';

type ExampleMode = 'setup' | 'dry' | 'live' | 'off' | 'unknown';

interface ExampleProps {
  name: string;
  types: readonly ModelType[];
  type?: ModelType;
  onChange: (type: ModelType) => void;
  data?: ModelPreflightData;
  mode?: ExampleMode;
  showPath?: boolean;
  showSampling?: boolean;
}

export function RequestExample({
  name,
  types,
  type,
  onChange,
  data,
  mode = 'setup',
  showPath = true,
  showSampling = true,
}: ExampleProps) {
  const { t } = useTranslation();
  const input = t('user.core.keys.sampleInput');
  const declared = type && types.includes(type) && data?.found !== false;
  const example = declared && type ? sampleRequest(type, name, input) : undefined;
  const charityChat = name.startsWith('[公益]') && type === 'chat_completions';
  const chars = [...input].length;
  const min = data?.chatMinimum;
  const count = { chars, minimum: min };
  const usable = data?.usableTypes;
  return (
    <div className="api-model-example">
      {showSampling &&
        data?.found &&
        declared &&
        (type === 'chat_completions' || type === 'responses') && (
          <SamplingPolicyNotice enabled={data.autoIgnore} />
        )}
      {types.length > 0 && (types.length > 1 || !declared) ? (
        <WrappingSelect
          value={declared ? type : ''}
          aria-label={t('user.core.keys.supportedPaths')}
          onChange={(event) => onChange(event.target.value as ModelType)}
          options={[
            ...(!declared
              ? [{ value: '', label: t('user.core.keys.chooseAPI'), disabled: true }]
              : []),
            ...types.map((item) => ({
              value: item,
              label:
                t(MODEL_TYPE_LABEL_KEYS[item]) +
                (usable && !usable.includes(item)
                  ? ' · ' + t('user.core.preflight.statusUnavailable')
                  : ''),
            })),
          ]}
        />
      ) : null}
      {!example || !type ? (
        <Note tone="warn">
          {t('user.core.keys.unsupportedExample')}{' '}
          <Link to="/keys#client">{t('user.core.preflight.openKeys')}</Link>
        </Note>
      ) : (
        <>
          {showPath && (
            <p className="nb-small">
              <ModelTypePath type={type} />
            </p>
          )}
          {data && !data.usableTypes.includes(type) && (
            <Note tone="warn">{t('user.core.keys.exampleUnavailable')}</Note>
          )}
          {mode === 'dry' ? (
            <Note tone="info">{t('user.core.keys.previewCommand')}</Note>
          ) : (
            <p className="nb-small">
              {mode !== 'setup' && (
                <strong>
                  {t(
                    mode === 'live'
                      ? 'user.core.keys.liveCommand'
                      : mode === 'off'
                        ? 'user.core.keys.ordinaryCommand'
                        : 'user.core.keys.unknownCommand',
                  )}{' '}
                </strong>
              )}
              {t('user.core.keys.exampleBilling')}
            </p>
          )}
          {charityChat && min !== 0 ? (
            min == null || chars < min ? (
              <Note tone="warn">
                {t(
                  min == null ? 'user.core.keys.minimumUnknown' : 'user.core.keys.minimumShort',
                  count,
                )}{' '}
                {t('user.core.keys.minimumRisk')}
              </Note>
            ) : (
              <p className="nb-small nb-muted">{t('user.core.keys.minimumReady', count)}</p>
            )
          ) : null}
          {!example.body && (
            <p className="nb-small">
              {t('user.core.keys.exampleFile', {
                file: type.startsWith('audio_') ? 'audio.mp3' : 'image.png',
              })}
            </p>
          )}
          {mode === 'setup' && example.body ? (
            <CopyValue
              value={JSON.stringify(example.body, null, 2)}
              label={t('user.core.keys.exampleBody')}
              variant="secondary"
            />
          ) : null}
          <CopyValue
            value={example.curl}
            label={mode === 'setup' ? 'cURL' : t('user.debug.quickCurl.title')}
            variant="secondary"
          />
        </>
      )}
    </div>
  );
}
