import { humanReadableSeconds } from '@shared/utils/humanReadableSeconds';
import { formatCredits } from '@shared/utils/formatNumber';
import { useEffect, useId, useRef, useState, type ComponentPropsWithoutRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Field, Fold, Segmented, Toggle } from './ui';
import { permissionPresentationCopy } from './permissionPresentationCopy';
import {
  DONATION_SCOPES,
  STEWARD_LIMIT_MAXIMUMS,
  STEWARD_PERMISSION_DEFAULTS,
  stewardLimitKeys,
  type StewardPermission,
  type StewardLimit,
  type StewardPermissions,
} from '@shared/operations/stewardPermissions';
import {
  applyPermissionPair,
  permissionPairMode,
  type PermissionGroup,
  type PermissionMode,
} from '@shared/operations/stewardPermissionGroups';
import {
  displayLimit,
  isMoney,
  limitGrants,
  parseStewardLimitInput,
  type SettingKey,
  type PermissionDraft,
} from '@shared/operations/stewardPermissionDraft';

function limitSummary(key: StewardLimit, input: string, language: string) {
  const value = parseStewardLimitInput(key, input);
  if (value === null) return input || '—';
  if (key === 'users.ban_duration_max_seconds')
    return humanReadableSeconds(Number(value), language);
  return formatCredits(displayLimit(key, value));
}

