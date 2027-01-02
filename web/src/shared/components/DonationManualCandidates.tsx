import { exceedsCodePointLimit, validManagementSearch } from '@shared/utils/textLimits';
import { Button } from '@shared/components/ui/Button';
import { Field, TextFilterBar, FormActions } from './ui';
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { charityKeys, type CharityRole } from '@shared/operations/charity';
import {
  addDonationManualModels,
  donationKeyModelPages,
  donationKeyModelsQuery,
  removeDonationManualModel,
  type ManualCatalog,
} from '@shared/operations/donationKeyModels';
import { useRetainedOperation } from '@shared/operations/useRetainedOperation';
import { useUrlPagePager } from '@shared/operations/useUrlPagePager';
import { useSearchDraft } from '@shared/operations/useSearchDraft';
import { useSearchState } from '@shared/operations/useSearchState';
import { PagePagination } from '@shared/operations/PagePagination';
import { isForbidden, isStewardPermissionDenied, isUnauthorized } from '@shared/query/http';
import { ErrorState, LoadingState } from './States';
import { useCharityModelScope } from './charityModelScopeContext';
import { useDonationActionAccess } from './charity/donationActionAccess';

interface Props {
  role: CharityRole;
  accountId: string;
  donationId: string;
  keyId: string;
  editable?: boolean;
  onCapabilityLoss?: () => void;
}
type Intent = { revision: string; entries: string[] } | { revision: string; remove: string };
const sourceCopy = {
  automatic: 'common.manualCandidates.source.automatic',
  manual: 'common.manualCandidates.source.manual',
  both: 'common.manualCandidates.source.both',
} as const;

