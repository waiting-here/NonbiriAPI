import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Field, FilterBar } from '@shared/components/ui';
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
        setSearch('');
        setMinimum('2');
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
              <select
                {...props}
                value={filters.sort || 'added'}
                onChange={(event) => update({ sort: event.target.value })}
              >
                <option value="added">{t('common.audit.browsers.added')}</option>
                <option value="active">{t('common.audit.browsers.active')}</option>
                <option value="users">{t('common.audit.browsers.mostUsers')}</option>
              </select>
            )}
          </Field>
          <Field label={t('common.audit.browsers.addedWithin')}>
            {(props) => (
              <select
                {...props}
                value={filters.lookback_hours || ''}
                onChange={(event) => update({ lookback_hours: event.target.value })}
              >
                <option value="">{t('common.audit.browsers.retention')}</option>
                <option value="24">{t('common.audit.browsers.day')}</option>
                <option value="168">{t('common.audit.browsers.week')}</option>
              </select>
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
