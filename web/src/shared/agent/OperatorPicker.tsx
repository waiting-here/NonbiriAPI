import { useEffect, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Field, FilterBar, WrappingSelect } from '@shared/components/ui';
import { LoadingState } from '@shared/components/States';
import { PagePagination } from '@shared/operations/PagePagination';
import type { PagePager } from '@shared/operations/usePagePager';
import { exceedsSearchLimit } from '@shared/utils/textLimits';
import { retainQueryScope } from '@shared/query/retain';
import { agentRoot, getMemoryOwners, pageMetadata } from './api';
import { AgentError } from './AgentParts';

export function OperatorPicker({
  account,
  active,
  scope,
  owner,
  onSelect,
  onCurrentOwner,
  pager,
  children,
}: {
  account: string;
  active: boolean;
  scope: 'stewards' | 'others';
  owner: string;
  onSelect: (id: string) => void;
  onCurrentOwner?: (id: string) => void;
  pager: PagePager;
  children?: (label: (id: string) => string, select: (id: string) => void) => ReactNode;
}) {
  const { t } = useTranslation();
  const [search, setSearch] = useState('');
  const [labels, setLabels] = useState<Record<string, string>>({});
  const query = search.trim();
  const tooLong = exceedsSearchLimit(query, { bytes: 128 });
  const root = [...agentRoot('admin', account), 'memory-owners', scope];
  const list = useQuery({
    queryKey: [...root, query, pager.page, pager.pageSize],
    placeholderData: retainQueryScope(root),
    queryFn: ({ signal }) => getMemoryOwners(scope, query, pager.page, pager.pageSize, signal),
    enabled: active && !tooLong,
    retry: false,
  });
  const current = list.data?.current_owner_id;
  useEffect(() => {
    if (current) onCurrentOwner?.(current);
  }, [current, onCurrentOwner]);

  const steward = scope === 'stewards';
  const title = steward ? t('common.agent.drivers.steward') : t('common.agent.memoryOwner');
  // Keep the selected operator identifiable across pages, but never offer
  // matches from a previous search while the new results are on the way.
  const items = !tooLong && !list.isPlaceholderData && !list.error ? (list.data?.items ?? []) : [];
  const names = new Map(items.map((item) => [item.id, item.label]));
  const nameFor = (id: string) => names.get(id) ?? labels[id];
  const label = (id: string) => {
    const name = nameFor(id);
    return name && name !== id ? '#' + id + ' · ' + name : '#' + id;
  };
  function select(id: string) {
    const name = nameFor(id);
    if (name && labels[id] !== name) setLabels((saved) => ({ ...saved, [id]: name }));
    onSelect(id);
  }
  function change(value: string) {
    setSearch(value);
    if (value.trim() !== query) pager.reset();
  }

  return (
    <div className="nb-stack nb-stack--sm">
      <FilterBar
        query={tooLong ? undefined : list}
        activeCount={query ? 1 : 0}
        onReset={() => change('')}
        resetDisabled={!search}
        search={
          <Field
            label={
              steward
                ? t('common.agent.drivers.stewardSearch')
                : t('common.agent.memoryOwnerSearch')
            }
            help={
              steward
                ? t('common.agent.drivers.stewardHint')
                : t('common.agent.memoryOwnerPlaceholder')
            }
            error={tooLong ? t('common.searchTooManyBytes', { limit: 128 }) : undefined}
          >
            {(props) => (
              <input
                {...props}
                type="search"
                value={search}
                onChange={(event) => change(event.target.value)}
              />
            )}
          </Field>
        }
      />
      <div {...pager.results(t('common.agent.operatorResults'))} className="nb-stack nb-stack--sm">
        <Field label={title}>
          {(props) => (
            <WrappingSelect
              {...props}
              value={owner}
              onChange={(event) => select(event.target.value)}
              options={[
                {
                  value: '',
                  label: steward
                    ? t('common.agent.drivers.chooseSteward')
                    : t('common.agent.myMemory'),
                },
                ...(owner && !names.has(owner)
                  ? [
                      {
                        value: owner,
                        label: t('common.agent.selectedOperator', { name: label(owner) }),
                      },
                    ]
                  : []),
                ...items.map((item) => ({ value: item.id, label: label(item.id) })),
              ]}
            />
          )}
        </Field>
        {tooLong ? null : list.error ? (
          <AgentError error={list.error} onRetry={() => void list.refetch()} />
        ) : list.data ? (
          <>
            {!list.isPlaceholderData && items.length === 0 ? (
              <p role="status" className="nb-small nb-muted">
                {query
                  ? t('common.agent.noOperatorMatches')
                  : steward
                    ? t('common.agent.drivers.noStewards')
                    : t('common.agent.noOtherOwners')}
              </p>
            ) : null}
            <PagePagination
              metadata={pageMetadata(list.data)}
              busy={list.isFetching}
              {...pager.controls}
            />
          </>
        ) : (
          <LoadingState />
        )}
      </div>
      {children?.(label, select)}
    </div>
  );
}
