import { useId, useLayoutEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { DraftLeaveGuard } from '@shared/components/charity/DraftLeaveScope';
import { ErrorState } from '@shared/components/States';
import {
  Affix,
  Button,
  Field,
  FormActions,
  Note,
  Panel,
  PanelBody,
  PanelHead,
  Toggle,
} from '@shared/components/ui';
import { formatCount } from '@shared/utils/formatNumber';
import { U128_MAX } from '@shared/operations/wire';
import { usePictureBookText } from '@shared/picturebook/copy';
import { useRetainedOperation } from '@shared/operations/useRetainedOperation';
import { responseOutcomeUnknown } from '@shared/operations/api';
import { useActivityText } from '@shared/limitedactivities/copy';
import type { DirectoryActivity } from '@shared/limitedactivities/api';
import { TimeInput } from '@shared/components/TimeInput';
import { TimeContextNotice } from '@shared/components/TimeContext';
import { createTimeDraft, timeDraftValue } from '@shared/time';
import {
  availabilityKey,
  brushCapacity,
  price,
  updateAvailability,
  type AvailabilityChange,
} from './availability';
import { AvailabilityBadges, ActivitySchedule } from './ActivitySchedule';
import '@shared/limitedactivities/limited.css';
import './availability.css';

function supply(detail: DirectoryActivity) {
  return detail.key === 'picture-book' ? detail.module_config : undefined;
}

export function AvailabilityPanel({
  detail,
  account,
  onPending,
}: {
  detail: DirectoryActivity;
  account: string;
  onPending?: (state: 'dirty' | 'locked' | undefined) => void;
}) {
  const copy = usePictureBookText(),
    text = useActivityText(),
    client = useQueryClient();
  const { t } = useTranslation();
  const configKey = availabilityKey(detail.key, account);
  const [base, setBase] = useState(detail);
  const original = supply(base),
    current = supply(detail);
  const [visible, setVisible] = useState(detail.visible),
    [paused, setPaused] = useState(detail.paused),
    [start, setStart] = useState(() => createTimeDraft(detail.starts_at, 'second')),
    [end, setEnd] = useState(() => createTimeDraft(detail.ends_at, 'second'));
  const [paper, setPaper] = useState(original?.paper_price ?? ''),
    [brush, setBrush] = useState(original?.brush_price ?? ''),
    [cap, setCap] = useState(original?.brush_cap ?? '');
  const [saved, setSaved] = useState(false),
    [review, setReview] = useState(false);
  const save = useRetainedOperation(
    updateAvailability,
    (_, error) => {
      if (error && !responseOutcomeUnknown(error))
        return client.invalidateQueries({ queryKey: configKey }, { throwOnError: true });
    },
    configKey,
  );
  const uncertain = save.outcome === 'unknown',
    locked = save.isPending || uncertain;
  const starts_at = timeDraftValue(start),
    ends_at = timeDraftValue(end);
  const timesValid =
    starts_at !== undefined &&
    ends_at !== undefined &&
    ((starts_at === null && ends_at === null) ||
      (starts_at !== null && ends_at !== null && starts_at >= 0 && ends_at > starts_at));
  const remaining = current ? brushCapacity(cap, current.brush_exchanged) : null;
  const timeError = useId();
  const priceError = copy(
    '请填 0.001 到 9 万亿之间的积分，最多三位小数。',
    'Use 0.001 to 9 trillion credits, with up to three decimal places.',
  );
  const valid =
    timesValid &&
    (!current || (remaining !== null && price(paper) !== null && price(brush) !== null));
  const dirty =
    visible !== base.visible ||
    paused !== base.paused ||
    starts_at !== base.starts_at ||
    ends_at !== base.ends_at ||
    (original !== undefined &&
      (paper !== original.paper_price ||
        brush !== original.brush_price ||
        cap !== original.brush_cap));
  useLayoutEffect(() => {
    if (!onPending) return;
    onPending(locked ? 'locked' : dirty ? 'dirty' : undefined);
    return () => onPending(undefined);
  }, [dirty, locked, onPending]);
  const stale = BigInt(detail.revision) > BigInt(base.revision);
  function load(next: DirectoryActivity, keep = false) {
    setBase(next);
    if (!keep || visible === base.visible) setVisible(next.visible);
    if (!keep || paused === base.paused) setPaused(next.paused);
    if (!keep || starts_at === base.starts_at) setStart(createTimeDraft(next.starts_at, 'second'));
    if (!keep || ends_at === base.ends_at) setEnd(createTimeDraft(next.ends_at, 'second'));
    const module = supply(next);
    if (module) {
      if (!keep || paper === original?.paper_price) setPaper(module.paper_price);
      if (!keep || brush === original?.brush_price) setBrush(module.brush_price);
      if (!keep || cap === original?.brush_cap) setCap(module.brush_cap);
    }
    setSaved(false);
    setReview(keep);
  }
  if (!dirty && stale && !locked) load(detail);
  function submit() {
    if (save.isPending || (stale && !uncertain)) return;
    let request: AvailabilityChange;
    if (uncertain && save.variables) request = save.variables;
    else {
      if (!valid || starts_at === undefined || ends_at === undefined) return;
      const input = { expected_revision: base.revision, visible, paused, starts_at, ends_at };
      request =
        detail.key === 'picture-book'
          ? {
              activity: detail.key,
              input: {
                ...input,
                module_config: { paper_price: paper, brush_price: brush, brush_cap: cap },
              },
            }
          : { activity: detail.key, input };
    }
    setSaved(false);
    save.mutate(request, {
      onSuccess: (result) => {
        load(result);
        client.setQueryData<DirectoryActivity>(configKey, (old) =>
          old && BigInt(old.revision) > BigInt(result.revision) ? old : result,
        );
        setSaved(true);
      },
    });
  }
  function changed() {
    setSaved(false);
    if (save.error && !locked && !stale) save.reset();
  }
  return (
    <Panel>
      {!onPending && <DraftLeaveGuard dirty={dirty || locked} />}
      <PanelHead
        title={
          current
            ? text('common.availabilityAndExchangeSettings')
            : copy('全站开放时间', 'Activity availability')
        }
        actions={
          <div className="nb-actions">
            {dirty && (
              <span className="nb-small nb-muted">{copy('当前生效', 'Current settings')}</span>
            )}
            <AvailabilityBadges detail={detail} />
          </div>
        }
      />
      <PanelBody>
        <form
          className="limited-form availability-editor"
          onChange={changed}
          onSubmit={(e) => {
            e.preventDefault();
            if (!valid && !uncertain) {
              const problem = e.currentTarget.querySelector<HTMLInputElement>(
                'input[aria-invalid="true"]:enabled',
              );
              problem?.focus({ preventScroll: true });
              problem?.scrollIntoView?.({ block: 'center' });
              return;
            }
            submit();
          }}
        >
          <fieldset disabled={locked}>
            <div className="nb-grid nb-grid--2">
              <Toggle
                label={text('common.showInActivityDirectory')}
                checked={visible}
                disabled={locked}
                onChange={(v) => {
                  changed();
                  setVisible(v);
                }}
              />
              <Toggle
                label={text('common.pauseActivity')}
                checked={paused}
                disabled={locked}
                onChange={(v) => {
                  changed();
                  setPaused(v);
                }}
              />
            </div>
            <p className="nb-small nb-muted">
              {copy(
                '隐藏只会移除活动目录里的入口，知道链接的用户仍能访问。',
                'Unlisting only removes the directory entry. Direct links still work.',
              )}
            </p>
            {paused && !base.paused && (
              <Note tone="warn">
                {current
                  ? copy(
                      '暂停后不再接受兑换和新任务，排队中的绘图任务会被取消。',
                      'Pausing stops exchanges and new requests and cancels queued images.',
                    )
                  : copy(
                      '暂停后，所有期次都无法开启新挑战，已准备但未开始的挑战会失效。',
                      'Pausing blocks new challenges across all periods and expires prepared challenges that have not started.',
                    )}
              </Note>
            )}
            <div className="availability-heading">
              <h3>{copy('开放时间', 'Schedule')}</h3>
              {(starts_at !== null || ends_at !== null) && (
                <Button
                  type="button"
                  variant="link"
                  size="sm"
                  onClick={() => {
                    changed();
                    setStart(createTimeDraft(null, 'second'));
                    setEnd(createTimeDraft(null, 'second'));
                  }}
                >
                  {copy('清空起止时间', 'Clear both dates')}
                </Button>
              )}
            </div>
            <TimeContextNotice station="admin" />
            <div className="nb-grid nb-grid--2">
              <TimeInput
                label={text('common.openingTime')}
                station="admin"
                draft={start}
                aria-invalid={(!timesValid && (starts_at == null || starts_at < 0)) || undefined}
                aria-describedby={!timesValid ? timeError : undefined}
                showZoneHint={false}
                onChange={setStart}
              />
              <TimeInput
                label={text('common.closingTimeExclusive')}
                station="admin"
                draft={end}
                aria-invalid={
                  (!timesValid &&
                    (ends_at == null || (starts_at != null && ends_at <= starts_at))) ||
                  undefined
                }
                aria-describedby={!timesValid ? timeError : undefined}
                showZoneHint={false}
                onChange={setEnd}
              />
            </div>
            {!timesValid ? (
              <Note tone="warn">
                <span id={timeError}>{t('admin.audit.invalidActivityTimes')}</span>
              </Note>
            ) : (
              <p className="nb-small nb-muted">
                {current
                  ? text('common.leaveBothTimesEmptyToKeepThe')
                  : copy(
                      '留空时所有期次都无法开局。安排好这里的总时段后，还要在「期次与节点」发布期次，两个时段重合时才可游玩。',
                      'Leave both blank to keep challenges closed. Publish a period under Periods and nodes. Play is available only when the two schedules overlap.',
                    )}
              </p>
            )}
            {current && (
              <>
                <h3>{copy('通用积分兑换', 'Credit exchange')}</h3>
                <div className="nb-grid nb-grid--3">
                  <Field
                    label={text('common.generalCreditsPerSheet')}
                    error={price(paper) === null ? priceError : undefined}
                  >
                    {(props) => (
                      <Affix
                        {...props}
                        unit={copy('积分', 'credits')}
                        inputMode="decimal"
                        value={paper}
                        onChange={(event) => setPaper(event.target.value)}
                        required
                      />
                    )}
                  </Field>
                  <Field
                    label={text('common.generalCreditsPerBrush')}
                    error={price(brush) === null ? priceError : undefined}
                  >
                    {(props) => (
                      <Affix
                        {...props}
                        unit={copy('积分', 'credits')}
                        inputMode="decimal"
                        value={brush}
                        onChange={(event) => setBrush(event.target.value)}
                        required
                      />
                    )}
                  </Field>
                  <Field
                    label={text('common.totalCumulativeBrushExchangeCap')}
                    error={
                      remaining === null
                        ? /^(0|[1-9][0-9]*)$/.test(cap)
                          ? copy(
                              `最多可填 ${formatCount(U128_MAX).display} 支。`,
                              `Use at most ${formatCount(U128_MAX).display} brushes.`,
                            )
                          : copy(
                              '请填 0 或正整数，开头不加零。',
                              'Enter 0 or a positive whole number without leading zeros.',
                            )
                        : undefined
                    }
                  >
                    {(props) => (
                      <Affix
                        {...props}
                        unit={copy('支', 'brushes')}
                        inputMode="numeric"
                        value={cap}
                        onChange={(event) => setCap(event.target.value)}
                        required
                      />
                    )}
                  </Field>
                </div>
                <p className="availability-stock">
                  {text('common.brushesAlreadyExchanged')}{' '}
                  <strong>{formatCount(current.brush_exchanged).display}</strong> ·{' '}
                  {cap !== current.brush_cap
                    ? copy('按新上限还可兑', 'Remaining at this cap')
                    : text('common.remaining')}{' '}
                  <strong>{remaining === null ? '—' : formatCount(remaining).display}</strong>
                </p>
                <p className="nb-small nb-muted">
                  {copy(
                    '上限为 0 或不高于累计兑换量时，只停止新兑换画笔。已有画笔保留，任务退款也不增加可兑量。',
                    'A cap of 0 or no more than the amount already exchanged stops new brush exchanges only. Existing brushes stay with their owners. Refunds do not restore supply.',
                  )}
                </p>
              </>
            )}
          </fieldset>
          {uncertain ? (
            <Note tone="warn">{text('common.theSaveResultIsUnconfirmedRetryThe')}</Note>
          ) : stale || review ? (
            <Note tone="warn">
              <strong>
                {stale
                  ? t('admin.games.validation.changedElsewhere')
                  : copy(
                      '已保留你的修改，其他字段已更新。请核对后再保存。',
                      'Your edits are preserved. Review the updated fields before saving.',
                    )}
              </strong>
              <div className="nb-actions">
                {copy('线上配置', 'Saved settings')} <AvailabilityBadges detail={detail} />
                <ActivitySchedule detail={detail} />
              </div>
              {current && (
                <p>
                  {copy('纸 / 笔单价', 'Paper / brush price')} {current.paper_price} /{' '}
                  {current.brush_price} · {copy('上限', 'Cap')}{' '}
                  {formatCount(current.brush_cap).display}
                </p>
              )}
              {stale && (
                <div className="nb-actions">
                  <Button
                    disabled={locked}
                    onClick={() => {
                      save.reset();
                      load(detail, true);
                    }}
                  >
                    {copy('保留修改并核对', 'Keep my edits and review')}
                  </Button>
                  <Button
                    disabled={locked}
                    variant="ghost"
                    onClick={() => {
                      save.reset();
                      load(detail);
                    }}
                  >
                    {copy('放弃修改并读入最新配置', 'Discard my edits and reload')}
                  </Button>
                </div>
              )}
            </Note>
          ) : save.error ? (
            <ErrorState error={save.error} />
          ) : null}
          {!!save.refreshError && (
            <ErrorState error={save.refreshError} onRetry={() => void save.check()} />
          )}
          {saved && !dirty ? <Note tone="ok">{text('common.settingsSaved')}</Note> : null}
          <FormActions>
            {dirty && !locked && !stale && (
              <Button
                variant="ghost"
                onClick={() => {
                  save.reset();
                  load(detail);
                }}
              >
                {copy('撤销修改', 'Undo edits')}
              </Button>
            )}
            <Button
              variant="primary"
              type="submit"
              disabled={save.isPending || (stale && !uncertain)}
            >
              {uncertain ? text('common.retrySave') : text('common.saveSettings')}
            </Button>
          </FormActions>
        </form>
      </PanelBody>
    </Panel>
  );
}
