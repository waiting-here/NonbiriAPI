import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MemoryDiff } from '@shared/agent/AgentParts';
import { ConfirmDialog } from '@shared/components/ConfirmDialog';
import { Button, ChoiceRow, Fold } from '@shared/components/ui';
import type { SiteConfigBundle, SettingsUpdate } from '../../features/operations/core';
import { clearsDiscordChecks, discordKey, discordSummary } from './discordRules';
import { DANGEROUS_GROUPS, settingDependency } from './settingDependencies';
import { MULTILINE_KEYS, reviewSettingValue, utf8Bytes } from './settingValues';
import { settingsLimit, settingsLimitMessage } from './settingsBatch';

export function SettingsReview({
  request,
  choose,
  bundle,
  catalogLabels,
  disabled,
  busy,
  onCancel,
  onSubmit,
}: {
  request: SettingsUpdate;
  choose: boolean;
  bundle: SiteConfigBundle;
  catalogLabels: Readonly<Record<string, string>>;
  disabled: boolean;
  busy: boolean;
  onCancel: () => void;
  onSubmit: (input: SettingsUpdate) => void;
}) {
  const { t } = useTranslation();
  const [choosing, setChoosing] = useState(choose);
  const entries = Object.entries(request.values);
  const [included, setIncluded] = useState(() => new Set(Object.keys(request.values)));
  const confirmation: SettingsUpdate = {
    expected_revision: request.expected_revision,
    values: Object.fromEntries(entries.filter(([key]) => included.has(key))),
  };
  const changed = confirmation.expected_revision !== bundle.revision;
  const limit = settingsLimit(confirmation);
  const dependency = settingDependency(t, { ...bundle.values, ...confirmation.values });
  const blocked = changed || disabled || !included.size || Boolean(limit || dependency);
  const staleNotice = changed && (
    <strong role="alert" className="field-error">
      {t('admin.settings.confirmationChanged')}
    </strong>
  );
  if (choosing) {
    const all = included.size === entries.length;
    return (
      <ConfirmDialog
        key="choose"
        open
        title={t('admin.settings.batchTitle')}
        description={
          <>
            {staleNotice}
            {t('admin.settings.batchHelp')}
          </>
        }
        busy={busy}
        onCancel={onCancel}
        confirmLabel={t('admin.settings.batchReview')}
        confirmDisabled={blocked}
        onConfirm={() => {
          if (!blocked) setChoosing(false);
        }}
      >
        <div className="settings-pick">
          <div className="settings-pick__summary" role="status">
            <strong>
              {t('admin.settings.batchSelected', {
                selected: included.size,
                total: entries.length,
              })}
            </strong>
            <Button
              size="sm"
              variant="link"
              disabled={busy || changed}
              onClick={() => setIncluded(new Set(all ? [] : Object.keys(request.values)))}
            >
              {t(all ? 'admin.settings.batchNone' : 'admin.settings.batchAll')}
            </Button>
            {limit || dependency ? (
              <span className="field-error">
                {limit ? settingsLimitMessage(t, limit) : dependency?.message}
              </span>
            ) : null}
          </div>
          {entries.map(([key, value]) => {
            const entry = bundle.catalog.find((item) => item.key === key);
            if (!entry) return null;
            return (
              <ChoiceRow
                key={key}
                label={catalogLabels[key] ?? key}
                description={
                  typeof value === 'string' &&
                  (value.length > 100 || MULTILINE_KEYS.has(key) || key === discordKey)
                    ? t('admin.settings.batchText', { bytes: utf8Bytes(value) })
                    : reviewSettingValue(t, entry, value)
                }
                checked={included.has(key)}
                disabled={busy || changed}
                onChange={(checked) =>
                  setIncluded((previous) => {
                    const next = new Set(previous);
                    if (checked) next.add(key);
                    else next.delete(key);
                    return next;
                  })
                }
              />
            );
          })}
        </div>
      </ConfirmDialog>
    );
  }
  const groups = new Set(
    bundle.catalog
      .filter((entry) => included.has(entry.key) && DANGEROUS_GROUPS.has(entry.group))
      .map((entry) => entry.group),
  );
  const dangerous = groups.size > 0;
  const onlyDiscord = included.size === 1 && included.has(discordKey);
  const discordUpdate = confirmation.values[discordKey];
  const clearingRules = discordUpdate === '';
  const clearingChecks =
    typeof discordUpdate === 'string' &&
    clearsDiscordChecks(String(bundle.values[discordKey] ?? ''), discordUpdate);
  const remaining = entries.length - included.size;
  const canGoBack = choose && !changed;
  return (
    <ConfirmDialog
      key="review"
      open
      danger={dangerous}
      title={
        onlyDiscord
          ? t('admin.discord.saveTitle')
          : t(remaining ? 'admin.settings.batchConfirm' : 'admin.settings.confirmTitle')
      }
      description={
        <>
          {staleNotice}
          {remaining > 0 && (
            <strong className="settings-pick__kept">
              {t('admin.settings.batchRemaining', { remaining })}
            </strong>
          )}
          {clearingRules && (
            <strong className="dc-impact">{t('admin.discord.clearRulesHelp')}</strong>
          )}
          {clearingChecks && (
            <strong className="dc-impact">{t('admin.discord.clearChecks')}</strong>
          )}
          {!onlyDiscord && groups.has('access') && (
            <span className="settings-pick__effect">
              {t('admin.settings.dangerousDescription')}
            </span>
          )}
          {groups.has('legal') && (
            <span className="settings-pick__effect">{t('admin.settings.legalImpact')}</span>
          )}
          {groups.has('abuse') && (
            <span className="settings-pick__effect">{t('admin.settings.abuseImpact')}</span>
          )}
          {onlyDiscord && !clearingRules && !clearingChecks && t('admin.discord.saveHelp')}
        </>
      }
      confirmLabel={t(remaining ? 'admin.settings.batchSave' : 'admin.settings.saveAll')}
      cancelLabel={canGoBack ? t('admin.settings.batchBack') : undefined}
      confirmDisabled={blocked}
      busy={busy}
      onCancel={canGoBack ? () => setChoosing(true) : onCancel}
      onConfirm={() => {
        if (!blocked) onSubmit(confirmation);
      }}
    >
      <dl className="settings-confirm-list">
        {Object.entries(confirmation.values).map(([key, value]) => {
          const entry = bundle.catalog.find((item) => item.key === key);
          if (!entry) return null;
          const previous = bundle.values[key] ?? null;
          const beforeText = previous === null ? '' : String(previous);
          const afterText = value === null ? '' : String(value);
          const isLong =
            key === discordKey ||
            MULTILINE_KEYS.has(key) ||
            (typeof value === 'string' && (value.includes('\n') || value.length > 160)) ||
            (typeof previous === 'string' && (previous.includes('\n') || previous.length > 160));
          return (
            <div
              key={key}
              className={`settings-confirm-item${isLong ? ' settings-confirm-item--long' : ''}`}
            >
              <dt>{catalogLabels[key] ?? key}</dt>
              <dd>
                {key === discordKey ? (
                  <div className="dc-review">
                    <strong>{t('admin.discord.before')}</strong>
                    <p>{discordSummary(beforeText, t)}</p>
                    <strong>{t('admin.discord.after')}</strong>
                    <p>{discordSummary(afterText, t)}</p>
                  </div>
                ) : isLong ? (
                  <Fold
                    plain
                    defaultOpen={included.size === 1}
                    title={t('common.agent.changes')}
                    meta={`${utf8Bytes(beforeText)} → ${utf8Bytes(afterText)} B`}
                  >
                    <MemoryDiff before={beforeText} after={afterText} />
                  </Fold>
                ) : (
                  <span className="settings-confirm-scalar">
                    {reviewSettingValue(t, entry, previous)} → {reviewSettingValue(t, entry, value)}
                  </span>
                )}
              </dd>
            </div>
          );
        })}
      </dl>
    </ConfirmDialog>
  );
}
