import type { StewardPermissions } from '@shared/operations/stewardPermissions';
import {
  INFERENCE_LIMITS,
  inferenceCeiling,
  type InferenceLimitDraft,
  type ManagedLimitKey,
} from '@shared/operations/userInferenceLimits';
import { Fragment } from 'react';
import { useTranslation } from 'react-i18next';
import type { AdminUser } from '@shared/operations/managedUsers';
import { formatCount } from '@shared/utils/formatNumber';
import { Field } from './ui';

export function InferenceLimitFields({
  user,
  value,
  onChange,
  limits,
  blockedInheritedLimits,
}: {
  user: AdminUser;
  limits?: StewardPermissions['limits'];
  blockedInheritedLimits?: ManagedLimitKey[];
  value: InferenceLimitDraft;
  onChange: (value: InferenceLimitDraft) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="nb-grid nb-grid--2">
      {INFERENCE_LIMITS.map(({ key, label, max }) => (
        <Field
          key={key}
          label={t(label)}
          help={
            t(
              user[key] === null
                ? 'management.users.limitInherited'
                : 'management.users.limitEffective',
              {
                value: formatCount(user[('effective_' + key) as keyof AdminUser] as string).display,
              },
            ) +
            (limits
              ? ' · ' + t('common.governance.ceiling', { max: inferenceCeiling(key, max, limits) })
              : '') +
            (blockedInheritedLimits?.includes(key)
              ? ' ' + t('common.governance.inheritAboveCeiling')
              : '')
          }
        >
          {(props) => (
            <input
              {...props}
              inputMode="numeric"
              placeholder={t('management.users.inheritLimitHint')}
              value={value[key]}
              onChange={(event) => onChange({ ...value, [key]: event.target.value })}
            />
          )}
        </Field>
      ))}
    </div>
  );
}
export function InferenceLimitSummary({ user }: { user: AdminUser }) {
  const { t } = useTranslation();
  return (
    <dl className="nb-facts nb-facts--inline">
      {INFERENCE_LIMITS.map(({ key, label }) => (
        <Fragment key={key}>
          <dt>{t(label)}</dt>
          <dd>
            <span className="nb-amount">
              {formatCount(user[('effective_' + key) as keyof AdminUser] as string).display}
            </span>
            {user[key] === null ? ' · ' + t('management.users.inheritLimit') : ''}
          </dd>
        </Fragment>
      ))}
    </dl>
  );
}
