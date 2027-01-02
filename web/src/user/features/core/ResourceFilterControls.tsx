import { useRegisteredCopy } from '@shared/i18n/useRegisteredCopy';
import { Button, Field, FilterBar, WrappingSelect } from '@shared/components/ui';
import { actionLabel } from '@shared/components/actionLabel';
import { useSearchDraft } from '@shared/operations/useSearchDraft';
import { useTranslation } from 'react-i18next';
import { useSearchError } from '@shared/operations/useSearchError';
import { personalNameError } from './catalogInput';
import { CONNECTOR_COPY_KEYS, useCoreCopy } from './copy';
import { CoreEmpty } from './components';
import { useEndpointCreateOptions } from './queries';
import type { ResourceFilters } from './resourceFilters';
import type { ResourceFilterControl } from './useResourceFilters';

const pageCopyKeys = {
  'user.models.providerHelp': 'user.models.providerHelp',
  'user.services.removeFilter': 'user.services.removeFilter',
} as const;

function ConnectorFilter({ control }: { control: ResourceFilterControl }) {
  const { t } = useCoreCopy();
  const options = useEndpointCreateOptions(control.accountId);
  const { t: copy } = useTranslation();
  const invalid = control.errors.connector_type;
  const values = [
    ...new Set([
      ...(options.data?.base_connector_types ?? []),
      ...(options.data?.mainstream_channels.map((channel) => channel.connector_type) ?? []),
    ]),
  ];
  return (
    <Field
      label={t('endpoints.connector')}
      error={invalid ? copy('common.invalidFilterChoice') : undefined}
    >
      {(props) => (
        <WrappingSelect
          {...props}
          value={invalid ? 'invalid' : (control.filters.connector_type ?? '')}
          onChange={(event) => control.update({ connector_type: event.target.value })}
          options={[
            ...(invalid
              ? [{ value: 'invalid', label: copy('common.chooseFilter'), disabled: true }]
              : []),
            { value: '', label: t('filters.all') },
            ...values.map((value) => ({ value, label: t(CONNECTOR_COPY_KEYS[value]) })),
          ]}
        />
      )}
    </Field>
  );
}

export function ResourceFilterBar({ control }: { control: ResourceFilterControl }) {
  return <ResourceFilterForm key={control.textIdentity} control={control} />;
}

