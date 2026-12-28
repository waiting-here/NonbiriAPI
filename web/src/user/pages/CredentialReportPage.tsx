import { exceedsCodePointLimit } from '@shared/utils/textLimits';
import { Field, Fields, FormActions } from '@shared/components/ui';
import { WrappingSelect } from '@shared/components/ui/WrappingSelect';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useOutletContext } from 'react-router';
import { focusPanelStart } from '@shared/components/overlayBehavior';
import { isAccountChanged, isUnauthorized } from '@shared/query/http';
import { routePath } from '@shared/routing/routeRegistry';
import { Card, ErrorState, LoadingState, PageHeader } from '@shared/components/States';
import { operationKey } from '@shared/operations/api';
import { usePublicConfig } from '@shared/query/publicConfig';
import {
  shouldRetainCredentialReportIntent,
  submitCredentialReport,
  type CredentialReportInput,
} from '../features/operations/data';
import '@shared/operations/operations.css';

const CONNECTOR_LABEL_KEYS: Record<CredentialReportInput['connector_type'], string> = {
  'openai-compatible': 'user.report.connector.openaiCompatible',
  'anthropic-compatible': 'user.report.connector.anthropicCompatible',
  'ai-sdk-gateway-v3': 'common.gatewayName',
  'ai-sdk-gateway-v4': 'common.gatewayV4Name',
  'google-gemini': 'common.connectorGemini',
  'openai-responses': 'common.connectorResponses',
  'openai-decisions': 'common.connectorDecisions',
  'cohere-rerank': 'common.connectorRerank.cohere',
  'jina-rerank': 'common.connectorRerank.jina',
  'siliconflow-rerank': 'common.connectorRerank.siliconflow',
  'voyage-rerank': 'common.connectorRerank.voyage',
  'typesafe-systemone': 'common.connectorSystemOne',
  'openai-chat-completions': 'common.connectorChatCompletions',
};