function LimitInput({ value, ...props }: ComponentPropsWithoutRef<'input'> & { value: string }) {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const [compact, setCompact] = useState(() => typeof ResizeObserver === 'undefined');
  // Some number pickers reserve space for their stepper without reporting text overflow.
  useEffect(() => {
    const node = input.current;
    if (!node || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      const font = parseFloat(getComputedStyle(node).fontSize);
      setCompact(
        node.scrollWidth > node.clientWidth + 1 ||
          node.clientWidth < (value.length * 0.65 + 2) * font,
      );
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [value]);
  return (
    <div className="perm-input">
      <input {...props} ref={input} type="number" value={value} />
      {compact && value.length <= 32 && /^-?\d+(?:\.\d+)?$/.test(value) && (
        <span className="perm-reading" aria-hidden="true">
          {t('management.permissions.inputValue')}{' '}
          {formatCredits(value)
            .split(',')
            .map((part, index, parts) => (
              <span key={index}>
                {part}
                {index < parts.length - 1 ? ',' : ''}
              </span>
            ))}
        </span>
      )}
    </div>
  );
}

type Actions = {
  draft: PermissionDraft;
  policy: StewardPermissions;
  edit: (draft: PermissionDraft) => void;
  changed: ReadonlySet<SettingKey>;
  restore: (key: SettingKey) => void;
  locked: boolean;
  locate: (key: SettingKey) => void;
};
const copyKey = (key: string) => key.replaceAll('.', '_');

function Undo({ name, onClick, locked }: { name: string; onClick: () => void; locked: boolean }) {
  const { t } = useTranslation();
  return (
    <Button
      size="sm"
      variant="link"
      aria-label={t('management.permissions.restoreItem', { name })}
      onClick={onClick}
      disabled={locked}
    >
      {t('management.permissions.restore')}
    </Button>
  );
}

function DonationScope({ draft, policy, edit, locked, changed, restore }: Actions) {
  const { t } = useTranslation();
  const id = useId();
  const title = t('management.permissions.scope.title');
  return (
    <fieldset
      role="radiogroup"
      className="perm-scope"
      id="grant-donation_scope"
      aria-label={title}
      aria-describedby={id + '-help'}
    >
      <legend>{title}</legend>
      <div className="perm-line">
        <p id={id + '-help'}>{t('management.permissions.scope.help')}</p>
        {changed.has('donation_scope') && (
          <div className="perm-line perm-delta">
            <span>
              {t('management.permissions.amount', {
                value: t(`management.permissions.scope.${policy.donation_scope}.label`),
              })}
            </span>
            <Undo name={title} onClick={() => restore('donation_scope')} locked={locked} />
          </div>
        )}
      </div>
      <div className="perm-scopes">
        {DONATION_SCOPES.map((scope) => {
          const name = t(`management.permissions.scope.${scope}.label`);
          return (
            <label key={scope}>
              <input
                name={id}
                type="radio"
                aria-label={name}
                aria-describedby={id + scope}
                checked={scope === draft.donation_scope}
                disabled={locked}
                onChange={() => edit({ ...draft, donation_scope: scope })}
              />
              <strong>{name}</strong>
              <span id={id + scope}>{t(`management.permissions.scope.${scope}.description`)}</span>
            </label>
          );
        })}
      </div>
      {draft.donation_scope === 'none' && (
        <p className="perm-warn">{t('management.permissions.scopeOff')}</p>
      )}
    </fieldset>
  );
}

export function GrantGroup({
  group,
  visible,
  showScope,
  expanded,
  ...actions
}: Actions & {
  group: PermissionGroup;
  visible: StewardPermission[];
  showScope: boolean;
  expanded: boolean;
}) {
  const { t, i18n } = useTranslation();
  const copy = permissionPresentationCopy(t);
  const { permissions } = actions.draft;
  const { locked, changed, draft, edit, restore, locate } = actions;
  const title = copy.groups[group.id].title;
  const nameFor = (key: StewardPermission) => t(`management.permissions.labels.${copyKey(key)}`);
  const hint = (missing: StewardPermission, why: string) => (
    <div className="perm-warn">
      {why}{' '}
      <Button variant="link" size="sm" onClick={() => locate(missing)}>
        {nameFor(missing)}
      </Button>
    </div>
  );
  const toggle = (key: StewardPermission) => {
    const label = nameFor(key);
    const limits = stewardLimitKeys.filter((limit) => limitGrants[limit] === key);
    return (
      <div className="perm-grant" key={key} data-dirty={changed.has(key)} id={'grant-' + key}>
        <Toggle
          label={label}
          description={t(
            STEWARD_PERMISSION_DEFAULTS[key]
              ? 'management.permissions.defaultAllowed'
              : 'management.permissions.defaultDenied',
          )}
          checked={permissions[key]}
          disabled={locked}
          onChange={(value) => edit({ ...draft, permissions: { ...permissions, [key]: value } })}
        />
        {key === 'donations.force_reject' &&
          permissions[key] &&
          !permissions['donations.review'] &&
          hint('donations.review', t('management.permissions.forceNeedsReview'))}
        {limits.map((limit) => (
          <button key={limit} type="button" className="perm-jump" onClick={() => locate(limit)}>
            {limit === 'users.ban_duration_max_seconds'
              ? t('management.permissions.banLimit')
              : t(`management.permissions.limits.${copyKey(limit)}`)}{' '}
            · <b>{limitSummary(limit, draft.inputs[limit], i18n.language)}</b>
          </button>
        ))}
        {changed.has(key) && <Undo name={label} onClick={() => restore(key)} locked={locked} />}
      </div>
    );
  };
  const needs: StewardPermission[] = [];
  if (permissions['blacklist.add'] && !permissions['users.ban']) needs.push('users.ban');
  if (permissions['blacklist.add'] && !permissions['users.ban_permanent'])
    needs.push('users.ban_permanent');
  return (
    <section className="permission-group" aria-label={title}>
      <header>
        <h3>{title}</h3>
        <p>{copy.groups[group.id].help}</p>
      </header>
      {!permissions['users.read'] &&
        visible.some((k) => k.startsWith('users.') && k !== 'users.read' && permissions[k]) &&
        hint('users.read', t('management.permissions.usersEntry'))}
      {showScope && <DonationScope {...actions} />}
      {visible.length > 0 && (
        <div className="perm-grid">
          {visible
            .filter((key) => !group.pairs?.some((pair) => pair.read === key || pair.manage === key))
            .map(toggle)}
          {(group.pairs ?? [])
            .filter((pair) => visible.includes(pair.read) || visible.includes(pair.manage))
            .map((pair) => {
              const mode = permissionPairMode(permissions, pair);
              const title = copy.pairs[pair.id];
              return (
                <div
                  key={pair.id}
                  className="perm-pair"
                  data-dirty={changed.has(pair.read) || changed.has(pair.manage)}
                >
                  <div className="perm-line">
                    <strong>{title}</strong>
                    <Segmented<PermissionMode>
                      label={title}
                      value={mode}
                      disabled={locked}
                      options={(
                        [
                          'off',
                          'read',
                          'manage',
                          ...(mode === 'custom' ? ['custom'] : []),
                        ] as PermissionMode[]
                      ).map((value) => ({ value, label: copy.modes[value] }))}
                      onChange={(next) =>
                        edit({
                          ...draft,
                          permissions: applyPermissionPair(permissions, pair, next),
                        })
                      }
                    />
                  </div>
                  <p>
                    {mode === 'custom'
                      ? t('management.permissions.pairedOff')
                      : t('management.permissions.manageIncludes', {
                          action: nameFor(pair.manage),
                        })}
                  </p>
                  {pair.id === 'blacklist' && permissions['blacklist.add'] && (
                    <div className="perm-together">
                      {needs.length > 0 && (
                        <div className="perm-warn">
                          {t('management.permissions.missing')}{' '}
                          {needs.map((key) => (
                            <Button key={key} variant="link" size="sm" onClick={() => locate(key)}>
                              {nameFor(key)}
                            </Button>
                          ))}
                        </div>
                      )}
                      <p>{t('management.permissions.conditional')}</p>
                    </div>
                  )}
                  <Fold
                    plain
                    title={t('management.permissions.individual')}
                    key={expanded ? 'matches' : 'summary'}
                    defaultOpen={expanded || mode === 'custom'}
                  >
                    {toggle(pair.read)}
                    {toggle(pair.manage)}
                  </Fold>
                </div>
              );
            })}
        </div>
      )}
    </section>
  );
}

export function PermissionLimits({
  visible,
  draft,
  edit,
  policy,
  changed,
  restore,
  locked,
  locate,
  onEditing,
}: Actions & { visible: StewardLimit[]; onEditing: (key: StewardLimit | null) => void }) {
  const { t, i18n } = useTranslation();
  const title = t('management.permissions.limitsTitle');
  return (
    <section className="permission-group" aria-label={title}>
      <header>
        <h3>{title}</h3>
        <p>{t('management.permissions.limitsHelp')}</p>
      </header>
      <div className="perm-grid">
        {visible.map((key) => {
          const name = t(`management.permissions.limits.${copyKey(key)}`);
          const max = displayLimit(key, STEWARD_LIMIT_MAXIMUMS[key]);
          const update = (value: string) =>
            edit({ ...draft, inputs: { ...draft.inputs, [key]: value } });
          const value = parseStewardLimitInput(key, draft.inputs[key]);
          const associated = limitGrants[key];
          const days =
            key === 'users.ban_duration_max_seconds' &&
            value !== null &&
            Number(value) % 86400 === 0
              ? Number(value) / 86400
              : 0;
          return (
            <div
              id={'grant-' + key}
              key={key}
              data-dirty={changed.has(key)}
              className="perm-limit"
              onFocusCapture={() => onEditing(key)}
              onBlurCapture={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget)) onEditing(null);
              }}
            >
              <Field
                label={name}
                error={value === null ? t('management.permissions.invalidLimit') : undefined}
                help={t('management.permissions.maximum', { value: max })}
              >
                {(field) => (
                  <div className="perm-value">
                    <LimitInput
                      {...field}
                      inputMode={isMoney(key) ? 'decimal' : 'numeric'}
                      min="0"
                      max={max}
                      step={isMoney(key) ? '0.001' : '1'}
                      disabled={locked}
                      value={draft.inputs[key]}
                      onChange={(e) => update(e.target.value)}
                    />
                    <Button
                      size="sm"
                      disabled={locked || value === STEWARD_LIMIT_MAXIMUMS[key]}
                      onClick={() => update(max)}
                    >
                      {t('management.permissions.limitMax')}
                    </Button>
                  </div>
                )}
              </Field>
              {key === 'users.ban_duration_max_seconds' && (
                <div className="perm-line">
                  {[1, 7, 30, 365].map((n) => (
                    <Button
                      key={n}
                      variant="ghost"
                      size="sm"
                      disabled={locked}
                      aria-pressed={days === n}
                      onClick={() => update(String(n * 86400))}
                    >
                      {n === 1
                        ? t('management.users.banOneDay')
                        : t('management.users.banPresetLabel', { days: n })}
                    </Button>
                  ))}
                  {value !== null && Number(value) > 0 && (
                    <span>
                      {t('management.permissions.duration', {
                        value: humanReadableSeconds(Number(value), i18n.language),
                      })}
                    </span>
                  )}
                </div>
              )}
              <button type="button" className="perm-jump" onClick={() => locate(associated)}>
                {t('management.permissions.limitUsedBy')} ·{' '}
                {t(`management.permissions.labels.${copyKey(associated)}`)}
              </button>
              {key === 'users.endpoint_limit_max' && (
                <p>{t('management.permissions.endpointHelp')}</p>
              )}
              {!draft.permissions[associated] ? (
                <p className="perm-warn">{t('management.permissions.grantNeeded')}</p>
              ) : value === '0' ? (
                <p className="perm-warn">{t('management.permissions.zeroLimit')}</p>
              ) : null}
              {changed.has(key) && (
                <div className="perm-line perm-delta">
                  <span>
                    {t('management.permissions.amount', {
                      value: displayLimit(key, policy.limits[key]),
                    })}
                  </span>
                  <Undo name={name} onClick={() => restore(key)} locked={locked} />
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