function ResourceFilterForm({ control }: { control: ResourceFilterControl }) {
  const { t } = useCoreCopy();
  const { t: ui } = useRegisteredCopy(pageCopyKeys);
  const { t: copy } = useTranslation();
  const [query, setQuery, edited] = useSearchDraft(
    control.errors.q === 'repeated' ? null : (control.raw.q ?? ''),
    control.prefix + 'q',
  );
  const [provider, setProvider, providerEdited] = useSearchDraft(
    control.errors.provider === 'repeated' ? null : (control.raw.provider ?? ''),
    control.prefix + 'provider',
  );
  const inputError = useSearchError(query.trim(), control.kind === 'models' ? 512 : 128);
  const error =
    control.errors.q === 'repeated' && !edited ? copy('common.repeatedFilter') : inputError;
  const providerError =
    control.errors.provider === 'repeated' && !providerEdited
      ? copy('common.repeatedFilter')
      : personalNameError(copy, provider, true);
  const invalidChoice = Object.keys(control.errors).some(
    (field) => field !== 'q' && field !== 'provider',
  );
  const pending =
    query.trim() !== (control.filters.q ?? '') ||
    provider !== (control.filters.provider ?? '') ||
    control.blocked;
  const help =
    pending && !error && !providerError && !invalidChoice
      ? copy('common.searchNotApplied')
      : undefined;
  const reset = () => {
    setQuery('');
    setProvider('');
    control.clear();
  };
  const submitDisabled = Boolean(error || providerError || invalidChoice);
  const submit = () => {
    if (submitDisabled) return;
    setQuery(query.trim());
    control.update(control.kind === 'models' ? { q: query.trim(), provider } : { q: query.trim() });
  };
  const select = (
    field: keyof ResourceFilters,
    label: string,
    values: readonly (readonly [string, string])[],
  ) => (
    <Field
      label={label}
      error={control.errors[field] ? copy('common.invalidFilterChoice') : undefined}
    >
      {(props) => (
        <WrappingSelect
          {...props}
          value={control.errors[field] ? 'invalid' : (control.filters[field] ?? '')}
          onChange={(event) => control.update({ [field]: event.target.value })}
          options={[
            ...(control.errors[field]
              ? [{ value: 'invalid', label: copy('common.chooseFilter'), disabled: true }]
              : []),
            { value: '', label: t('filters.all') },
            ...values.map(([value, label]) => ({ value, label })),
          ]}
        />
      )}
    </Field>
  );
  if (control.kind !== 'models') {
    const labels: Partial<Record<keyof ResourceFilters, string>> = {
      q: t('common.search'),
      connector_type: t('endpoints.connector'),
      source: t('filters.source'),
      state: t('filters.state'),
      enabled: t('filters.enabled'),
      donated: t('filters.donated'),
      credential_available: t('filters.credentialAvailable'),
      suspension_state: t('filters.security'),
    };
    const valueLabels: Record<string, string> = {
      mainstream: t('filters.mainstream'),
      custom: t('filters.custom'),
      available: t('common.available'),
      endpoint_disabled: t('common.disabled'),
      no_keys: t('filters.noKeys'),
      no_usable_key: t('filters.noUsableKeys'),
      none: t('filters.securityNone'),
      security_processing: t('filters.securityProcessing'),
      'openai-compatible': t('connector.openai'),
      'anthropic-compatible': t('connector.anthropic'),
      'ai-sdk-gateway-v3': t('connector.gateway'),
      'ai-sdk-gateway-v4': t('connector.gatewayV4'),
      'google-gemini': t('connector.gemini'),
      'openai-responses': t('connector.responses'),
      'openai-decisions': t('connector.decisions'),
      'cohere-rerank': t('connector.cohere'),
      'jina-rerank': t('connector.jina'),
      'siliconflow-rerank': t('connector.siliconflow'),
      'voyage-rerank': t('connector.voyage'),
      'typesafe-systemone': t('connector.systemone'),
      'openai-chat-completions': t('connector.chatCompletions'),
    };
    const chips = Object.entries(control.filters)
      .filter(([, value]) => Boolean(value))
      .map(([field, value]) => {
        const key = field as keyof ResourceFilters;
        const shown =
          key === 'enabled'
            ? value === 'true'
              ? t('common.enabled')
              : t('common.disabled')
            : key === 'donated' || key === 'credential_available'
              ? value === 'true'
                ? t('common.yes')
                : t('common.no')
              : key === 'q'
                ? value
                : (valueLabels[value] ?? value);
        return {
          key,
          label: `${labels[key]}: ${shown}`,
          removeLabel: ui('user.services.removeFilter', { label: labels[key] ?? key }),
          onRemove: () => control.update({ [key]: '' }),
        };
      });
    return (
      <>
        <FilterBar
          ariaLabel={t('filters.title')}
          persistKey={`user-resource-filters:${control.kind}:${control.scope}`}
          activeCount={chips.length}
          revealSecondary={invalidChoice}
          submitDisabled={submitDisabled}
          search={
            <>
              <Field
                label={
                  <span className="resource-search-scope">
                    {actionLabel(
                      control.kind === 'endpoints'
                        ? copy('common.connections.allEntrySearch')
                        : copy('common.connections.keySearch'),
                    )}
                  </span>
                }
                error={error}
                help={help}
              >
                {(props) => (
                  <input
                    {...props}
                    className="nb-input"
                    type="search"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                  />
                )}
              </Field>
            </>
          }
          secondary={
            control.kind === 'endpoints' ? (
              <>
                <ConnectorFilter control={control} />
                {select('source', t('filters.source'), [
                  ['mainstream', t('filters.mainstream')],
                  ['custom', t('filters.custom')],
                ])}
                {select('state', t('filters.state'), [
                  ['available', t('common.available')],
                  ['endpoint_disabled', t('common.disabled')],
                  ['no_keys', t('filters.noKeys')],
                  ['no_usable_key', t('filters.noUsableKeys')],
                ])}
              </>
            ) : (
              <>
                {select('enabled', t('filters.enabled'), [
                  ['true', t('common.enabled')],
                  ['false', t('common.disabled')],
                ])}
                {select('donated', t('filters.donated'), [
                  ['true', t('common.yes')],
                  ['false', t('common.no')],
                ])}
                {select('credential_available', t('filters.credentialAvailable'), [
                  ['true', t('common.yes')],
                  ['false', t('common.no')],
                ])}
                {select('suspension_state', t('filters.security'), [
                  ['none', t('filters.securityNone')],
                  ['security_processing', t('filters.securityProcessing')],
                ])}
              </>
            )
          }
          chips={chips}
          onReset={reset}
          onSubmit={submit}
        />
      </>
    );
  }
  const labels = {
    q: t('common.search'),
    provider: t('models.provider'),
    route_strategy: t('models.strategy'),
    connection_state: t('filters.connection'),
  };
  const choices = {
    ordered: t('models.ordered'),
    random: t('models.random'),
    cache_balanced: t('models.cacheBalanced'),
    available: t('common.available'),
    unavailable: t('filters.unavailable'),
    unconfigured: t('filters.unconfigured'),
  };
  const chips = Object.entries(control.filters)
    .filter(([, value]) => Boolean(value))
    .map(([field, value]) => ({
      key: field,
      label: `${labels[field as keyof typeof labels]}: ${field === 'provider' || field === 'q' ? value : (choices[value as keyof typeof choices] ?? value)}`,
      removeLabel: ui('user.services.removeFilter', {
        label: labels[field as keyof typeof labels],
      }),
      onRemove: () => control.update({ [field]: '' }),
    }));
  return (
    <>
      <FilterBar
        ariaLabel={t('filters.title')}
        persistKey={`user-resource-filters:models:${control.scope}`}
        activeCount={chips.length}
        chips={chips}
        revealSecondary={Boolean(providerError) || invalidChoice}
        onReset={reset}
        submitDisabled={submitDisabled}
        search={
          <>
            <Field
              label={
                <span className="resource-search-scope">
                  {actionLabel(copy('common.connections.personalModelSearch'))}
                </span>
              }
              error={error}
              help={help}
            >
              {(props) => (
                <input
                  {...props}
                  value={query}
                  type="search"
                  onChange={(event) => setQuery(event.target.value)}
                />
              )}
            </Field>
          </>
        }
        secondary={
          <>
            <Field
              label={t('models.provider')}
              error={providerError}
              help={ui('user.models.providerHelp')}
            >
              {(props) => (
                <input
                  {...props}
                  value={provider}
                  onChange={(event) => setProvider(event.target.value)}
                />
              )}
            </Field>
            {select('route_strategy', t('models.strategy'), [
              ['ordered', t('models.ordered')],
              ['random', t('models.random')],
              ['cache_balanced', t('models.cacheBalanced')],
            ])}
            {select('connection_state', t('filters.connection'), [
              ['available', t('common.available')],
              ['unavailable', t('filters.unavailable')],
              ['unconfigured', t('filters.unconfigured')],
            ])}
          </>
        }
        onSubmit={submit}
      />
    </>
  );
}

export function FilteredResourceEmpty({ control }: { control: ResourceFilterControl }) {
  const { t } = useCoreCopy();
  return (
    <CoreEmpty
      title={t('filters.empty')}
      body={t('filters.emptyBody')}
      action={
        <Button type="button" onClick={control.clear}>
          {t('filters.clear')}
        </Button>
      }
    />
  );
}
