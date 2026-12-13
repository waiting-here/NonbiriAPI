import { useState } from 'react';
import { Sheet } from '@shared/components/ui/Sheet';
import { Button, Field, Note, Segmented } from '@shared/components/ui';
import { formatAmount } from '@shared/components/Amount';
import { decimalAmount } from '@shared/inactivity/amounts';
import { isApiError } from '@shared/query/http';
import { ErrorState } from '@shared/components/States';
import { useEconomyText, assetLabel } from '../economyaudit/copy';
import type { Change, Status, Currency } from './api';
import {
  actionNames,
  poolRoute,
  samePool,
  draftFor,
  rateText,
  review,
  type Action,
  type Draft,
  type BalanceRow,
} from './plan';

export function Balance({ value }: { value: bigint }) {
  const t = useEconomyText();
  return (
    <span className={'fund-balance' + (value < 0n ? ' is-negative' : '')}>
      {formatAmount(value)}
      {value < 0n && <small>{t('赤字', 'Deficit')}</small>}
    </span>
  );
}

function Changes({ rows }: { rows: BalanceRow[] }) {
  const t = useEconomyText();
  const names = {
    general: t('平台通用积分', 'General credits'),
    game: t('平台游戏积分', 'Game credits'),
    welfare: t('低保池', 'Welfare pool'),
    thursday: t('周四池', 'Thursday pool'),
    fund: t('专款余额', 'Award funds'),
    cap: t('专款上限', 'Fund limit'),
    rate: t('留存比例', 'Retention'),
  };
  return (
    <div className="fund-preview" aria-live="polite">
      {rows.map((row) => (
        <div key={row.key}>
          <strong>{names[row.key]}</strong>
          <div className="fund-before-after">
            <div>
              <small>{t('操作前', 'Before')}</small>
              {row.key === 'rate' ? rateText(Number(row.before)) : <Balance value={row.before} />}
            </div>
            <span aria-hidden="true">→</span>
            <div>
              <small>{t('操作后', 'After')}</small>
              {row.key === 'rate' ? rateText(Number(row.after)) : <Balance value={row.after} />}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

type Props = {
  unavailable: boolean;
  refreshing: boolean;
  refresh: () => void;
  sessionIssue: unknown;
  retrySession: () => void;
  open: boolean;
  action: Action;
  initial: Status;
  status: Status;
  busy: boolean;
  error: unknown;
  uncertain?: Change;
  onClose: () => void;
  onSave: (input: Change) => void;
  onEdit: () => void;
};

export function ActionSheet({
  unavailable,
  refreshing,
  refresh,
  sessionIssue,
  retrySession,
  open,
  action,
  initial,
  status: s,
  busy,
  error,
  uncertain,
  onClose,
  onEdit,
  onSave,
}: Props) {
  const t = useEconomyText();
  // Untouched settings follow the server. Once edited, keep the values and
  // the revision the operator saw, including across window focus refreshes.
  const [edited, set] = useState<{ draft: Draft; revision: number }>();
  const draft = edited?.draft ?? draftFor(action, s);
  const changed = !!edited && !busy && !uncertain && edited.revision !== s.revision;
  const change = (patch: Partial<Draft>) => {
    onEdit();
    const next = { ...draft, ...patch };
    const untouched =
      (action === 'rate' || action === 'cap') && next.quantity === draftFor(action, s).quantity;
    set(untouched ? undefined : { draft: next, revision: edited?.revision ?? s.revision });
  };
  const route = poolRoute(action);
  const target = route && s[route.pool];
  const original = route && initial[route.pool];
  const switched = !!target && !samePool(original, target);
  const blocked = !!route && !(route.into ? target?.canIn : target?.canOut);
  const { invalid, reasonError, change: input, rows } = review(switched ? initial : s, draft, t);
  const names = actionNames(t);
  const deficit = rows.find((row) => row.after < 0n && row.after < row.before);
  const holding = action === 'issue' || action === 'exchange' || action === 'retire';
  const setting = action === 'rate' || action === 'cap';
  const max =
    action === 'deposit'
      ? s.cap - s.fund
      : action === 'return'
        ? s.available
        : route && !route.into && !switched && target?.canOut
          ? target.balance
          : null;
  const intoPool = t(
    '从平台划出通用积分，奖池收到等额积分。',
    'Transfer general credits from the platform to this pool.',
  );
  const fromPool = t(
    '把奖池里的通用积分转回平台，最多转出当前余额。',
    'Return up to the current balance in general credits to the platform.',
  );
  const period = original?.periodDate
    ? ' · ' + original.periodDate
    : ' · ' + t('待排期', 'Unscheduled');
  const description = {
    toWelfare: intoPool,
    fromWelfare: fromPool,
    toThursday: intoPool + period,
    fromThursday: fromPool + period,
    rate: t(
      '只留存实收的正常调用费。其余部分和实收的处罚加收全部销毁。',
      'The platform keeps this share of collected API fees. The rest and all collected penalties are retired.',
    ),
    cap: t(
      '已预留和可用的专款都占上限。提高上限不会自动拨款。',
      'Reserved and available funds both count. Raising the limit does not transfer credits.',
    ),
    deposit: t(
      '把平台持有的通用积分转入专款池，供站内派发和限量兑换码使用。',
      'Move general credits to the fund for deliveries and limited redemption codes.',
    ),
    return: t(
      '把未预留的通用积分转回平台，已承诺的奖励不受影响。',
      'Return unused general credits. Existing reservations stay in place.',
    ),
    issue: t(
      '增加平台的持有量。用户余额不变。',
      'Issue credits to the platform. User balances stay the same.',
    ),
    retire: t(
      '减少平台持有量和总发行量。用户余额不变。',
      'Reduce platform holdings and supply. User balances stay the same.',
    ),
    exchange: t(
      '按 1∶1 转换。扣减转出的积分，增加等量的另一种积分。',
      'Convert 1:1. The same amount leaves one currency and enters the other.',
    ),
  }[action];
  const conflict = isApiError(error) && error.code === 'refresh_required';
  const insufficient = isApiError(error) && error.code === 'insufficient_credits';
  const locked = busy || !!uncertain || switched;
  const save = uncertain ?? input;
  const isRate = action === 'rate';
  const canSubmit =
    !!save &&
    !changed &&
    !busy &&
    !sessionIssue &&
    (!!uncertain || (!unavailable && !refreshing && !switched && !blocked));
  return (
    <Sheet
      open={open}
      title={names[action]}
      description={description}
      onClose={onClose}
      busy={busy}
      closeLabel={t('关闭', 'Close')}
      footer={
        <>
          <Button disabled={busy} onClick={onClose}>
            {uncertain ? t('稍后核实', 'Check later') : t('取消', 'Cancel')}
          </Button>
          <Button
            variant={action === 'retire' ? 'danger' : 'primary'}
            disabled={!canSubmit}
            onClick={() => {
              if (canSubmit && save) onSave(save);
            }}
          >
            {busy
              ? t('正在提交…', 'Submitting…')
              : uncertain
                ? t('核实这笔操作', 'Check original action')
                : t(
                    '确认' + names[action],
                    setting ? 'Save changes' : 'Confirm ' + names[action].toLowerCase(),
                  )}
          </Button>
        </>
      }
    >
      <div className="fund-editor">
        {holding && (
          <div className="fund-asset-picker">
            <span>
              {action === 'exchange' ? t('转出', 'Convert from') : t('积分种类', 'Currency')}
            </span>
            <Segmented
              label={action === 'exchange' ? t('转出', 'Convert from') : t('积分种类', 'Currency')}
              disabled={locked}
              value={draft.asset}
              onChange={(asset: Currency) => change({ asset })}
              options={(['general', 'game'] as const).map((asset) => ({
                value: asset,
                label: assetLabel(asset, t),
              }))}
            />
          </div>
        )}
        <Field
          label={
            isRate
              ? t('公益留存比例（%）', 'Keep on platform (%)')
              : action === 'cap'
                ? t('上限（通用积分）', 'Limit in general credits')
                : t('积分数量', 'Amount in credits')
          }
          error={blocked || switched ? undefined : invalid}
          help={
            max !== null ? (
              <div className="fund-fill">
                {action === 'return' || route
                  ? t('可转回 ', 'Available to return ')
                  : t('可拨入 ', 'Room for ')}
                {formatAmount(max)}
                <Button
                  size="sm"
                  variant="link"
                  disabled={locked || max === 0n}
                  onClick={() => change({ quantity: decimalAmount(String(max), 3) })}
                >
                  {route
                    ? t('填入当前余额', 'Use current balance')
                    : action === 'return'
                      ? t('全部退回', 'Return all')
                      : t('填满余量', 'Use remaining capacity')}
                </Button>
              </div>
            ) : isRate ? (
              t('0 至 100，可填两位小数。', '0–100, up to two decimal places.')
            ) : (
              t('最多三位小数。', 'Up to three decimal places.')
            )
          }
        >
          {(p) => (
            <input
              {...p}
              required
              disabled={locked}
              inputMode="decimal"
              value={draft.quantity}
              onChange={(e) => change({ quantity: e.target.value })}
            />
          )}
        </Field>
        {!setting && (
          <Field
            label={t('操作原因', 'Reason')}
            error={reasonError}
            help={t(
              '会记入积分审计。最多 256 个字。',
              'Shown in the audit log. Up to 256 characters.',
            )}
          >
            {(p) => (
              <textarea
                {...p}
                rows={2}
                required
                disabled={locked}
                value={draft.reason}
                onChange={(e) => change({ reason: e.target.value })}
              />
            )}
          </Field>
        )}
        {s.pendingCount > 0 && (
          <p className="nb-muted nb-small">
            {t(
              '提交时先按原比例处理本批公益收入，预计销毁 ',
              'This batch settles at the current rate first. Estimated retirement: ',
            )}
            {formatAmount(s.nextRetirement)}
            {t(
              ' 通用积分。下方从处理后的余额算起。',
              ' general credits. Balances below include that settlement.',
            )}
          </p>
        )}
        {rows.length > 0 && <Changes rows={rows} />}
        {route && !switched && !blocked && (
          <p className="nb-muted nb-small">
            {t(
              '领取和游戏分成会改变余额，确认时只划转填写的数额。',
              'Claims and game proceeds can change balances. Only the amount you enter will move.',
            )}
          </p>
        )}
        {deficit && (
          <Note tone="warn">
            {deficit.before < 0n
              ? t('操作后平台赤字将增加 ', 'The platform deficit will increase by ')
              : t('操作后平台将出现赤字，差额为 ', 'This creates a platform deficit of ')}
            {formatAmount(deficit.before < 0n ? deficit.before - deficit.after : -deficit.after)}{' '}
            {assetLabel(deficit.key === 'game' ? 'game' : 'general', t)}
            {t('。用户余额不变。', '. User balances stay the same.')}
          </Note>
        )}
        {sessionIssue != null ? (
          <ErrorState error={sessionIssue} onRetry={retrySession} />
        ) : uncertain ? (
          <Note tone="warn" role="alert">
            {t(
              '还没收到结果。点「核实这笔操作」会用原单号核对，不会重复记账。',
              'Result unknown. Check the original action with the same reference to avoid a duplicate entry.',
            )}
          </Note>
        ) : unavailable ? (
          <Note
            role="alert"
            tone="warn"
            action={
              <Button onClick={refresh} disabled={refreshing}>
                {t('刷新余额', 'Refresh balances')}
              </Button>
            }
          >
            {t(
              '没能确认最新余额。输入已保留，刷新后可以继续。',
              'Could not verify the latest balances. Refresh to continue with your draft.',
            )}
          </Note>
        ) : refreshing && !busy ? (
          <p role="status">{t('正在核对余额…', 'Checking balances…')}</p>
        ) : switched ? (
          <Note tone="warn" role="alert">
            {t(
              '奖池或活动日期已变。这笔单子不会转到新一期，请关闭后重新选择。',
              'The pool or date changed. Close this form and select the new period to start a transfer.',
            )}
          </Note>
        ) : blocked ? (
          <Note
            tone="warn"
            role="alert"
            action={
              <Button onClick={refresh} disabled={refreshing}>
                {t('刷新余额', 'Refresh balances')}
              </Button>
            }
          >
            {target && route?.pool === 'thursday' && !route.into
              ? t(
                  '活动已开放，周四池现在只能转入。',
                  'The Thursday event has opened. Only deposits are allowed.',
                )
              : t(
                  '这个奖池暂不可用。请稍后刷新余额。',
                  'This pool is unavailable. Refresh the balances to try again.',
                )}
          </Note>
        ) : changed ? (
          <Note
            tone="warn"
            role="alert"
            action={
              <Button
                onClick={() => {
                  onEdit();
                  set({ draft, revision: s.revision });
                }}
              >
                {t('已核对，保留输入', 'Keep draft after review')}
              </Button>
            }
          >
            {t(
              '这笔操作还没提交。平台数据已在别处更新，请核对上面的最新数值。',
              'This change has not been applied. Review the latest figures above before keeping your draft.',
            )}
          </Note>
        ) : conflict ? (
          <Note tone="warn" role="alert">
            {t(
              '平台数据已更新。请核对最新余额和变动，再确认一次。',
              'Platform data changed. Review the latest balances before confirming again.',
            )}
          </Note>
        ) : insufficient ? (
          <Note tone="warn" role="alert">
            {route
              ? t(
                  '奖池余额已变，请核对可转回的金额。',
                  'The pool balance changed. Check the amount available to return.',
                )
              : t(
                  '专款可用额或上限有变。请核对金额。',
                  'The available funds or limit changed. Check the amount.',
                )}
          </Note>
        ) : error ? (
          <ErrorState error={error} />
        ) : null}
      </div>
    </Sheet>
  );
}
