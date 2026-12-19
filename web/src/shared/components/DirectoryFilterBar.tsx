import type { ComponentProps } from 'react';
import { useTranslation } from 'react-i18next';
import type { useDirectoryFilters } from '@shared/operations/useDirectoryFilters';
import { RepeatedFilterError, TextFilterBar } from './ui/TextFilterBar';
import { Field } from './ui/Field';

export function DirectoryFilterBar({
  filters,
  query,
  label,
  placeholder,
}: Pick<ComponentProps<typeof TextFilterBar>, 'query' | 'label' | 'placeholder'> & {
  filters: ReturnType<typeof useDirectoryFilters>;
}) {
  const { t } = useTranslation();
  const { user, discord, choices, disabled } = filters;
  const actors = user.name === 'actor_user_id';
  return (
    <TextFilterBar
      appliedValue={filters.query.applied}
      otherFiltersChanged={filters.changed}
      query={filters.showResults ? query : undefined}
      label={label}
      value={filters.query.draft}
      onChange={filters.query.edit}
      placeholder={placeholder}
      limit={filters.searchLimit}
      trim
      disabled={disabled}
      searchError={
        filters.query.repeated ? (
          <RepeatedFilterError onClear={() => filters.clear(filters.query)} />
        ) : undefined
      }
      revealSecondary={filters.reveal}
      submitDisabled={!filters.canSubmit}
      onSubmit={() => filters.apply()}
      activeCount={filters.activeCount}
      onReset={filters.reset}
      secondary={
        <>
          {(actors ? [discord, user] : [user, discord]).map((text) => {
            const external = text === discord;
            const idLabel = external
              ? t(actors ? 'common.blacklist.exactDiscord' : 'management.users.discordId')
              : t(actors ? 'common.blacklist.actorUserID' : 'management.users.userId');
            return (
              <Field
                key={text.name}
                label={idLabel}
                size="short"
                error={
                  text.repeated ? (
                    <RepeatedFilterError onClear={() => filters.clear(text)} />
                  ) : text.invalid ? (
                    t(external ? 'common.account.discordInvalid' : 'management.users.userIdInvalid')
                  ) : undefined
                }
              >
                {(field) => (
                  <input
                    {...field}
                    disabled={disabled}
                    value={text.draft}
                    placeholder={external ? 'Discord ID' : '#ID'}
                    inputMode="numeric"
                    onChange={(e) => text.edit(e.target.value)}
                  />
                )}
              </Field>
            );
          })}
          {choices.map((choice) => (
            <Field
              key={choice.name}
              label={choice.label}
              size="short"
              error={choice.invalid ? t('common.invalidFilterChoice') : undefined}
            >
              {(field) => (
                <select
                  {...field}
                  disabled={disabled}
                  value={choice.value}
                  onChange={(e) => filters.apply(choice, e.target.value)}
                >
                  {choice.invalid && (
                    <option value="invalid" disabled>
                      {t('common.chooseFilter')}
                    </option>
                  )}
                  {choice.options.map(([value, title]) => (
                    <option key={value} value={value}>
                      {title}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          ))}
        </>
      }
    />
  );
}
