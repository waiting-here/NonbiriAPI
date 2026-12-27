import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Field, FilterBar } from '@shared/components/ui';
import { WrappingSelect } from '@shared/components/ui/WrappingSelect';
import type { BrowserFilters as Filters } from './browserAPI';
import { browserMinimum } from './auditWindow';

export function BrowserFilters({
  filters,
  profiles,
  update,
}: {
  filters: Filters;
  profiles: boolean;
  update: (filters: Filters) => void;
}) {
  const { t } = useTranslation();
  const [search, setSearch] = useState(filters.q ?? '');
  const [minimum, setMinimum] = useState(filters.min_users ?? '2');
  const { value: count, error } = browserMinimum(minimum);
  const pending =
    count !== null &&
    (search.trim() !== (filters.q ?? '').trim() || count !== (filters.min_users ?? '2'));
  return (
    <FilterBar
      role="search"
      activeCount={
        Number(!!filters.user_id) +
        Number(!!filters.q) +
        Number(!!filters.lookback_hours) +
        Number(!!filters.min_users)
      }
      submitDisabled={count === null}
      onSubmit={() => {
        if (count === null) return;
        setMinimum(count);
        update({ q: search.trim(), min_users: count === '2' ? '' : count });
      }}
      onReset={() => {
        setSearch(filters.q ?? '');
        setMinimum(filters.min_users ?? '2');
        update({ user_id: '', q: '', min_users: '', sort: 'added', lookback_hours: '' });
      }}
      search={
        <Field label={t('common.audit.browsers.search')} size="long">
          {(props) => (
            <input
              {...props}
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={t(
                profiles
                  ? 'common.audit.browsers.searchProfiles'
                  : 'common.audit.browsers.searchID',
              )}
            />
          )}
        </Field>
      }
      footer={
        pending && (
          <small role="status" className="nb-muted">
            {t('common.searchNotApplied')}
          </small>
        )
      }
      secondaryAlwaysVisible
      secondary={
        <>
          <Field label={t('common.audit.browsers.sort')}>
            {(props) => (
              <WrappingSelect
                {...props}
                value={filters.sort || 'added'}
                onChange={(event) => update({ sort: event.target.value })}
                options={[
                  { value: 'added', label: t('common.audit.browsers.added') },
                  { value: 'active', label: t('common.audit.browsers.active') },
                  { value: 'users', label: t('common.audit.browsers.mostUsers') },
                ]}
              />
            )}
          </Field>
          <Field label={t('common.audit.browsers.addedWithin')}>
            {(props) => (
              <WrappingSelect
                {...props}
                value={filters.lookback_hours || ''}
                onChange={(event) => update({ lookback_hours: event.target.value })}
                options={[
                  { value: '', label: t('common.audit.browsers.retention') },
                  { value: '24', label: t('common.audit.browsers.day') },
                  { value: '168', label: t('common.audit.browsers.week') },
                ]}
              />
            )}
          </Field>
          <Field
            label={t('common.audit.browsers.minimum')}
            size="short"
            error={
              error
                ? t(
                    error === 'minimumTooLarge'
                      ? 'common.audit.browsers.minimumTooLarge'
                      : 'common.audit.browsers.minimumError',
                  )
                : undefined
            }
          >
            {(props) => (
              <input
                {...props}
                type="text"
                inputMode="numeric"
                value={minimum}
                onChange={(event) => setMinimum(event.target.value)}
              />
            )}
          </Field>
        </>
      }
    />
  );
}