function validBaseURL(value: string): boolean {
  if (new TextEncoder().encode(value).byteLength > 4_096) return false;
  try {
    const parsed = new URL(value);
    return (
      (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
      Boolean(parsed.hostname) &&
      !parsed.username &&
      !parsed.password &&
      !/[?#]/.test(value)
    );
  } catch {
    return false;
  }
}

export function CredentialReportPage() {
  const { t } = useTranslation();
  const config = usePublicConfig();
  const account = useOutletContext<string | null | undefined>();
  const identityAlert = useRef<HTMLDivElement>(null);
  const [connector, setConnector] =
    useState<CredentialReportInput['connector_type']>('openai-compatible');
  const [baseURL, setBaseURL] = useState('');
  const [secret, setSecret] = useState('');
  const [note, setNote] = useState('');
  const intentKey = useRef<string | null>(null);
  const [state, setState] = useState<'idle' | 'submitting' | 'accepted'>('idle');
  const [error, setError] = useState<unknown>(null);
  const [validation, setValidation] = useState(false);
  const submitting = state === 'submitting';
  const identityError = isAccountChanged(error) || isUnauthorized(error);

  useEffect(() => {
    if (identityError) focusPanelStart(identityAlert);
  }, [identityError]);

  useEffect(() => {
    const clear = () => {
      intentKey.current = null;
      setSecret('');
    };
    window.addEventListener('pagehide', clear);
    return () => window.removeEventListener('pagehide', clear);
  }, []);

  const payload = useMemo<CredentialReportInput>(
    () => ({
      connector_type: connector,
      base_url: baseURL.trim(),
      secret,
      note,
    }),
    [baseURL, connector, note, secret],
  );
  const fields = {
    baseURL: !validBaseURL(payload.base_url) ? 'user.report.invalidUrl' : undefined,
    secret:
      !secret || new TextEncoder().encode(secret).byteLength > 65_536
        ? 'user.report.invalidSecret'
        : undefined,
    note:
      exceedsCodePointLimit(note, 2_048) || /\p{Cc}/u.test(note)
        ? 'user.report.invalidNote'
        : undefined,
  };

  const clearForm = () => {
    intentKey.current = null;
    setBaseURL('');
    setSecret('');
    setNote('');
    setError(null);
    setValidation(false);
    setState('idle');
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting || config.data?.maintenanceMode) return;
    setError(null);
    const firstInvalid = Object.entries(fields).find(([, message]) => message);
    if (firstInvalid) {
      setValidation(true);
      const field = event.currentTarget.elements.namedItem(firstInvalid[0]);
      if (field instanceof HTMLElement) field.focus();
      return;
    }
    setValidation(false);
    const currentIntent = intentKey.current ?? operationKey();
    intentKey.current = currentIntent;
    setState('submitting');
    try {
      await submitCredentialReport(payload, currentIntent, account ?? null);
      intentKey.current = null;
      setSecret('');
      setNote('');
      setBaseURL('');
      setState('accepted');
    } catch (submitError) {
      if (isAccountChanged(submitError) || isUnauthorized(submitError)) {
        clearForm();
        setError(submitError);
        return;
      }
      setError(submitError);
      setState('idle');
      if (!shouldRetainCredentialReportIntent(submitError)) {
        // Deterministic rejection or 409 must never be retried automatically.
        intentKey.current = null;
      }
    }
  };

  return (
    <div className="page page--detail nb-stack">
      <PageHeader
        eyebrow={t('user.report.eyebrow')}
        title={t('user.report.title')}
        description={t('user.report.description')}
      />
      {config.isPending ? (
        <LoadingState />
      ) : config.error ? (
        <ErrorState error={config.error} onRetry={() => void config.refetch()} />
      ) : (
        <Card className="nb-stack">
          {config.data.maintenanceMode ? (
            <p className="inline-notice" role="status">
              {t('user.report.maintenanceUnavailable')}
            </p>
          ) : null}
          {identityError ? (
            <div className="nb-stack" role="alert" ref={identityAlert} tabIndex={-1}>
              <h2>{t('user.report.notSubmitted')}</h2>
              <p>
                {t(
                  isUnauthorized(error)
                    ? 'user.report.sessionExpired'
                    : 'user.report.identityChanged',
                )}
              </p>
              <a
                className="nb-btn nb-btn--secondary credential-report-another"
                href={
                  isUnauthorized(error)
                    ? '/api/auth/discord/start'
                    : routePath('user', 'credential-report')
                }
              >
                {t(isUnauthorized(error) ? 'common.signIn' : 'user.report.reopen')}
              </a>
            </div>
          ) : state === 'accepted' ? (
            <div role="status" className="nb-stack">
              <h2>{t('user.report.acceptedTitle')}</h2>
              <p>{t('user.report.acceptedBody')}</p>
              <button
                type="button"
                className="nb-btn nb-btn--secondary credential-report-another"
                onClick={() => setState('idle')}
              >
                {t('user.report.submitAnother')}
              </button>
            </div>
          ) : (
            <form
              className="nb-stack credential-report"
              noValidate
              onSubmit={submit}
              aria-busy={submitting}
            >
              <Fields>
                <Field label={t('user.report.connectorLabel')}>
                  {(props) => (
                    <WrappingSelect
                      {...props}
                      disabled={submitting}
                      value={connector}
                      onChange={(event) => {
                        intentKey.current = null;
                        setConnector(event.target.value as CredentialReportInput['connector_type']);
                      }}
                      options={Object.entries(CONNECTOR_LABEL_KEYS).map(([value, key]) => ({
                        value,
                        label: t(key),
                      }))}
                    />
                  )}
                </Field>
                <Field
                  label={t('user.report.baseUrlLabel')}
                  help={
                    <>
                      {t('user.report.baseUrlExample')}{' '}
                      <bdi>
                        https://api.
                        <wbr />
                        example.com/v1
                      </bdi>
                    </>
                  }
                  error={validation && fields.baseURL && t(fields.baseURL)}
                >
                  {(props) => (
                    <input
                      {...props}
                      name="baseURL"
                      readOnly={submitting}
                      type="url"
                      required
                      value={baseURL}
                      onChange={(event) => {
                        intentKey.current = null;
                        setBaseURL(event.target.value);
                      }}
                      autoComplete="url"
                    />
                  )}
                </Field>
                <Field
                  label={t('user.report.secretLabel')}
                  span
                  error={validation && fields.secret && t(fields.secret)}
                >
                  {(props) => (
                    <textarea
                      {...props}
                      name="secret"
                      readOnly={submitting}
                      className="nb-mono"
                      required
                      rows={4}
                      value={secret}
                      onChange={(event) => {
                        intentKey.current = null;
                        setSecret(event.target.value);
                      }}
                      autoComplete="off"
                      spellCheck={false}
                    />
                  )}
                </Field>
                <Field
                  label={t('user.report.noteLabel')}
                  span
                  help={t('user.report.noteWarning')}
                  error={validation && fields.note && t(fields.note)}
                >
                  {(props) => (
                    <textarea
                      {...props}
                      name="note"
                      readOnly={submitting}
                      rows={3}
                      value={note}
                      onChange={(event) => {
                        intentKey.current = null;
                        setNote(event.target.value);
                      }}
                    />
                  )}
                </Field>
              </Fields>
              {error ? <ErrorState error={error} /> : null}
              <FormActions>
                <button
                  className="nb-btn nb-btn--primary"
                  type="submit"
                  disabled={state === 'submitting' || config.data.maintenanceMode}
                >
                  {state === 'submitting' ? t('user.report.submitting') : t('user.report.submit')}
                </button>
                <button
                  className="nb-btn nb-btn--secondary"
                  type="button"
                  disabled={submitting}
                  onClick={clearForm}
                >
                  {t('user.report.cancelAndClear')}
                </button>
              </FormActions>
            </form>
          )}
        </Card>
      )}
    </div>
  );
}
