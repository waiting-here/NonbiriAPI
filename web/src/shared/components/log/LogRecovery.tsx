import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';
import { formatCredits } from '@shared/utils/formatNumber';
import { exactTextIssue } from '@shared/utils/textLimits';
import type { RoleLogRow, UserLogRow } from './data';
import { CreditNumber } from '../CreditNumber';
import { withWordBreaks } from '../messageText';
import { logResult } from './LogResult';

const guidanceTerms = ['调用费', '积分', '核对', '服务商', '用量', '重发', '付费', '站务'] as const;

function CallCharge({ amount }: { readonly amount: string }) {
  const { t } = useTranslation();
  const message = t('logs.recovery.callCharge', { amount });
  const at = message.indexOf(amount);
  if (at < 0) return <p>{message}</p>;
  return (
    <p>
      {withWordBreaks(message.slice(0, at), guidanceTerms)}
      <CreditNumber value={amount} wrapThousands />
      {withWordBreaks(message.slice(at + amount.length), guidanceTerms)}
    </p>
  );
}

function guidance(row: RoleLogRow, hasFailureSummary: boolean) {
  if (row.rejection_detail?.suggestion) return;
  const result = logResult(row);
  if (result.hint === 'discoveryAcceptedHint')
    return 'common.operations.logs.discoveryAcceptedHint';
  if (result.hint === 'creditsHint') return 'common.operations.logs.presentation.creditsHint';
  if (hasFailureSummary && row.role !== 'user') return;
  if (row.caller_result_class !== 'failed') return;
  if (row.route_kind === 'model_discovery' && row.caller_error_code === 'upstream')
    return 'logs.recovery.discoveryHint';
  if (result.hint) {
    if (row.role === 'user' && row.kind === 'charity')
      return 'common.operations.logs.presentation.charityUpstreamHint';
    if (result.hint === 'keyHint') return 'common.operations.logs.presentation.keyHint';
    if (result.hint === 'rateHint') return 'common.operations.logs.presentation.rateHint';
    if (row.caller_status === 402) return 'logs.recovery.providerBilling';
    return 'common.operations.logs.presentation.retryHint';
  }
  if (
    !row.rejection_detail &&
    (row.rejection_reason ?? row.caller_error_code) === 'service_unavailable'
  ) {
    return row.role === 'user'
      ? 'logs.recovery.unknownCause'
      : 'logs.recovery.unknownCauseManagement';
  }
}

const available =
  '/charity?tab=models&allowed_for_me=true&currently_available=all&available_for_me=true';

function nextSteps(row: UserLogRow) {
  if (row.caller_result_class !== 'failed') return [];
  const code = row.rejection_reason ?? row.caller_error_code;
  if (
    code === 'unauthorized' ||
    (row.caller_status === 401 && row.rejection_stage === 'authorization')
  )
    return [['/keys', 'logs.recovery.checkCallerKey']];
  if (code === 'insufficient_credits')
    return [
      ['/', 'logs.recovery.goCheckin'],
      ['/credits', 'logs.recovery.viewCredits'],
    ];

  const services = ['/endpoints', 'logs.recovery.checkServicesAndKeys'];
  if (row.route_kind === 'model_discovery') return code === 'upstream' ? [services] : [];

  const model =
    row.model && !row.model.includes('[redacted]') && !exactTextIssue(row.model, 512)
      ? encodeURIComponent(row.model)
      : '';
  const type = row.route_kind.slice(row.kind === 'charity' ? 'charity_'.length : 'openai_'.length);
  const operation = '&model_type=' + encodeURIComponent(type);
  if (row.rejection_detail?.parameter_source === 'personal_setting' && row.kind !== 'charity') {
    return [
      [model ? '/models?q=' + model : '/models', 'logs.recovery.checkPersonalModel'],
      services,
    ];
  }
  if (row.rejection_detail?.parameter_source === 'charity_setting' && row.kind === 'charity') {
    return [[available + operation, 'logs.recovery.browseAvailableCharity']];
  }
  if (code === 'invalid_request' || code === 'content_too_short' || code === 'payload_too_large') {
    return [
      [model ? '/debug?model=' + model + operation : '/debug', 'logs.recovery.openDebug'],
      ['/keys#client', 'logs.recovery.checkClientSetup'],
    ];
  }
  if (row.kind === 'charity') {
    if (row.suggest_model_change) {
      return [[available + operation, 'logs.recovery.browseAvailableCharity']];
    }
    if (code === 'level_denied')
      return [[available + operation, 'logs.recovery.browseAllowedCharity']];
  } else {
    const models = [model ? '/models?q=' + model : '/models', 'logs.recovery.checkPersonalModel'];
    if (code === 'unbound_model' || code === 'not_found' || code === 'no_usable_key')
      return [models];
    if (code === 'upstream') return [services, models];
  }
  return [];
}

export function LogRecovery({
  request,
  hasFailureSummary,
  writeFailed,
}: {
  request: RoleLogRow;
  hasFailureSummary: boolean;
  writeFailed: boolean;
}) {
  const { t } = useTranslation();
  const location = useLocation();
  const hint = guidance(request, hasFailureSummary);
  const links = request.role === 'user' ? nextSteps(request) : [];
  const unsuccessful =
    request.caller_result_class === 'failed' || request.caller_result_class === 'cancelled';
  const charged = request.caller_result_class !== null && request.usage.charge !== '0';
  const deduction = request.automatic_actions?.includes('short_content_deduction');
  // A zero call charge can coexist with a release or a separate short-content deduction.
  const showHistory =
    request.role === 'user' &&
    request.route_kind !== 'model_discovery' &&
    (charged ||
      deduction ||
      ((unsuccessful || writeFailed) &&
        request.phase === 'handler' &&
        request.caller_error_code !== 'insufficient_credits'));
  return (
    <>
      {charged && (unsuccessful || writeFailed) && (
        <CallCharge amount={formatCredits(request.usage.charge)} />
      )}
      {deduction && <p>{withWordBreaks(t('logs.recovery.shortDeduction'), guidanceTerms)}</p>}
      {writeFailed &&
        request.caller_result_class === 'success' &&
        request.route_kind !== 'model_discovery' && (
          <p>{withWordBreaks(t('logs.recovery.checkReply'), guidanceTerms)}</p>
        )}
      {hint && <p>{withWordBreaks(t(hint), guidanceTerms)}</p>}
      {(showHistory || links.length > 0) && (
        <div className="nb-actions log-recovery-actions">
          {showHistory && (
            <Link
              className="nb-btn nb-btn--secondary nb-btn--sm"
              to={'/credits?request_id=' + encodeURIComponent(request.id)}
              state={{ returnTo: location.pathname + location.search }}
            >
              {withWordBreaks(t('logs.recovery.requestCredits'), ['积分', '变动'])}
            </Link>
          )}
          {links.map(([to, label]) => (
            <Link key={to} className="nb-btn nb-btn--secondary nb-btn--sm" to={to}>
              {withWordBreaks(t(label), ['可用', '密钥', '服务', '模型', '设置'])}
            </Link>
          ))}
        </div>
      )}
    </>
  );
}
