import { DateTimeControl } from '@shared/components/ui/DateTimeControl';
import { DraftLeaveGuard } from '@shared/components/charity/DraftLeaveScope';
import { clearStationSession } from '@shared/charityManagement';
import { ConfirmDialog } from '@shared/components/ConfirmDialog';
import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import { Trans, useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { EmptyState, ErrorState, LoadingState, SectionHead } from '@shared/components/States';
import { isForbidden, isUnauthorized } from '@shared/query/http';
import {
  Button,
  ChoiceRow,
  DataTable,
  Field,
  Fields,
  Fold,
  FormActions,
  Note,
  OutcomeNote,
  Panel,
  PanelBody,
  PanelHead,
  Segmented,
  Sheet,
  StatusBadge,
  Toggle,
  type DataColumn,
} from '@shared/components/ui';
import { ButtonLink } from '../operations/ButtonLink';
import { PagePagination } from '@shared/operations/PagePagination';
import { useRetainedOperation } from '@shared/operations/useRetainedOperation';
import { assetName } from '@shared/rewards/copy';
import { ExactCredits } from '../../../user/features/core/components';
import { RewardEditor } from '@shared/rewards/RewardEditor';
import { useRewardRowFocus } from '@shared/rewards/useRewardRowFocus';
import { RewardSummary } from '@shared/rewards/RewardSummary';
import { getAssets, rewardKeys, type Asset } from '@shared/rewards/api';
import { MarkdownText } from '@shared/components/MarkdownText';
import { formatOffset } from '@shared/time';
import { formatCount } from '@shared/utils/formatNumber';
import {
  attendanceKeys,
  attendanceMetadata,
  saveAttendance,
  type AttendanceInput,
  type AttendancePeriod,
} from '@shared/attendance/api';
import { useAttendancePage } from '@shared/attendance/queries';
import { CampaignCover } from '@shared/attendance/CampaignCover';
import { MilestoneHeading } from '@shared/attendance/MilestoneHeading';
import { AttendanceCoverEditor } from './AttendanceCoverEditor';
import '@shared/rewards/rewards.css';
import './attendance-management.css';

function addDays(date: string, days: number): string {
  const instant = new Date(date + 'T00:00:00Z');
  instant.setUTCDate(instant.getUTCDate() + days);
  return instant.toISOString().slice(0, 10);
}
function initialDraft(siteDate: string, period?: AttendancePeriod): AttendanceInput {
  return period
    ? {
        title: period.title,
        description: period.description,
        start_date: period.start_date,
        end_date: period.end_date,
        mode: period.mode,
        published: period.published,
        cover: period.cover,
        tiers: period.tiers.map(({ days, rewards, featured }) => ({ days, rewards, featured })),
      }
    : {
        title: '',
        description: '',
        start_date: addDays(siteDate, 1),
        end_date: addDays(siteDate, 7),
        mode: 'cumulative',
        published: true,
        tiers: [{ days: 7, rewards: [{ asset: 'general', quantity: '100' }] }],
      };
}

function keepStartedRules(saved: AttendanceInput, pending: AttendanceInput): AttendanceInput {
  const featured = new Map(pending.tiers.map((tier) => [tier.days, tier.featured]));
  return {
    ...saved,
    title: pending.title,
    description: pending.description,
    cover: pending.cover,
    tiers: saved.tiers.map((tier) => ({
      ...tier,
      featured: featured.get(tier.days) ?? tier.featured,
    })),
  };
}

function SiteDate({ date, offsetMinutes }: { date: string; offsetMinutes: number }) {
  return (
    <Trans
      i18nKey="admin.attendance.siteDate"
      values={{ date, zone: formatOffset(offsetMinutes * 60) }}
      components={{
        day: <time className="attendance-date" dateTime={date} />,
        offset: <span className="attendance-zone" />,
      }}
    />
  );
}

function AttendanceEditor({
  period,
  copy,
  close,
  open,
  siteDate,
  account,
  assets,
  assetsReady,
  masterEnabled,
  zone,
  onSaved,
  reloadAssets,
  assetsFailed,
}: {
  period?: AttendancePeriod;
  copy?: AttendancePeriod;
  close: (retain?: boolean) => void;
  open: boolean;
  siteDate: string;
  account: string;
  assets: Asset[];
  assetsReady: boolean;
  masterEnabled?: boolean;
  zone: number;
  onSaved: (period: AttendancePeriod) => void;
  reloadAssets: () => void;
  assetsFailed: boolean;
}) {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const formId = useId();
  const endInput = useRef<HTMLInputElement>(null);
  const feedback = useRef<HTMLDivElement>(null);
  const [discard, setDiscard] = useState(false);
  const [base, setBase] = useState(period);
  const [override, setOverride] = useState<AttendanceInput | null>(null);
  const editable = !period || period.config_editable;
  const saved = initialDraft(siteDate, base);
  if (copy) {
    const origin = initialDraft(siteDate, copy);
    Object.assign(saved, origin, {
      published: false,
      start_date: saved.start_date,
      end_date: addDays(
        saved.start_date,
        Math.round((Date.parse(origin.end_date) - Date.parse(origin.start_date)) / 86400000),
      ),
    });
  }
  const stale = base?.revision !== period?.revision;
  if (stale && !override) setBase(period);
  const draft = override ? (editable ? override : keepStartedRules(saved, override)) : saved;
  const dirty = JSON.stringify(saved) !== JSON.stringify(draft);
  const { listRef, focusAdded, focusAfterRemoval } = useRewardRowFocus(draft.tiers.length);
  const duplicate = new Set(draft.tiers.map((tier) => tier.days)).size !== draft.tiers.length;
  const highest = Math.max(...draft.tiers.map((tier) => tier.days));
  const days = (Date.parse(draft.end_date) - Date.parse(draft.start_date)) / 86400000 + 1;
  const validDates = Number.isInteger(days) && days > 0;
  const dayCount = validDates
    ? days === 1
      ? t('admin.attendance.oneDay')
      : t('admin.attendance.daysCount', { days: formatCount(days).display })
    : null;
  const invalidDays =
    editable &&
    draft.tiers.some((tier) => !Number.isInteger(tier.days) || tier.days < 1 || tier.days > 3660);
  const minimumEnd =
    !invalidDays &&
    editable &&
    draft.start_date &&
    draft.start_date.length === 10 &&
    Number.isFinite(Date.parse(draft.start_date))
      ? addDays(draft.start_date, highest - 1)
      : '';
  const tooShort = !!minimumEnd && !!draft.end_date && draft.end_date < minimumEnd;
  const rangeError = tooShort
    ? t('admin.attendance.rangeShort', { days: formatCount(highest).display, end: minimumEnd })
    : editable && days > 3660
      ? t('admin.attendance.rangeLong')
      : undefined;
  const tierCount =
    draft.tiers.length === 1
      ? t('admin.attendance.oneTier')
      : t('admin.attendance.tally', { count: draft.tiers.length });
  const initialEnd = editable && draft.start_date ? draft.start_date : undefined;

  const root = attendanceKeys.root(true, account);
  const operation = useRetainedOperation(
    (
      input: { draft: AttendanceInput; period?: Pick<AttendancePeriod, 'id' | 'revision'> },
      key,
      context,
    ) => saveAttendance(input.draft, key, input.period, context.signal),
    async () => {
      await client.invalidateQueries({ queryKey: root });
    },
    root,
  );
  const unknown = operation.outcome === 'unknown';
  const busy = operation.isPending;
  useEffect(() => {
    if (operation.error && open && !busy) feedback.current?.focus();
  }, [operation.error, open, busy]);
  const change = (next: AttendanceInput) => {
    operation.reset();
    setOverride(next);
  };
  const save = () => {
    if (!unknown && (stale || duplicate || invalidDays || (editable && !assetsReady))) return;
    if (!unknown && rangeError) {
      endInput.current?.focus();
      return;
    }
    const cover = draft.cover;
    const input =
      cover?.kind === 'external'
        ? { ...draft, cover: { ...cover, value: cover.value.trim() } }
        : draft;
    operation.mutate(
      unknown && operation.variables
        ? operation.variables
        : {
            draft: input,
            period: period ? { id: period.id, revision: period.revision } : undefined,
          },
      {
        onSuccess: (value) => {
          onSaved(value);
          setOverride(null);
          close();
        },
      },
    );
  };
  return (
    <>
      <DraftLeaveGuard dirty={dirty || unknown || busy} />
      {discard && (
        <ConfirmDialog
          open
          danger
          title={t('admin.audit.discardEdits')}
          description={t('admin.audit.discardBody')}
          confirmLabel={t('admin.games.discardGameEdits', { game: '' })}
          onCancel={() => setDiscard(false)}
          onConfirm={() => close()}
        />
      )}
      <Sheet
        open={open}
        size="lg"
        title={t(period ? 'admin.attendance.edit' : 'admin.attendance.create')}
        closeLabel={t('common.close')}
        onClose={() => {
          if (unknown) close(true);
          else if (dirty) setDiscard(true);
          else close();
        }}
        busy={busy}
        description={<SiteDate date={siteDate} offsetMinutes={zone} />}
        footer={
          <div className="attendance-editor__save">
            <div>
              <strong>
                {t(draft.published ? 'admin.attendance.published' : 'admin.attendance.draft')}
              </strong>
              {dayCount && <span> · {dayCount}</span>}
              <span> · {tierCount}</span>
              {(duplicate || invalidDays || rangeError || (editable && !assetsReady)) &&
                !unknown && (
                  <p className="nb-small">
                    {duplicate
                      ? t('admin.audit.duplicateDays')
                      : invalidDays
                        ? t('admin.attendance.invalidDays')
                        : rangeError
                          ? t('admin.attendance.reviewDate')
                          : t(
                              assetsFailed
                                ? 'admin.attendance.checkAssets'
                                : 'admin.attendance.loadingAssets',
                            )}
                  </p>
                )}
            </div>
            <Button
              form={formId}
              type="submit"
              variant="primary"
              disabled={
                busy ||
                (!unknown && (stale || duplicate || invalidDays || (editable && !assetsReady)))
              }
            >
              {t(
                busy
                  ? 'admin.attendance.saving'
                  : unknown
                    ? 'common.retry'
                    : 'admin.attendance.save',
              )}
            </Button>
          </div>
        }
      >
        <form
          className="attendance-editor"
          id={formId}
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          {copy && <Note>{t('admin.attendance.showcopy')}</Note>}
          {stale && !unknown && (
            <Note tone="warn">
              {t('admin.games.validation.changedElsewhere')}{' '}
              <Button
                type="button"
                disabled={busy}
                onClick={() => {
                  operation.reset();
                  setBase(period);
                  setOverride(null);
                }}
              >
                {t('admin.games.restoreAuthorityValues')}
              </Button>
            </Note>
          )}
          {(operation.error || unknown) && (
            <div className="attendance-editor__feedback" tabIndex={-1} ref={feedback}>
              {unknown ? (
                <OutcomeNote outcome={{ kind: 'unknown' }} body={t('admin.attendance.retryHelp')} />
              ) : (
                <ErrorState error={operation.error} />
              )}
            </div>
          )}
          {assetsFailed && editable && (
            <Note tone="warn" action={<Button onClick={reloadAssets}>{t('common.retry')}</Button>}>
              {t('admin.attendance.checkAssets')}
            </Note>
          )}
          <Fields columns={1}>
            <Field label={t('admin.attendance.name')}>
              {(props) => (
                <input
                  {...props}
                  required
                  maxLength={80}
                  disabled={busy || unknown}
                  value={draft.title}
                  onChange={(event) => change({ ...draft, title: event.target.value })}
                />
              )}
            </Field>
            <Field label={t('admin.attendance.description')} help={t('admin.attendance.markdown')}>
              {(props) => (
                <textarea
                  {...props}
                  rows={4}
                  maxLength={2000}
                  disabled={busy || unknown}
                  value={draft.description}
                  onChange={(event) => change({ ...draft, description: event.target.value })}
                />
              )}
            </Field>
          </Fields>
          {!editable && <Note>{t('admin.attendance.locked')}</Note>}
          <fieldset className="attendance-editor__rules" disabled={busy || unknown || !editable}>
            <legend>{t('admin.attendance.schedule')}</legend>
            {editable && <p className="nb-small nb-muted">{t('admin.attendance.dateHelp')}</p>}
            <Fields columns={2}>
              <Field label={t('admin.attendance.start')}>
                {(props) => (
                  <DateTimeControl
                    {...props}
                    required
                    type="date"
                    min={editable ? addDays(siteDate, 1) : undefined}
                    value={draft.start_date}
                    onChange={(event) => change({ ...draft, start_date: event.target.value })}
                  />
                )}
              </Field>
              <Field label={t('admin.attendance.end')} error={rangeError}>
                {(props) => (
                  <DateTimeControl
                    {...props}
                    required
                    type="date"
                    ref={endInput}
                    min={initialEnd}
                    value={draft.end_date}
                    onChange={(event) => change({ ...draft, end_date: event.target.value })}
                  />
                )}
              </Field>
            </Fields>
            {tooShort && (
              <div className="nb-actions">
                <Button size="sm" onClick={() => change({ ...draft, end_date: minimumEnd })}>
                  {t('admin.attendance.extend', { end: minimumEnd })}
                </Button>
              </div>
            )}
            <div className="attendance-editor__mode">
              <Segmented
                label={t('admin.attendance.mode')}
                value={draft.mode}
                disabled={busy || unknown || !editable}
                options={[
                  { value: 'cumulative', label: t('admin.attendance.cumulative') },
                  { value: 'consecutive', label: t('admin.attendance.consecutive') },
                ]}
                onChange={(mode) => change({ ...draft, mode })}
              />
              <p className="nb-small nb-muted">
                {t(
                  draft.mode === 'consecutive'
                    ? 'admin.attendance.consecutiveHelp'
                    : 'admin.attendance.cumulativeHelp',
                )}
              </p>
            </div>
            <Toggle
              label={t('admin.attendance.published')}
              checked={draft.published}
              description={
                editable
                  ? t(
                      draft.published
                        ? 'admin.attendance.publication'
                        : 'admin.attendance.unpublished',
                    )
                  : undefined
              }
              disabled={busy || unknown || !editable}
              onChange={(published) => change({ ...draft, published })}
            />
            {masterEnabled === false && draft.published && (
              <Note tone="warn">{t('admin.attendance.closedMaster')}</Note>
            )}
          </fieldset>
          {editable && (
            <fieldset
              className="attendance-editor__rules"
              disabled={busy || unknown || !assetsReady}
            >
              <legend>{t('admin.attendance.rewards')}</legend>
              <p className="nb-small nb-muted">{t('admin.attendance.rewardHelp')}</p>
              {duplicate && <Note tone="bad">{t('admin.audit.duplicateDays')}</Note>}
              <div className="attendance-editor__tiers" ref={listRef}>
                {draft.tiers.map((tier, index) => (
                  <div className="attendance-editor__tier" key={index} tabIndex={-1}>
                    <div className="attendance-editor__tier-head">
                      <Field size="short" label={t('admin.attendance.days')}>
                        {(props) => (
                          <input
                            {...props}
                            required
                            type="number"
                            min={1}
                            max={3660}
                            step={1}
                            value={tier.days || ''}
                            onChange={(event) =>
                              change({
                                ...draft,
                                tiers: draft.tiers.map((entry, i) =>
                                  i === index
                                    ? { ...entry, days: Number(event.target.value) }
                                    : entry,
                                ),
                              })
                            }
                          />
                        )}
                      </Field>
                      <Button
                        type="button"
                        size="sm"
                        disabled={busy || unknown || !editable || draft.tiers.length === 1}
                        onClick={() => {
                          focusAfterRemoval(index);
                          change({ ...draft, tiers: draft.tiers.filter((_, i) => i !== index) });
                        }}
                      >
                        {t('admin.attendance.removeTier')}
                      </Button>
                    </div>
                    <RewardEditor
                      assets={assets}
                      value={tier.rewards}
                      disabled={busy || unknown || !assetsReady}
                      onChange={(rewards) =>
                        change({
                          ...draft,
                          tiers: draft.tiers.map((entry, i) =>
                            i === index ? { ...entry, rewards } : entry,
                          ),
                        })
                      }
                    />
                  </div>
                ))}
                <div>
                  <Button
                    type="button"
                    disabled={
                      busy || unknown || !editable || !assetsReady || draft.tiers.length >= 366
                    }
                    onClick={() => {
                      focusAdded();
                      change({
                        ...draft,
                        tiers: [
                          ...draft.tiers,
                          {
                            days: Math.min(3660, Math.max(0, highest) + 7),
                            rewards: [{ asset: 'general', quantity: '100' }],
                          },
                        ],
                      });
                    }}
                  >
                    {t('admin.attendance.addTier')}
                  </Button>
                </div>
              </div>
            </fieldset>
          )}
          <fieldset className="attendance-editor__rules" disabled={busy || unknown}>
            <legend>{t('admin.attendance.featuredRewards')}</legend>
            <p className="nb-small nb-muted">{t('admin.attendance.featuredHelp')}</p>
            <div className="attendance-editor__featured">
              {draft.tiers.map((tier, index) => (
                <ChoiceRow
                  key={index}
                  label={
                    tier.days > 0
                      ? t('admin.attendance.tierDays', { amount: formatCount(tier.days).display })
                      : t('admin.attendance.untimedMilestone', {
                          amount: formatCount(index + 1).display,
                        })
                  }
                  description={tier.rewards.map((reward, rewardIndex) => (
                    <span key={rewardIndex} className="attendance-editor__featured-item">
                      {assetName(assets, reward.asset, i18n.language.startsWith('en'))}
                      {reward.quantity && (
                        <>
                          {' '}
                          × <ExactCredits value={reward.quantity} />
                        </>
                      )}
                    </span>
                  ))}
                  checked={Boolean(tier.featured)}
                  disabled={busy || unknown}
                  onChange={(featured) =>
                    change({
                      ...draft,
                      tiers: draft.tiers.map((entry, i) =>
                        i === index ? { ...entry, featured } : entry,
                      ),
                    })
                  }
                />
              ))}
            </div>
          </fieldset>
          <AttendanceCoverEditor
            cover={draft.cover}
            savedCover={period?.cover}
            disabled={busy || unknown}
            onChange={(cover) => change({ ...draft, cover })}
          />
        </form>
      </Sheet>
    </>
  );
}

export function AttendanceManagement({
  account,
  enabled,
  mode = 'active',
  masterEnabled,
}: {
  account: string;
  enabled: boolean;
  mode?: 'active' | 'ended';
  masterEnabled?: boolean;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const isEnded = mode === 'ended';
  const [lastSaved, setLastSaved] = useState<string>();
  const [detailSnapshot, setDetailSnapshot] = useState<AttendancePeriod | null>(null);
  const [editor, setEditor] = useState<{
    mode: 'new' | 'copy' | 'edit';
    source?: AttendancePeriod;
  } | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const pendingEditor = editorOpen ? null : editor;
  const blockedEditor = (editorMode: NonNullable<typeof editor>['mode'], id?: string) =>
    Boolean(
      pendingEditor && (pendingEditor.mode !== editorMode || pendingEditor.source?.id !== id),
    );
  const openEditor = (next: NonNullable<typeof editor>) => {
    if (blockedEditor(next.mode, next.source?.id)) return;
    setLastSaved(undefined);
    setDetailSnapshot(null);
    if (!pendingEditor) setEditor(next);
    setEditorOpen(true);
  };
  const { query, pager } = useAttendancePage(true, account, enabled, mode);
  const assets = useQuery({
    queryKey: [...rewardKeys.admin, account, 'assets'],
    queryFn: ({ signal }) => getAssets('admin', signal),
    enabled,
  });
  useEffect(() => {
    if (isUnauthorized(query.error) || isUnauthorized(assets.error)) {
      clearStationSession(client, 'admin');
    }
  }, [assets.error, client, query.error]);

  const activeDetail = detailSnapshot
    ? (query.data?.items.find((item) => item.id === detailSnapshot.id) ?? detailSnapshot)
    : null;

  const historyColumns: DataColumn<AttendancePeriod>[] = [
    {
      key: 'name',
      header: t('admin.attendance.name'),
      cell: 'title',
      render: (period) => (
        <div className="nb-inline">
          <strong>{period.title}</strong>
          <StatusBadge tone={period.published ? 'ok' : 'neutral'}>
            {t(period.published ? 'admin.attendance.published' : 'admin.attendance.draft')}
          </StatusBadge>
        </div>
      ),
    },
    {
      key: 'schedule',
      header: t('admin.attendance.schedule'),
      cell: 'meta',
      render: (period) => (
        <span>
          <time className="attendance-date" dateTime={period.start_date}>
            {period.start_date}
          </time>{' '}
          —{' '}
          <time className="attendance-date" dateTime={period.end_date}>
            {period.end_date}
          </time>
        </span>
      ),
    },
    {
      key: 'mode',
      header: t('admin.attendance.mode'),
      cell: 'meta',
      render: (period) =>
        t(
          period.mode === 'consecutive'
            ? 'admin.attendance.consecutive'
            : 'admin.attendance.cumulative',
        ),
    },
    {
      key: 'rewards',
      header: t('admin.attendance.rewards'),
      cell: 'meta',
      align: 'num',
      render: (period) => formatCount(period.tiers.length).display,
    },
    {
      key: 'actions',
      header: t('admin.attendance.actionsColumn'),
      cell: 'action',
      render: (period) => (
        <div className="nb-actions">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => setDetailSnapshot(period)}
          >
            {t('admin.attendance.viewDetails')}
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={blockedEditor('edit', period.id)}
            onClick={() => openEditor({ mode: 'edit', source: period })}
          >
            {t('admin.attendance.edit')}
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={blockedEditor('copy', period.id)}
            onClick={() => openEditor({ mode: 'copy', source: period })}
          >
            {t('admin.attendance.copyAsNew')}
          </Button>
        </div>
      ),
    },
  ];

  return (
    <section
      id={isEnded ? 'attendance-history' : 'attendance'}
      className="attendance-management"
      tabIndex={-1}
      aria-label={t(isEnded ? 'admin.attendance.historyTitle' : 'admin.attendance.title')}
    >
      {!isEnded ? (
        <SectionHead
          title={t('admin.attendance.title')}
          actions={
            <div className="nb-actions">
              <ButtonLink variant="secondary" size="sm" to="/activities/attendance/history">
                {t('admin.attendance.endedHistory')}
              </ButtonLink>
              {query.data && (
                <Button
                  type="button"
                  variant="primary"
                  disabled={blockedEditor('new')}
                  onClick={() => openEditor({ mode: 'new' })}
                >
                  {t('admin.attendance.create')}
                </Button>
              )}
            </div>
          }
        />
      ) : null}
      {!isEnded && (
        <div className="attendance-management__notice">
          {masterEnabled === false && (
            <p>
              {t('admin.attendance.closedMaster')}{' '}
              <a href="#activity-settings">{t('admin.attendance.switches')}</a>
            </p>
          )}
          <Link to="/settings?group=economy">{t('admin.attendance.dailySettings')}</Link>
        </div>
      )}
      {lastSaved && <Note tone="ok">{t('admin.attendance.savedNotice', { name: lastSaved })}</Note>}
      {pendingEditor && (
        <div className="nb-inline">
          <span>
            {t('admin.audit.attendancePending', {
              title: pendingEditor.source?.title ?? t('admin.attendance.create'),
            })}
          </span>
          <Button type="button" onClick={() => setEditorOpen(true)}>
            {t('admin.audit.reopenAttendance')}
          </Button>
        </div>
      )}
      {editor && query.data && (
        <AttendanceEditor
          key={editor.mode + (editor.source?.id ?? '')}
          account={account}
          siteDate={
            editor.mode === 'edit'
              ? (query.data.items.find((item) => item.id === editor.source?.id)?.site_date ??
                editor.source?.site_date ??
                query.data.site_date)
              : query.data.site_date
          }
          zone={
            editor.mode === 'edit'
              ? (editor.source?.timezone_offset_minutes ?? query.data.timezone_offset_minutes)
              : query.data.timezone_offset_minutes
          }
          masterEnabled={masterEnabled}
          onSaved={(savedPeriod) => setLastSaved(savedPeriod.title)}
          assetsFailed={!!assets.error}
          reloadAssets={() => void assets.refetch()}
          period={
            editor.mode === 'edit'
              ? (query.data.items.find((item) => item.id === editor.source?.id) ?? editor.source)
              : undefined
          }
          copy={editor.mode === 'copy' ? editor.source : undefined}
          open={editorOpen}
          close={(retain) => {
            setEditorOpen(false);
            if (!retain) setEditor(null);
          }}
          assets={assets.data ?? []}
          assetsReady={!!assets.data && !assets.error}
        />
      )}
      {activeDetail && !editorOpen && (
        <Sheet
          open
          size="lg"
          title={activeDetail.title}
          closeLabel={t('common.close')}
          onClose={() => setDetailSnapshot(null)}
        >
          <div className="attendance-management">
            <div className="nb-inline">
              <StatusBadge tone="neutral">{t('admin.attendance.statusEnded')}</StatusBadge>
              <StatusBadge tone={activeDetail.published ? 'ok' : 'neutral'}>
                {t(
                  activeDetail.published ? 'admin.attendance.published' : 'admin.attendance.draft',
                )}
              </StatusBadge>
            </div>
            <div className="attendance-management__body">
              <CampaignCover cover={activeDetail.cover} className="attendance-management__cover" />
              <div className="attendance-management__summary">
                <p>
                  <time dateTime={activeDetail.start_date}>{activeDetail.start_date}</time> —{' '}
                  <time dateTime={activeDetail.end_date}>{activeDetail.end_date}</time> ·{' '}
                  {t(
                    activeDetail.mode === 'consecutive'
                      ? 'admin.attendance.consecutive'
                      : 'admin.attendance.cumulative',
                  )}
                </p>
                {activeDetail.description && (
                  <MarkdownText>{activeDetail.description}</MarkdownText>
                )}
                <ul className="attendance-management__rewards">
                  {activeDetail.tiers.map((tier) => (
                    <li
                      className={
                        tier.featured
                          ? 'attendance-management__tier attendance-milestone--featured'
                          : 'attendance-management__tier'
                      }
                      key={tier.days}
                    >
                      <MilestoneHeading days={tier.days} featured={tier.featured} />
                      <RewardSummary items={tier.rewards} assets={assets.data ?? []} />
                    </li>
                  ))}
                </ul>
              </div>
            </div>
            <FormActions>
              <Button
                type="button"
                disabled={blockedEditor('edit', activeDetail.id)}
                onClick={() => openEditor({ mode: 'edit', source: activeDetail })}
              >
                {t('admin.attendance.edit')}
              </Button>
              <Button
                type="button"
                variant="primary"
                disabled={blockedEditor('copy', activeDetail.id)}
                onClick={() => openEditor({ mode: 'copy', source: activeDetail })}
              >
                {t('admin.attendance.copyAsNew')}
              </Button>
            </FormActions>
          </div>
        </Sheet>
      )}
      <div
        {...pager.results(t(isEnded ? 'admin.attendance.historyTitle' : 'admin.attendance.title'))}
        className="nb-stack"
      >
        {query.isPending ? (
          <LoadingState />
        ) : query.error ? (
          <ErrorState
            error={query.error}
            onRetry={isForbidden(query.error) ? undefined : () => void query.refetch()}
          />
        ) : null}
        {assets.error && (
          <ErrorState
            error={assets.error}
            onRetry={isForbidden(assets.error) ? undefined : () => void assets.refetch()}
          />
        )}
        {query.data && (
          <p className="attendance-site-date nb-small nb-muted">
            <SiteDate
              date={query.data.site_date}
              offsetMinutes={query.data.timezone_offset_minutes}
            />
          </p>
        )}
        {query.data?.items.length === 0 && (
          <EmptyState
            title={t(isEnded ? 'admin.attendance.historyEmpty' : 'admin.attendance.empty')}
            body={t(isEnded ? 'admin.attendance.historyEmptyBody' : 'admin.attendance.emptyBody')}
          />
        )}
        {isEnded ? (
          query.data && query.data.items.length > 0 ? (
            <Panel>
              <DataTable
                caption={t('admin.attendance.historyTitle')}
                rows={query.data.items}
                rowKey={(period) => period.id}
                columns={historyColumns}
              />
            </Panel>
          ) : null
        ) : (
          <div className="attendance-management__list">
            {query.data?.items.map((period) => (
              <Panel
                key={period.id}
                aria-label={period.title}
                className="attendance-management__card"
              >
                <PanelHead
                  level={3}
                  title={period.title}
                  actions={
                    <>
                      <StatusBadge
                        tone={
                          period.status === 'active' &&
                          (!period.published || masterEnabled === false)
                            ? 'warn'
                            : period.status === 'active'
                              ? 'ok'
                              : period.status === 'upcoming'
                                ? 'info'
                                : 'neutral'
                        }
                      >
                        {t(
                          period.status === 'active' &&
                            (!period.published || masterEnabled === false)
                            ? 'admin.attendance.inactive'
                            : period.status === 'active'
                              ? 'admin.attendance.statusActive'
                              : period.status === 'upcoming'
                                ? 'admin.attendance.statusUpcoming'
                                : 'admin.attendance.statusEnded',
                        )}
                      </StatusBadge>
                      <StatusBadge tone={period.published ? 'ok' : 'neutral'}>
                        {t(
                          period.published
                            ? 'admin.attendance.published'
                            : 'admin.attendance.draft',
                        )}
                      </StatusBadge>
                      <Button
                        type="button"
                        size="sm"
                        disabled={blockedEditor('edit', period.id)}
                        onClick={() => openEditor({ mode: 'edit', source: period })}
                      >
                        {t('admin.attendance.edit')}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        disabled={blockedEditor('copy', period.id)}
                        onClick={() => openEditor({ mode: 'copy', source: period })}
                      >
                        {t('admin.audit.copyAttendance')}
                      </Button>
                    </>
                  }
                />
                <PanelBody>
                  <div className="attendance-management__body">
                    <CampaignCover cover={period.cover} className="attendance-management__cover" />
                    <div className="attendance-management__summary">
                      <p>
                        <time dateTime={period.start_date}>{period.start_date}</time> —{' '}
                        <time dateTime={period.end_date}>{period.end_date}</time> ·{' '}
                        {t(
                          period.mode === 'consecutive'
                            ? 'admin.attendance.consecutive'
                            : 'admin.attendance.cumulative',
                        )}
                      </p>
                      {period.description &&
                        (period.description.length > 180 ? (
                          <Fold plain title={t('admin.attendance.collapse')} lazy>
                            <MarkdownText>{period.description}</MarkdownText>
                          </Fold>
                        ) : (
                          <MarkdownText>{period.description}</MarkdownText>
                        ))}
                      <ul className="attendance-management__rewards">
                        {period.tiers.map((tier) => (
                          <li
                            className={
                              tier.featured
                                ? 'attendance-management__tier attendance-milestone--featured'
                                : 'attendance-management__tier'
                            }
                            key={tier.days}
                          >
                            <MilestoneHeading days={tier.days} featured={tier.featured} />
                            <RewardSummary items={tier.rewards} assets={assets.data ?? []} />
                          </li>
                        ))}
                      </ul>
                    </div>
                  </div>
                </PanelBody>
              </Panel>
            ))}
          </div>
        )}
        {query.data && (
          <PagePagination
            metadata={attendanceMetadata(query.data)}
            {...pager.controls}
            busy={query.isFetching}
          />
        )}
      </div>
    </section>
  );
}