export function DonationManualCandidates({
  role,
  accountId,
  donationId,
  keyId,
  editable: active = true,
  onCapabilityLoss,
}: Props) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const scope = useCharityModelScope();
  const [params, setParams] = useSearchState();
  const prefix = `key_candidates_${keyId}`;
  const q = (params.get(`${prefix}_q`) ?? '').trim();
  const queryValid = validManagementSearch(q, 512);
  const [search, setSearch] = useSearchDraft(q, `${prefix}_q`);
  const [names, setNames] = useState('');
  const pager = useUrlPagePager({
    station: role === 'admin' ? 'admin' : 'user',
    listType: 'donation-candidates',
    scopeKey: `${accountId}:${donationId}:${keyId}:${scope ?? ''}`,
    pageParam: `${prefix}_page`,
    pageSizeParam: `${prefix}_page_size`,
  });
  const query = useQuery({
    ...donationKeyModelsQuery(role, accountId, donationId, keyId, pager, scope, q),
    enabled: queryValid,
  });
  const mutation = useRetainedOperation<Intent, ManualCatalog>(
    (intent, operationKey, context) =>
      'remove' in intent
        ? removeDonationManualModel(
            role,
            donationId,
            keyId,
            intent.remove,
            intent.revision,
            operationKey,
            context.signal,
            scope,
          )
        : addDonationManualModels(
            role,
            donationId,
            keyId,
            intent.entries,
            intent.revision,
            operationKey,
            context.signal,
            scope,
          ),
    async (_intent, _error, context) => {
      context.assertCurrent();
      // All searches and model scopes for this key share one catalog revision.
      // Don't let an earlier in-flight page repopulate a stale revision.
      const pages = { queryKey: donationKeyModelPages(role, accountId, donationId, keyId) };
      await client.cancelQueries(pages);
      context.assertCurrent();
      await client.invalidateQueries(pages, { throwOnError: true });
      context.assertCurrent();
    },
    charityKeys.root(role),
  );
  const { manageBindings } = useDonationActionAccess();
  const editable = active && manageBindings && !isStewardPermissionDenied(mutation.error);
  const lost =
    isUnauthorized(query.error) ||
    isForbidden(query.error) ||
    isUnauthorized(mutation.error) ||
    isForbidden(mutation.error);
  useEffect(() => {
    if (lost) onCapabilityLoss?.();
  }, [lost, onCapabilityLoss]);
  const entries = names
    .replaceAll('\r\n', '\n')
    .split('\n')
    .map((name) => name.trim())
    .filter(Boolean);
  const invalidNames =
    entries.length > 100 ||
    entries.some((name) => exceedsCodePointLimit(name, 512) || /\p{Cc}/u.test(name));
  const revision = query.data?.manual_catalog_revision;
  const submit = (intent: Intent) =>
    mutation.mutate(intent, {
      onSuccess: () => {
        if ('entries' in intent) setNames('');
      },
    });
  const busy =
    mutation.isPending ||
    mutation.outcome === 'unknown' ||
    query.isFetching ||
    Boolean(query.error);
  if (lost) return <p role="alert">{t('common.operations.charity.accessLost')}</p>;
  return (
    <section className="nb-stack">
      <h4>{t('common.manualCandidates.title')}</h4>
      <p>{t('common.manualCandidates.help')}</p>
      <TextFilterBar
        appliedValue={q}
        query={query}
        activeCount={q ? 1 : 0}
        onReset={() => {
          setSearch('');
          setParams((previous) => {
            const next = new URLSearchParams(previous);
            next.delete(`${prefix}_q`);
            next.delete(`${prefix}_page`);
            return next;
          });
        }}
        onSubmit={(term) => {
          setParams((previous) => {
            const next = new URLSearchParams(previous);
            if (term) next.set(`${prefix}_q`, term);
            else next.delete(`${prefix}_q`);
            next.delete(`${prefix}_page`);
            return next;
          });
        }}
        label={t('common.manualCandidates.search')}
        placeholder={t('common.manualCandidates.search')}
        value={search}
        onChange={setSearch}
        limit={512}
        trim
      />
      <div {...pager.results(t('common.manualCandidates.title'))} className="nb-stack">
        {queryValid && query.isPending ? <LoadingState /> : null}
        {query.error ? (
          <ErrorState
            error={query.error}
            onRetry={() => void query.refetch({ cancelRefetch: false })}
          />
        ) : null}
        {query.data?.candidates ? (
          <>
            {query.data.candidates.data.length === 0 ? (
              <p>{t('common.manualCandidates.empty')}</p>
            ) : (
              <ul className="nb-list">
                {query.data.candidates.data.map((candidate) => (
                  <li key={candidate.upstream_model_id} className="nb-row nb-stack nb-stack--xs">
                    <strong className="nb-wrap-anywhere">{candidate.display_name}</strong>
                    <p>
                      {t(sourceCopy[candidate.source])} ·{' '}
                      {t(
                        candidate.verified
                          ? 'common.manualCandidates.discovered'
                          : 'common.manualCandidates.unverified',
                      )}
                    </p>
                    {editable && candidate.manual_entry_id && revision ? (
                      <Button
                        type="button"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => submit({ remove: candidate.manual_entry_id!, revision })}
                      >
                        {t('common.manualCandidates.remove', { name: candidate.display_name })}
                      </Button>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
            <PagePagination
              metadata={query.data.candidates.pagination}
              {...pager.controls}
              busy={busy}
            />
          </>
        ) : null}
      </div>
      {editable ? (
        <fieldset className="nb-stack nb-unframed" disabled={busy || !revision}>
          <Field label={t('common.manualCandidates.names')} size="long">
            {(field) => (
              <textarea
                {...field}
                rows={4}
                value={names}
                onChange={(event) => {
                  if (busy) return;
                  setNames(event.target.value);
                  mutation.reset();
                }}
              />
            )}
          </Field>
          <p>{t('common.manualCandidates.addHelp')}</p>
          {invalidNames ? (
            <p role="alert" className="field-error">
              {t('common.manualCandidates.invalidNames')}
            </p>
          ) : null}
          <FormActions>
            <Button
              type="button"
              variant="primary"
              disabled={entries.length === 0 || invalidNames}
              onClick={() => revision && submit({ entries, revision })}
            >
              {t('common.manualCandidates.add')}
            </Button>
          </FormActions>
        </fieldset>
      ) : (
        <p>
          {active
            ? t('common.manualCandidates.permission', {
                permission: t('management.permissions.labels.charity_manage'),
              })
            : t('common.operations.charity.terminalKeyImmutable')}
        </p>
      )}
      {mutation.error ? <ErrorState error={mutation.error} /> : null}
      {mutation.outcome === 'conflict' ? (
        <p>
          {t(
            mutation.variables && 'remove' in mutation.variables
              ? 'common.manualCandidates.removeConflictHelp'
              : 'common.manualCandidates.conflictHelp',
          )}
        </p>
      ) : null}
      {editable && mutation.outcome === 'unknown' && mutation.variables ? (
        <>
          <p>{t('common.donationReview.unknown')}</p>
          <Button
            type="button"
            disabled={mutation.isPending || query.isFetching}
            onClick={() => mutation.variables && submit(mutation.variables)}
          >
            {t('common.donationReview.retrySame')}
          </Button>
        </>
      ) : null}
      {/* Each visible list owns its read error and retry, even after a rejected write. */}
      {mutation.isSuccess ? (
        <p role="status">
          {t(
            mutation.refreshError && query.error
              ? 'common.operation.refreshFailed'
              : 'common.manualCandidates.saved',
          )}
        </p>
      ) : null}
    </section>
  );
}
