import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Amount } from '@shared/components/Amount';
import { NumberEntry } from '@shared/components/ui/NumberEntry';
import { useLoanText } from '@shared/components/loanCopy';
import {
  Affix,
  Button,
  Field,
  Fields,
  Fold,
  Note,
  Panel,
  PanelBody,
  PanelHead,
  Toggle,
} from '@shared/components/ui';
import { loanMilli } from '@shared/operations/loans';
import { formatCredits } from '@shared/utils/formatNumber';
import type { ActivitiesConfig } from '../operations/economy';
import {
  activityAmount,
  changedSettings,
  checkLoanDraft,
  configValues,
  normalizedConfig,
  tierFields,
  type ConfigKey,
} from './configuration';

export function SettingsChanges({
  current,
  draft,
  base,
  submitted,
  onReview,
  disabled,
}: {
  current: ActivitiesConfig;
  draft: ActivitiesConfig;
  base: ActivitiesConfig;
  submitted: boolean;
  onReview: () => void;
  disabled: boolean;
}) {
  const text = useLoanText();
  const { t } = useTranslation();
  const stale = !submitted && current.revision !== draft.revision;
  const original = configValues(base);
  const before = submitted ? original : configValues(current);
  const after = configValues(draft);
  const keys = changedSettings(base, draft).filter((key) => before[key] !== after[key]);
  if (!keys.length && !stale) return null;
  const { issues } = checkLoanDraft(draft);
  const label: Record<ConfigKey, string> = {
    master: text('活动总开关', 'Activities'),
    thursday: text('疯狂星期四', 'Thursday event'),
    welfare: text('每日低保', 'Game welfare'),
    threshold: text('低保门槛', 'Welfare threshold'),
    cap: text('低保上限', 'Welfare cap'),
    loan: text('赛博网贷', 'Cyber loan'),
    first: t('common.operations.management.loanTier', { tier: 1 }),
    second: t('common.operations.management.loanTier', { tier: 2 }),
    third: t('common.operations.management.loanTier', { tier: 3 }),
    disbursement: text('到账比例', 'Disbursement ratio'),
    repayment: text('还款比例', 'Repayment ratio'),
  };
  function display(key: ConfigKey, value: string | boolean) {
    if (typeof value === 'boolean') return value ? text('开', 'On') : text('关', 'Off');
    if (activityAmount(value) === null) return text('待修正', 'Check value');
    if (key === 'disbursement' || key === 'repayment') return '× ' + value;
    return (
      <Amount
        value={loanMilli(value)}
        unit={key === 'cap' || key === 'threshold' ? text('游戏积分', 'game credits') : undefined}
      />
    );
  }
  return (
    <div className="activity-review">
      {stale && (
        <>
          <strong>{text('编辑期间已变更', 'Changed since you started editing')}</strong>
          <ul>
            {changedSettings(base, current).map((key) => (
              <li key={key}>
                <span>{label[key]}</span>
                <span>
                  {display(key, original[key])} → <b>{display(key, before[key])}</b>
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      {keys.length > 0 && (
        <>
          <strong>
            {submitted
              ? text('原设置 → 已提交的值', 'Original settings → submitted values')
              : stale
                ? text('当前设置 → 你的草稿', 'Current settings → your draft')
                : text('当前设置 → 保存后', 'Current → after saving')}
          </strong>
          <ul>
            {keys.map((key) => (
              <li key={key}>
                <span>{label[key]}</span>
                <span>
                  {display(key, before[key])} →{' '}
                  <b>{issues[key] ? text('待修正', 'Check value') : display(key, after[key])}</b>
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      {stale && (
        <Note
          tone="warn"
          action={
            <Button type="button" disabled={disabled} onClick={onReview}>
              {text('按最新设置核对', 'Review latest settings')}
            </Button>
          }
        >
          {keys.length
            ? text(
                '核对后保留你改过的项，其余采用最新设置。试算会重新计算，确认后再保存。',
                'Review keeps your edits and updates the other fields. Check the new estimates before saving.',
              )
            : text(
                '最新设置已包含你的修改。核对后即可清除相同的草稿。',
                'Your edits already match the latest settings. Review to clear the draft.',
              )}
        </Note>
      )}
    </div>
  );
}

export function ActivitySettings({
  config,
  needsReview,
  disabled,
  onChange,
  welfareBalance,
  needsPeriod,
}: {
  config: ActivitiesConfig;
  needsReview: boolean;
  disabled: boolean;
  onChange: (value: ActivitiesConfig) => void;
  welfareBalance?: bigint;
  needsPeriod: boolean;
}) {
  const text = useLoanText();
  const { t } = useTranslation();
  const normalized = normalizedConfig(config);
  const { valid: validLoan, issues, limit } = checkLoanDraft(config);
  const receiveHint = text(
    '大于 0、小于 1，最多三位小数。',
    'Between 0 and 1, with up to three decimal places.',
  );
  const repayHint = text(
    '大于 1，最多三位小数。',
    'Greater than 1, with up to three decimal places.',
  );
  function tierError(index: number) {
    switch (issues[tierFields[index]]) {
      case 'amount':
        return text(
          '请输入 1 到 9,000,000,000,000 之间的整数，开头不加零。',
          'Enter a whole number from 1 to 9,000,000,000,000 without leading zeros.',
        );
      case 'order':
        return text(`须高于第 ${index} 档。`, `Enter an amount greater than tier ${index}.`);
      case 'limit': {
        const maximum = formatCredits(String(limit));
        return text(
          `按当前还款比例，最多可填 ${maximum}。也可以调低还款比例。`,
          `This repayment ratio allows up to ${maximum}. You can also lower the ratio.`,
        );
      }
    }
  }
  const gameCredits = text('游戏积分', 'game credits');
  const cap = activityAmount(config.welfare.cap);
  const share = welfareBalance !== undefined ? welfareBalance / 10n : null;
  const zeroThreshold = normalized.welfare.threshold === '0';
  const welfareHint = text(
    '请输入 0 至 9,000,000,000,000 的金额，最多三位小数。',
    'Enter 0–9,000,000,000,000 with up to three decimal places.',
  );
  return (
    <Panel className="activity-settings">
      <PanelHead
        title={t('admin.activities.config.title')}
        description={text(
          '总开关控制低保、借款、疯狂星期四和签到活动。每日签到、抽卡和限时活动各自设置。',
          'The master switch controls welfare, loans, Thursday entries and sign-in events. Daily check-ins, draws and limited events have separate settings.',
        )}
        actions={
          <Toggle
            label={t('admin.activities.config.masterEnabled')}
            disabled={disabled}
            checked={config.master_enabled}
            onChange={(master_enabled) => onChange({ ...config, master_enabled })}
          />
        }
      />
      <PanelBody>
        {!config.master_enabled && (
          <p className="activity-master-note">
            {text(
              '总开关关闭时会保留各项设置。重新开启后，已发布且在活动期内的签到也会恢复。',
              'Individual settings stay in place while paused. Enabling the master switch also resumes published sign-in events within their dates.',
            )}
          </p>
        )}
        <div className="activity-setting">
          <Toggle
            label={t('admin.activities.config.welfareEnabled')}
            checked={config.welfare.enabled}
            disabled={disabled}
            onChange={(enabled) => onChange({ ...config, welfare: { ...config.welfare, enabled } })}
          />
          <div className="nb-stack">
            <Fields columns={2}>
              {(['threshold', 'cap'] as const).map((key) => (
                <Field
                  key={key}
                  label={
                    key === 'threshold'
                      ? t('admin.activities.config.welfareThreshold')
                      : t('admin.activities.config.welfareCap')
                  }
                  error={activityAmount(config.welfare[key]) === null ? welfareHint : undefined}
                  help={
                    key === 'threshold'
                      ? text(
                          '游戏积分加上对局预扣，低于门槛才能领。',
                          'Game credits plus refundable holds must be below this amount.',
                        )
                      : text(
                          '每日一次，按低保池余额的 10% 发，最多领到这个数。',
                          'Once per site day. Pay 10% of the welfare pool, up to this amount.',
                        )
                  }
                >
                  {(props) => (
                    <NumberEntry
                      {...props}
                      unit={gameCredits}
                      disabled={disabled}
                      inputMode="decimal"
                      value={config.welfare[key]}
                      onChange={(e) =>
                        onChange({
                          ...config,
                          welfare: { ...config.welfare, [key]: e.target.value },
                        })
                      }
                    />
                  )}
                </Field>
              ))}
            </Fields>
            {config.welfare.enabled && (cap === '0' || zeroThreshold) && (
              <Note tone="warn">
                {cap === '0'
                  ? text(
                      '上限为 0，开启低保也不会发放积分。',
                      'A zero cap pays nothing, even when welfare is on.',
                    )
                  : text(
                      '门槛为 0，游戏积分不为负的用户都领不到。',
                      'A zero threshold excludes everyone with a non-negative game balance.',
                    )}
              </Note>
            )}
            <p className="activity-estimate">
              {welfareBalance !== undefined && (
                <>
                  {text('低保池余额', 'Welfare pool')} <Amount value={welfareBalance} /> ·{' '}
                </>
              )}
              {!needsReview && share !== null && cap !== null && (
                <>
                  {text('单次金额试算', 'Estimated payout per claim')}{' '}
                  <Amount
                    value={share < loanMilli(cap) ? share : loanMilli(cap)}
                    unit={gameCredits}
                  />{' '}
                  ·{' '}
                </>
              )}
              <Link to="/credit-fund#welfare">{text('调配低保池', 'Manage welfare pool')}</Link>
            </p>
          </div>
        </div>
        <div className="activity-setting">
          <Toggle
            label={t('admin.activities.config.thursdayEnabled')}
            checked={config.thursday.enabled}
            disabled={disabled}
            onChange={(enabled) => onChange({ ...config, thursday: { enabled } })}
          />
          <div>
            <p className="nb-small nb-muted">
              {text(
                '只控制新投入。排期、参与金额和费用分配单独保存。',
                'Controls new entries. Save the schedule, entry amount and fee split separately.',
              )}{' '}
              <a href="#thursday">{text('查看排期', 'View schedule')}</a>
              {' · '}
              <Link to="/credit-fund#thursday">{text('调配周四池', 'Manage Thursday pool')}</Link>
            </p>
            {needsPeriod && <Note tone="warn">{t('admin.activities.config.periodRequired')}</Note>}
          </div>
        </div>
        <div className="activity-setting">
          <Toggle
            label={text('启用借款', 'Enable loans')}
            disabled={disabled}
            checked={config.loan_enabled}
            onChange={(loan_enabled) => onChange({ ...config, loan_enabled })}
          />
          <div>
            <Fold
              plain
              title={text('赛博网贷 · 额度与比例', 'Cyber loan amounts and ratios')}
              summary={text(
                '确认借款时，平台付出游戏积分，同时收到借款人的通用积分。平台游戏积分和借款人的通用积分都可以为负。',
                'The platform pays game credits and collects general credits at confirmation. The platform’s game balance and the borrower’s general balance may go below zero.',
              )}
              meta={
                needsReview
                  ? text(
                      '按最新设置核对后重新试算',
                      'Review the latest settings to update the estimates',
                    )
                  : validLoan
                    ? text('到账 × ', 'Receive × ') +
                      normalized.loan_a +
                      text(' · 还款 × ', ' · Repay × ') +
                      normalized.loan_b
                    : text('请检查额度与比例', 'Check amounts and ratios')
              }
            >
              <fieldset className="nb-fieldset" disabled={disabled}>
                <Fields columns={2}>
                  <Field
                    size="short"
                    label={text('到账比例', 'Disbursement ratio')}
                    error={issues.disbursement ? receiveHint : undefined}
                    help={issues.disbursement ? undefined : receiveHint}
                  >
                    {(props) => (
                      <Affix
                        {...props}
                        unit={text('× 额度', '× amount')}
                        inputMode="decimal"
                        value={config.loan_a}
                        onChange={(event) => onChange({ ...config, loan_a: event.target.value })}
                      />
                    )}
                  </Field>
                  <Field
                    size="short"
                    label={text('还款比例', 'Repayment ratio')}
                    error={
                      issues.repayment === 'limit'
                        ? text(
                            '按这个比例，连 1、2、3 三档也会超出还款上限。请调低比例。',
                            'Even tiers of 1, 2 and 3 would exceed the repayment limit. Lower the ratio.',
                          )
                        : issues.repayment
                          ? repayHint
                          : undefined
                    }
                    help={issues.repayment ? undefined : repayHint}
                  >
                    {(props) => (
                      <Affix
                        {...props}
                        unit={text('× 额度', '× amount')}
                        inputMode="decimal"
                        value={config.loan_b}
                        onChange={(event) => onChange({ ...config, loan_b: event.target.value })}
                      />
                    )}
                  </Field>
                </Fields>
                <Fields
                  legend={text('借款额度与试算', 'Loan amounts and examples')}
                  className="activity-tiers"
                >
                  {config.loan_tiers.map((value, index) => (
                    <Field
                      size="short"
                      key={index}
                      error={tierError(index)}
                      help={
                        validLoan && !needsReview ? (
                          <>
                            {text('到账', 'Receive')}{' '}
                            <Amount
                              value={BigInt(value) * loanMilli(normalized.loan_a)}
                              wrapThousands
                              unit={gameCredits}
                            />
                            <br />
                            {text('扣除', 'Deduct')}{' '}
                            <Amount
                              value={BigInt(value) * loanMilli(normalized.loan_b)}
                              wrapThousands
                              unit={text('通用积分', 'general credits')}
                            />
                          </>
                        ) : undefined
                      }
                      label={t('common.operations.management.loanTier', { tier: index + 1 })}
                    >
                      {(props) => (
                        <NumberEntry
                          {...props}
                          unit={t('admin.activities.units.credits')}
                          inputMode="numeric"
                          value={value}
                          onChange={(event) => {
                            const loan_tiers: [string, string, string] = [...config.loan_tiers];
                            loan_tiers[index] = event.target.value;
                            onChange({ ...config, loan_tiers });
                          }}
                        />
                      )}
                    </Field>
                  ))}
                </Fields>
              </fieldset>
            </Fold>
          </div>
        </div>
      </PanelBody>
    </Panel>
  );
}
