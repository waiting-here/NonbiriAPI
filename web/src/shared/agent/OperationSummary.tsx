import { stewardPermissionKeys, stewardLimitKeys } from '@shared/operations/stewardPermissions';
import { CreditNumber } from '@shared/components/CreditNumber';
import { ModelCallName } from '@shared/components/ModelCallName';
import { UpstreamModelID } from '@shared/components/UpstreamModelID';
import { useTranslation } from 'react-i18next';
import { Fold, StatusBadge } from '@shared/components/ui';
import type { ReactElement } from 'react';
import { creditsFromMilli, formatCredits } from '../../user/games/common/strict';
import { formatCount } from '@shared/utils/formatNumber';
import { NATIVE_SERVICE_LABEL_KEYS, type NativeService } from '@shared/nativeServices';
import { AgentTime, MemoryDiff } from './AgentParts';
import type { OperationPreview, PlanOperation } from './api';

const operationNames: Record<string, string> = {
  'memory.edit': 'common.agent.operationNames.memory',
  'management.cleanup': 'common.agent.operationNames.managementCleanup',
  'donation.review': 'common.agent.operationNames.review',
  'donation.key.update': 'common.agent.operationNames.key',
  'donation.key.failure_policy': 'common.agent.operationNames.failurePolicy',
  'donation.key.reset': 'common.agent.operationNames.resetKey',
  'donation.use.reset': 'common.agent.operationNames.resetUse',
  'donation.handle': 'common.agent.operationNames.handle',
  'users.profile': 'common.agent.operationNames.profile',
  'users.economy': 'common.agent.operationNames.economy',
  'users.ban': 'common.agent.operationNames.ban',
  'users.unban': 'common.agent.operationNames.unban',
  'users.permissions': 'common.agent.operationNames.permissions',
  'users.caller_key_revoke': 'common.agent.operationNames.callerKey',
  'users.mfa_reset': 'common.agent.operationNames.mfa',
  'users.delete': 'common.agent.operationNames.deleteUser',
  'charity.model.create': 'common.agent.operationNames.createModel',
  'charity.model.update': 'common.agent.operationNames.updateModel',
  'charity.model.delete': 'common.agent.operationNames.deleteModel',
  'charity.binding.add': 'common.agent.operationNames.addBinding',
  'charity.binding.update': 'common.agent.operationNames.updateBinding',
  'charity.binding.delete': 'common.agent.operationNames.deleteBinding',
  'charity.binding.apply_preset': 'common.agent.operationNames.applyPreset',
};
const fieldNames: Record<string, string> = {
  endpoint_limit: 'common.agent.changeFields.endpoints',
  rpm_limit: 'common.agent.changeFields.rpm',
  concurrency_limit: 'common.agent.changeFields.concurrency',
  light_rpm_limit: 'common.agent.changeFields.lightRPM',
  light_concurrency_limit: 'common.agent.changeFields.lightConcurrency',
  global_rpm_limit: 'common.agent.changeFields.globalRPM',
  level: 'common.agent.changeFields.level',
  lang: 'common.agent.changeFields.language',
  discord_gate_policy: 'common.agent.changeFields.discordGate',
  target: 'common.agent.changeFields.balance',
  direction: 'common.agent.changeFields.direction',
  amount: 'common.agent.changeFields.amount',
  reason: 'common.agent.changeFields.reason',
  duration_seconds: 'common.agent.changeFields.duration',
  donation_scope: 'management.permissions.scope.title',
  key_id: 'common.agent.changeFields.key',
  use_id: 'common.agent.changeFields.use',
  binding_id: 'common.agent.changeFields.binding',
  max_concurrency: 'common.agent.changeFields.concurrency',
  max_rpm: 'common.agent.changeFields.rpm',
  concurrency_overflow: 'common.keyLimits.concurrencyOverflow',
  rpm_overflow: 'common.keyLimits.rpmOverflow',
  concurrency_queue_limit: 'common.keyLimits.concurrencyQueueLimit',
  rpm_queue_limit: 'common.keyLimits.rpmQueueLimit',
  enabled: 'common.agent.changeFields.enabled',
  price_limit: 'common.agent.changeFields.creditLimit',
  calls_limit: 'common.agent.changeFields.calls',
  tokens_limit: 'common.agent.changeFields.tokens',
  token_reserve: 'common.agent.changeFields.tokenReserve',
  decision: 'common.agent.reviewDecision',
  approval_note: 'common.agent.changeFields.note',
  asset: 'management.resources.resource',
  quantity: 'management.resources.quantity',
  expected_quantity: 'common.agent.previousQuantity',
  charity_model_id: 'common.agent.changeFields.model',
  safe_note: 'common.agent.changeFields.note',
  expires_at: 'common.agent.changeFields.expires',
  threshold: 'common.agent.changeFields.failureThreshold',
  reset_failure_streak: 'common.agent.changeFields.resetFailures',
  provider: 'common.agent.changeFields.provider',
  model: 'common.agent.changeFields.model',
  model_types: 'common.agent.changeFields.apis',
  public_description: 'common.agent.changeFields.description',
  allowed_levels: 'common.agent.changeFields.allowedLevels',
  is_mainstream: 'common.agent.changeFields.mainstream',
  route_strategy: 'common.agent.changeFields.routing',
  pricing: 'common.agent.changeFields.pricing',
  mode: 'common.agent.changeFields.pricingMode',
  user_price: 'common.agent.changeFields.userPrice',
  donor_reward: 'common.agent.changeFields.donorReward',
  user_prices: 'common.agent.changeFields.userPrices',
  donor_rewards: 'common.agent.changeFields.donorRewards',
  uncached_input: 'common.agent.changeFields.input',
  cache_write_input: 'common.agent.changeFields.cacheWrite',
  cache_read_input: 'common.agent.changeFields.cacheRead',
  output: 'common.agent.changeFields.output',
  discount: 'common.agent.changeFields.discount',
  percent: 'common.agent.changeFields.percent',
  donation_key_id: 'common.agent.changeFields.key',
  upstream_model_id: 'common.agent.changeFields.upstreamModel',
  native_services: 'common.agent.changeFields.services',
};
const valueNames: Record<string, string> = {
  approve: 'common.agent.decisions.approve',
  reject: 'common.agent.decisions.reject',
  force_reject: 'common.agent.operationNames.forceReject',
  increase: 'common.agent.changeValues.increase',
  decrease: 'common.agent.changeValues.decrease',
  balance: 'common.agent.changeValues.balance',
  game_balance: 'common.agent.changeValues.gameBalance',
  donation_credit: 'common.agent.changeValues.donationCredit',
  zh: 'common.agent.changeValues.zh',
  en: 'common.agent.changeValues.en',
  per_request: 'common.agent.changeValues.perRequest',
  per_token: 'common.agent.changeValues.perToken',
  per_search_unit: 'common.agent.changeValues.perSearch',
};
function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
function snapshot(value?: string) {
  try {
    return object(JSON.parse(value ?? '{}'));
  } catch {
    return {};
  }
}
export function OperationSummary({
  operation,
  preview,
}: {
  operation: PlanOperation;
  preview?: OperationPreview;
}) {
  const { t } = useTranslation();
  const input = object(operation.input);
  let before = snapshot(preview?.before);
  if (input.key_id && Array.isArray(before.keys)) {
    before = object(before.keys.find((key) => object(key).id === input.key_id));
  }
  const preset = object(before.preset);
  const mappings = Array.isArray(preset.mappings) ? preset.mappings : [];
  const renderValue = (key: string, value: unknown) => {
    if (value === null)
      return t(
        key === 'duration_seconds'
          ? 'common.agent.changeValues.permanent'
          : operation.kind === 'users.profile'
            ? 'common.agent.changeValues.default'
            : 'common.agent.changeValues.noLimit',
      );
    if (typeof value === 'boolean')
      return t(value ? 'common.agent.changeValues.enabled' : 'common.agent.changeValues.disabled');
    if (Array.isArray(value))
      return value
        .map((item) =>
          typeof item === 'string' && item in NATIVE_SERVICE_LABEL_KEYS
            ? t(NATIVE_SERVICE_LABEL_KEYS[item as NativeService])
            : String(item),
        )
        .join(', ');
    if (key === 'expires_at' && typeof value === 'number')
      return <AgentTime value={value * 1000} />;
    if (key === 'duration_seconds' || key === 'users.ban_duration_max_seconds')
      return t('common.agent.changeValues.seconds', { value: formatCount(String(value)).display });
    if (key === 'concurrency_overflow' || key === 'rpm_overflow')
      return t(value === 'queue' ? 'common.keyLimits.queue' : 'common.keyLimits.reject');
    const text = String(value);
    if (key === 'upstream_model_id') return <UpstreamModelID value={text} />;
    if (key.endsWith('_id')) return text;
    if (key === 'donation_scope' && ['none', 'standard', 'enhanced', 'full'].includes(text))
      return t(`management.permissions.scope.${text}.label`);
    if (key.endsWith('_milli') && /^\d{1,30}$/.test(text))
      return (
        <span className="agent-number">
          <CreditNumber value={formatCredits(creditsFromMilli(BigInt(text)))} />{' '}
          {t('common.creditsUnit')}
        </span>
      );
    if (
      key === 'amount' ||
      key === 'price_limit' ||
      [
        'user_price',
        'donor_reward',
        'uncached_input',
        'cache_write_input',
        'cache_read_input',
        'output',
      ].includes(key)
    )
      return (
        <span className="agent-number">
          <CreditNumber value={formatCredits(text)} /> {t('common.creditsUnit')}
        </span>
      );
    return valueNames[text] ? (
      t(valueNames[text])
    ) : /^\d+$/.test(text) ? (
      <span className="agent-number">{formatCount(text).display}</span>
    ) : (
      text
    );
  };
  const fields = (
    value: Record<string, unknown>,
    old: Record<string, unknown>,
    prefix = '',
  ): ReactElement[] =>
    Object.entries(value).flatMap(([key, next]) => {
      const label = fieldNames[key];
      if (!label || JSON.stringify(next) === JSON.stringify(old[key])) return [];
      const name = prefix + t(label);
      if (next && typeof next === 'object' && !Array.isArray(next))
        return fields(object(next), object(old[key]), name + ' · ');
      const previous =
        key === 'level' && typeof old.level === 'object' ? object(old.level).manual : old[key];
      const isLongString =
        typeof next === 'string' &&
        (next.includes('\n') ||
          next.length > 160 ||
          (typeof previous === 'string' && (previous.includes('\n') || previous.length > 160)));
      if (isLongString) {
        return [
          <div key={prefix + key} className="agent-field-diff">
            <strong>{name}</strong>
            <MemoryDiff before={typeof previous === 'string' ? previous : ''} after={next} />
          </div>,
        ];
      }
      return [
        <p key={prefix + key}>
          <strong>{name}: </strong>
          {previous !== undefined ? <>{renderValue(key, previous)} → </> : null}
          {renderValue(key, next)}
        </p>,
      ];
    });
  const policyRows = (kind: 'permissions' | 'limits') => {
    const known = kind === 'permissions' ? stewardPermissionKeys : stewardLimitKeys;
    const proposed = object(input[kind]),
      saved = object(before[kind]);
    return known.flatMap((key) => {
      if (!(key in proposed) || proposed[key] === saved[key]) return [];
      const copyKey = key.replaceAll('.', '_');
      const label =
        kind === 'permissions'
          ? t(`management.permissions.labels.${copyKey}`)
          : t(`management.permissions.limits.${copyKey}`);
      return [
        <p key={key}>
          <strong>{label}</strong> ·{' '}
          {saved[key] !== undefined ? <>{renderValue(key, saved[key])} → </> : null}
          {renderValue(key, proposed[key])}
        </p>,
      ];
    });
  };
  const resourceRoute =
    operation.kind === 'management.api' &&
    (input.route === 'PATCH /admin/api/users/{id}/resources' ||
      input.route === 'PATCH /api/steward/users/{id}/resources');
  const reviewKeys =
    operation.kind === 'donation.review' && Array.isArray(before.keys)
      ? before.keys.map(object)
      : [];
  const reviewCount =
    operation.kind === 'donation.review'
      ? object(before.use_summary)[input.decision === 'force_reject' ? 'total' : 'pending']
      : undefined;
  const name =
    operation.kind === 'donation.review'
      ? input.decision === 'approve'
        ? 'common.agent.operationNames.approveReview'
        : input.decision === 'force_reject'
          ? 'common.agent.operationNames.forceReject'
          : 'common.agent.operationNames.rejectReview'
      : operationNames[operation.kind];
  return (
    <div className="agent-operation-summary nb-stack nb-stack--sm">
      <strong>{name ? t(name) : preview?.title || operation.kind}</strong>
      {operation.target_id && !resourceRoute ? (
        <p>
          {t(
            operation.kind.startsWith('users.')
              ? 'common.agent.targetUser'
              : operation.kind.startsWith('donation.') ||
                  operation.kind === 'charity.binding.apply_preset'
                ? 'common.agent.targetDonation'
                : operation.kind.startsWith('charity.')
                  ? 'common.agent.targetModel'
                  : 'common.agent.targetMemory',
            {
              id:
                operation.target_id === 'chat'
                  ? t('common.agent.chatMemory')
                  : operation.target_id === 'auto_review'
                    ? t('common.agent.reviewMemory')
                    : operation.target_id === 'personal'
                      ? input.owner_id
                        ? t('common.agent.personalMemoryOwner', { id: String(input.owner_id) })
                        : t('common.agent.myMemory')
                      : operation.target_id,
            },
          )}
        </p>
      ) : null}
      {(preview?.dangerous || preview?.requires_elevation) && (
        <div className="nb-actions">
          {preview.dangerous && (
            <StatusBadge tone="bad">{t('common.agent.highRiskOperation')}</StatusBadge>
          )}
          {preview.requires_elevation && (
            <StatusBadge tone="warn">{t('common.agent.elevationNeeded')}</StatusBadge>
          )}
        </div>
      )}
      {fields(input, before)}
      {operation.kind === 'users.permissions' && (
        <>
          {policyRows('permissions')}
          {policyRows('limits')}
        </>
      )}
      {resourceRoute && (
        <>
          {t('common.agent.targetUser', { id: String(object(input.path_params).id ?? '') })}
          {fields(
            Object.fromEntries(
              Object.entries(object(input.body)).filter(([key]) =>
                ['asset', 'direction', 'quantity', 'expected_quantity', 'reason'].includes(key),
              ),
            ),
            {},
          )}
        </>
      )}
      {typeof reviewCount === 'string' && (
        <p>{t('common.agent.reviewScope', { count: formatCount(reviewCount).display })}</p>
      )}
      {reviewKeys.length > 0 && (
        <Fold title={t('common.agent.reviewVisibleKeys', { count: reviewKeys.length })}>
          {reviewKeys.map((key) => (
            <div key={String(key.id)}>
              <strong>
                {t('common.agent.changeFields.key')} #{String(key.id)}
              </strong>
              {typeof key.binding_count === 'string' && (
                <p>
                  {t('common.agent.currentBindingCount', {
                    count: formatCount(key.binding_count).display,
                  })}
                </p>
              )}
              {typeof key.safe_note === 'string' && key.safe_note && (
                <p>
                  {t('common.agent.changeFields.note')} · {key.safe_note}
                </p>
              )}
            </div>
          ))}
        </Fold>
      )}
      {operation.kind === 'management.api' && preview?.approval_input ? (
        <>
          {preview.approval_input === 'protected_values' ? (
            <strong>
              {object(input.path_params).bindingId
                ? t('common.agent.approvalBinding', {
                    model: String(object(input.path_params).id),
                    binding: String(object(input.path_params).bindingId),
                  })
                : t('common.agent.approvalModel', { model: String(object(input.path_params).id) })}
            </strong>
          ) : null}
          {preview.approval_destination ? (
            <div className="nb-stack nb-stack--sm">
              <span>{t('common.agent.approvalDestination')}</span>
              <strong className="mono" dir="ltr">
                {preview.approval_destination}
              </strong>
            </div>
          ) : null}
          <Fold title={t('common.agent.reviewRequest')} lazy>
            <pre className="agent-raw">{JSON.stringify(input, null, 2)}</pre>
          </Fold>
        </>
      ) : operation.kind === 'management.api' && !resourceRoute ? (
        <>
          <p>{t('common.agent.managementRequestHelp')}</p>
          <pre className="agent-raw">{JSON.stringify(input, null, 2)}</pre>
        </>
      ) : null}
      {operation.kind === 'management.cleanup' ? (
        <>
          <p>
            {t('admin.managementHistory.cleanupScope', {
              value: formatCount(String(before.matching_operations ?? '0')).display,
              cutoff: String(before.cutoff_max_id ?? input.cutoff_max_id ?? ''),
            })}
          </p>
          {before.all ? (
            <p>{t('admin.managementHistory.allRecords')}</p>
          ) : (
            Object.entries(object(before.filter)).map(([key, value]) => (
              <p key={key}>
                <strong>
                  {t(`admin.managementHistory.fields.${key}`, { defaultValue: key })}:{' '}
                </strong>
                {typeof value === 'number' ? (
                  <AgentTime value={value} />
                ) : key === 'source' ? (
                  t(`admin.managementHistory.sources.${value}`, { defaultValue: String(value) })
                ) : key === 'outcome' ? (
                  t(`admin.managementHistory.outcomes.${value}`, { defaultValue: String(value) })
                ) : key === 'domain' ? (
                  t(`admin.managementHistory.domains.${value}`, { defaultValue: String(value) })
                ) : (
                  String(value)
                )}
              </p>
            ))
          )}
          <p className="nb-small nb-muted">{t('admin.managementHistory.cleanupConsequence')}</p>
        </>
      ) : null}
      {operation.kind === 'charity.binding.apply_preset' ? (
        <>
          <p>
            <strong>{t('common.agent.presetChannel')}: </strong>
            {String(object(before.channel).name ?? input.channel_id ?? '')}
          </p>
          {mappings.length ? (
            <Fold title={t('common.agent.presetMappings', { count: mappings.length })}>
              {mappings.map((value, index) => {
                const mapping = object(value);
                return (
                  <p key={index}>
                    {renderValue('upstream_model_id', mapping.upstream_model_id ?? '')} →{' '}
                    {typeof mapping.full_name === 'string' && mapping.full_name ? (
                      <bdi className="agent-mapping-target">
                        <ModelCallName value={mapping.full_name} />
                      </bdi>
                    ) : (
                      t('common.agent.targetModel', { id: String(mapping.charity_model_id ?? '') })
                    )}
                  </p>
                );
              })}
            </Fold>
          ) : null}
          <p className="nb-small nb-muted">{t('common.agent.presetSkips')}</p>
        </>
      ) : null}
      {Array.isArray(input.targets)
        ? input.targets.map((target, index) => (
            <div key={index}>{fields(object(target), {}, String(index + 1) + '. ')}</div>
          ))
        : null}
    </div>
  );
}
