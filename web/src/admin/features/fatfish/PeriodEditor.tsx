import { PlaytestPane } from './PlaytestPane';
import { Link } from 'react-router';
import { useDateTimeFormatter } from '@shared/utils/datetime';
import type { DirectoryActivity } from '@shared/limitedactivities/api';
import { usePictureBookText } from '@shared/picturebook/copy';
import { ActivitySchedule, AvailabilityBadges } from '../activities/ActivitySchedule';
import { SimplePager } from '@shared/operations/SimplePager';
import {
  Button,
  Field,
  Fields,
  FormActions,
  StatusBadge,
  Toggle,
  Note,
} from '@shared/components/ui';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ErrorState, LoadingState } from '@shared/components/States';
import { TimeInput } from '@shared/components/TimeInput';
import { TimeContextNotice } from '@shared/components/TimeContext';
import { useFatFishText } from './copy';
import { responseOutcomeUnknown } from '@shared/operations/api';
import { useRetainedOperation } from '@shared/operations/useRetainedOperation';
import { createTimeDraft, timeDraftValue } from '@shared/time';
import {
  changePeriodState,
  getPeriod,
  listPeriods,
  savePeriod,
  validatePeriod,
  type Condition,
  type GraphValidation,
  type NodeRecord,
  type PeriodInput,
  type PeriodRecord,
} from './api';
import { NodeEditor } from './NodeEditor';
import { PeriodGraph } from './PeriodGraph';
import { ConfirmDialog } from '@shared/components/ConfirmDialog';
import {
  addPassedPrerequisite,
  EmptyConditionGroup,
  removeConditionEdge,
  type ConditionPath,
} from './conditionEdges';
import { useDraftGuard, useWorkspaceConfirm } from './useDraftGuard';
import { utf8Bytes } from './draft';

function GraphPreview({
  graph,
  nodes,
  onReview,
}: {
  graph: GraphValidation;
  nodes: NodeRecord[];
  onReview(id: string): void;
}) {
  const text = useFatFishText();
  const { i18n } = useTranslation();
  const separator = i18n.language.startsWith('zh') ? '、' : ', ';
  const name = (id: string) => nodes.find((node) => node.id === id)?.title ?? text('unknown_node');
  // Reachability refers to nodes. One outstanding playtest is shared by all
  // nodes using the same immutable version.
  const missing = graph.missing_playtests.map((version) =>
    nodes.filter((node) => node.version_id === version),
  );
  const playtests = missing.flatMap((matches) => {
    const first = matches[0];
    return first?.content_hash
      ? [
          {
            id: first.version_id,
            content_hash: first.content_hash,
            title: matches.map((node) => node.title).join(separator),
            hint: first.description,
          },
        ]
      : [];
  });
  return (
    <section className="fatfish-graph-preview" aria-label={text('publish_preview')}>
      <h3>{text('logical_reachability_and_playtest_proofs')}</h3>
      <p>
        {text('publishable')}
        {' · '}
        <strong>{graph.publishable ? text('yes') : text('no_2')}</strong>
      </p>
      <p>
        {text('reachable_nodes')}
        {' · '}
        {graph.reachable.map(name).join(separator) || '—'}
      </p>
      <p>
        {text('unreachable_nodes')}
        {' · '}
        {graph.unreachable.map(name).join(separator) || '—'}
      </p>
      {graph.unreachable.length > 0 && (
        <div className="fatfish-actions">
          {graph.unreachable.map((id) => (
            <button type="button" key={id} onClick={() => onReview(id)}>
              {text('review_blocked', { name: name(id) })}
            </button>
          ))}
        </div>
      )}
      <p>
        {text('missing_one_star_playtest')}
        {' · '}
        {missing
          .map((items) => items.map((node) => node.title).join(separator) || text('unknown_node'))
          .join(separator) || '—'}
      </p>
      {playtests.length > 0 && (
        <>
          <p className="nb-muted nb-small">{text('proof_reload')}</p>
          <PlaytestPane choices={playtests} />
        </>
      )}
    </section>
  );
}

function periodData(value: PeriodRecord | null) {
  return {
    title: value?.title ?? '',
    description: value?.description ?? '',
    visible: value?.visible ?? false,
    paused: value?.paused ?? false,
    pastPublic: value?.past_public ?? false,
    starts: value?.starts_at ?? null,
    ends: value?.ends_at ?? null,
  };
}

function PeriodSchedule({
  availability,
  starts,
  ends,
}: {
  availability?: DirectoryActivity;
  starts: number | null | undefined;
  ends: number | null | undefined;
}) {
  const copy = usePictureBookText();
  const time = useDateTimeFormatter();
  const opens = availability?.starts_at,
    closes = availability?.ends_at;
  const outside =
    opens != null &&
    closes != null &&
    starts != null &&
    ends != null &&
    starts < ends &&
    (starts < opens || ends > closes);
  const overlap = outside && Math.max(opens, starts) < Math.min(closes, ends);
  return (
    <div className="fatfish-schedule">
      <div className="nb-actions">
        <Link to="/limited-activities/fat-fish?tab=availability">
          {copy('全站开放时间', 'Activity availability')}
        </Link>
        {availability && (
          <>
            <AvailabilityBadges detail={availability} />
            <ActivitySchedule detail={availability} />
          </>
        )}
      </div>
      {availability &&
      (opens == null ||
        closes == null ||
        availability.paused ||
        availability.status === 'unavailable') ? (
        <p>
          {copy(
            '总开关尚未就绪。即使发布本期，玩家也暂时无法发起挑战。',
            'The activity is not ready. Publishing this period alone will not let players start challenges.',
          )}
        </p>
      ) : outside ? (
        <p>
          {overlap
            ? copy(
                `本期仅在 ${time(Math.max(opens, starts))} 至 ${time(Math.min(closes, ends))} 可供安排。`,
                `The schedules overlap only from ${time(Math.max(opens, starts))} to ${time(Math.min(closes, ends))}.`,
              )
            : copy(
                '本期与全站时段没有重合。请调整其中一个时段，否则玩家无法发起挑战。',
                'The schedules do not overlap. Adjust one of them before players can start challenges.',
              )}
        </p>
      ) : null}
    </div>
  );
}
function PeriodDraftEditor({
  initial,
  onSaved,
  onDirty,
  availability,
}: {
  initial: PeriodRecord | null;
  availability?: DirectoryActivity;
  onSaved(period: PeriodRecord): void;
  onDirty(dirty: boolean): void;
}) {
  const text = useFatFishText(),
    client = useQueryClient();
  const { t } = useTranslation();
  const copy = usePictureBookText();
  const time = useDateTimeFormatter();
  const [checking, setChecking] = useState(false);
  const [review, setReview] = useState(false);
  const [confirmAction, setConfirmAction] = useState<'publish' | 'close' | 'reopen' | null>(null);
  const [title, setTitle] = useState(initial?.title ?? ''),
    [description, setDescription] = useState(initial?.description ?? '');
  const [visible, setVisible] = useState(initial?.visible ?? false),
    [paused, setPaused] = useState(initial?.paused ?? false);
  const [pastPublic, setPastPublic] = useState(initial?.past_public ?? false);
  const [start, setStart] = useState(() => createTimeDraft(initial?.starts_at ?? null, 'second'));
  const [end, setEnd] = useState(() => createTimeDraft(initial?.ends_at ?? null, 'second'));
  const [revision, setRevision] = useState(initial?.revision),
    [state, setState] = useState(initial?.state ?? 'draft');
  const [selectedNodeID, setSelectedNodeID] = useState<string | null>(null),
    [newNode, setNewNode] = useState(false);
  const [nodeDirty, setNodeDirty] = useState(false);
  const [nodeBusy, setNodeBusy] = useState(false);
  const [newNodeKey, setNewNodeKey] = useState(0);
  const [nodeNotice, setNodeNotice] = useState<
    { kind: 'map'; message: string } | { kind: 'saved'; revision: string }
  >();
  const noNodes = !initial?.nodes?.length;
  const showNodeEditor = () =>
    requestAnimationFrame(() =>
      document.querySelector('.fatfish-node-editor')?.scrollIntoView?.({ block: 'start' }),
    );
  const [selectedCondition, setSelectedCondition] = useState<Condition | undefined>();
  const [emptyEdge, setEmptyEdge] = useState<{
    target: string;
    value: Condition;
    path: ConditionPath;
  } | null>(null);
  const [error, setError] = useState<unknown>(null),
    [notice, setNotice] = useState('');
  const [graph, setGraph] = useState<GraphValidation | null>(null);
  const [saved, setSaved] = useState(() => periodData(initial));
  const starts = timeDraftValue(start),
    ends = timeDraftValue(end);
  const current = JSON.stringify({
    title,
    description,
    visible,
    paused,
    pastPublic,
    starts:
      start.text === start.originalText && !start.invalidInput
        ? start.originalEpoch
        : (starts ?? start.text),
    ends:
      end.text === end.originalText && !end.invalidInput ? end.originalEpoch : (ends ?? end.text),
  });
  const dirty = JSON.stringify(saved) !== current;
  const textValid = utf8Bytes(title) <= 128 && utf8Bytes(description) <= 8192;
  const changingNode = useWorkspaceConfirm();
  const save = useRetainedOperation(
    (request: { id: string | null; input: PeriodInput }, key) =>
      savePeriod(request.id, request.input, key),
    async (request, error) => {
      await client.invalidateQueries({ queryKey: ['fatfish', 'periods'] });
      if (error && request.id && !responseOutcomeUnknown(error))
        await client.invalidateQueries(
          { queryKey: ['fatfish', 'period', request.id] },
          { throwOnError: true },
        );
    },
    ['admin', 'fatfish'],
  );
  const transition = useRetainedOperation(
    (request: { id: string; action: 'publish' | 'close' | 'reopen'; revision: string }, key) =>
      changePeriodState(request.id, request.action, request.revision, key),
    async (request, error) => {
      await client.invalidateQueries({ queryKey: ['fatfish', 'periods'] });
      if (error && !responseOutcomeUnknown(error))
        await client.invalidateQueries(
          { queryKey: ['fatfish', 'period', request.id] },
          { throwOnError: true },
        );
    },
    ['admin', 'fatfish'],
  );
  const uncertain = save.isError && responseOutcomeUnknown(save.error);
  const transitionUnknown = transition.outcome === 'unknown';
  const pending = save.isPending || transition.isPending || checking;
  const editingLocked = pending || uncertain || transitionUnknown;
  const guard = dirty || nodeDirty || editingLocked;
  const { dialog: leaveDialog } = useDraftGuard(guard);
  useEffect(() => onDirty(guard), [guard, onDirty]);
  const period = initial ? { ...initial, revision: revision ?? initial.revision, state } : null;
  const stale = !!initial && !!revision && BigInt(initial.revision) > BigInt(revision);
  function readLatest(latest: PeriodRecord, keep: boolean) {
    if (!keep || title === saved.title) setTitle(latest.title);
    if (!keep || description === saved.description) setDescription(latest.description);
    if (!keep || visible === saved.visible) setVisible(latest.visible);
    if (!keep || paused === saved.paused) setPaused(latest.paused);
    if (!keep || pastPublic === saved.pastPublic) setPastPublic(latest.past_public);
    if (!keep || starts === saved.starts) setStart(createTimeDraft(latest.starts_at, 'second'));
    if (!keep || ends === saved.ends) setEnd(createTimeDraft(latest.ends_at, 'second'));
    setRevision(latest.revision);
    setState(latest.state);
    setSaved(periodData(latest));
    setGraph(null);
    setNotice('');
    setError(null);
    setReview(keep);
  }
  if (stale && !editingLocked && !nodeBusy && initial) {
    if (!dirty && !nodeDirty) readLatest(initial, false);
    else if (
      state === initial.state &&
      JSON.stringify(saved) === JSON.stringify(periodData(initial))
    ) {
      // Saving a node advances the parent revision without changing the period fields.
      setRevision(initial.revision);
      setGraph(null);
    }
  }
  const validDates = starts != null && ends != null && starts >= 0 && ends > starts;

  const submit = async () => {
    if (
      !title.trim() ||
      !textValid ||
      starts === null ||
      starts === undefined ||
      ends === null ||
      ends === undefined ||
      starts < 0 ||
      ends <= starts ||
      pending ||
      transitionUnknown ||
      (stale && !uncertain)
    )
      return;
    setError(null);
    const request =
      uncertain && save.variables
        ? save.variables
        : {
            id: initial?.id ?? null,
            input: {
              title,
              description,
              visible,
              paused,
              past_public: pastPublic,
              starts_at: starts,
              ends_at: ends,
              ...(revision ? { expected_revision: revision } : {}),
            },
          };
    try {
      const result = await save.mutateAsync(request);
      setSaved(periodData(result));
      setRevision(result.revision);
      setState(result.state);
      setReview(false);
      setNotice(
        result.state === 'draft'
          ? text('period_draft_saved')
          : copy('本期设置已保存。', 'Period settings saved.'),
      );
      client.setQueryData(['fatfish', 'period', result.id], {
        ...result,
        nodes: initial?.nodes ?? [],
      });
      onSaved(result);
    } catch (cause) {
      setError(cause);
    }
  };
  const checkGraph = async () => {
    if (!period || editingLocked) return;
    setChecking(true);
    setError(null);
    try {
      setGraph(await validatePeriod(period.id));
    } catch (cause) {
      setError(cause);
    } finally {
      setChecking(false);
    }
  };
  const changeState = async (action: 'publish' | 'close' | 'reopen') => {
    if (
      !period ||
      !revision ||
      dirty ||
      nodeDirty ||
      pending ||
      uncertain ||
      (stale && !transitionUnknown)
    )
      return;
    setChecking(true);
    setError(null);
    try {
      if (!transitionUnknown && (action === 'publish' || action === 'reopen')) {
        const latest = await validatePeriod(period.id);
        setGraph(latest);
        if (!latest.publishable) return;
      }
      const request =
        transitionUnknown && transition.variables
          ? transition.variables
          : { id: period.id, action, revision };
      const result = await transition.mutateAsync(request);
      setReview(false);
      setGraph(null);
      setRevision(result.revision);
      setState(result.state);
      const stateLabel =
        result.state === 'open'
          ? text('state_open')
          : result.state === 'closed'
            ? text('state_closed')
            : text('state_draft');
      setNotice(`${text('period_state')}: ${stateLabel}`);
      client.setQueryData(['fatfish', 'period', period.id], { ...result, nodes: period.nodes });
      onSaved(result);
    } catch (cause) {
      setError(cause);
    } finally {
      setChecking(false);
    }
  };
  const selectNode = async (id: string, edit = false): Promise<boolean> => {
    if (id === selectedNodeID && !newNode) {
      if (edit) showNodeEditor();
      return true;
    }
    if (nodeDirty && !(await changingNode.confirm(text('discard_unsaved_node_changes'))))
      return false;
    setSelectedNodeID(id);
    setNewNode(false);
    setNodeDirty(false);
    setSelectedCondition(undefined);
    setNodeNotice(undefined);
    if (edit) showNodeEditor();
    return true;
  };
  const newNodeForm = async () => {
    if (nodeDirty && !(await changingNode.confirm(text('discard_unsaved_node_changes')))) return;
    setSelectedNodeID(null);
    setNewNode(true);
    setSelectedCondition({});
    setNewNodeKey((key) => key + 1);
    setNodeDirty(false);
    setNodeNotice(undefined);
    showNodeEditor();
  };
  const applyCondition = async (id: string, value: Condition) => {
    if (id !== selectedNodeID && !(await selectNode(id))) return;
    setSelectedCondition(value);
    setNodeNotice({
      kind: 'map',
      message: text('node_new_link', {
        name: period?.nodes?.find((node) => node.id === id)?.title ?? text('unknown_node'),
      }),
    });
  };
  const graphCondition = (id: string) =>
    id === selectedNodeID && selectedCondition
      ? selectedCondition
      : (period?.nodes?.find((node) => node.id === id)?.condition ?? {});
  const removeEdge = (target: string, path: ConditionPath) => {
    const value = graphCondition(target);
    try {
      applyCondition(target, removeConditionEdge(value, path));
    } catch (cause) {
      if (cause instanceof EmptyConditionGroup) setEmptyEdge({ target, value, path });
      else setError(cause);
    }
  };
  return (
    <div className="fatfish-period-editor">
      {leaveDialog}
      {changingNode.dialog}
      <div className="fatfish-actions">
        <h2>{initial ? text('edit_period') : text('new_period')}</h2>
        {period ? (
          <div role="status" className="fatfish-actions">
            <span>{text('current_state')}:</span>
            <StatusBadge tone={state === 'open' ? 'ok' : state === 'closed' ? 'neutral' : 'info'}>
              {state === 'open'
                ? text('state_open')
                : state === 'closed'
                  ? text('state_closed')
                  : text('state_draft')}
            </StatusBadge>
          </div>
        ) : null}
      </div>
      <PeriodSchedule availability={availability} starts={starts} ends={ends} />
      {stale && initial && !editingLocked && (
        <Note tone="warn">
          <p>
            {copy(
              '本期已有更新。你正在编辑的内容仍在，核对后再保存。',
              'This period changed elsewhere. Review your draft before saving.',
            )}
          </p>
          <p>
            {initial.title} · {time(initial.starts_at)} – {time(initial.ends_at)} ·{' '}
            {initial.visible ? copy('可见', 'Listed') : copy('隐藏', 'Unlisted')} ·{' '}
            {initial.paused ? copy('暂停', 'Paused') : copy('未暂停', 'Not paused')}
          </p>
          <div className="nb-actions">
            <Button onClick={() => readLatest(initial, true)}>
              {copy('保留本期修改并核对', 'Keep my edits and review')}
            </Button>
            <Button variant="ghost" onClick={() => readLatest(initial, false)}>
              {copy('重新载入本期设置', 'Reload period settings')}
            </Button>
          </div>
        </Note>
      )}
      {review && (
        <Note>
          {copy(
            '已保留你改过的字段，其他内容以最新配置为准。',
            'Your edits are preserved. Other fields use the latest saved settings.',
          )}
        </Note>
      )}
      <div inert={editingLocked} onChange={() => setNotice('')}>
        <Fields columns={1}>
          <Field label={text('title')}>
            {(props) => (
              <input
                {...props}
                value={title}
                maxLength={128}
                onChange={(event) => setTitle(event.target.value)}
              />
            )}
          </Field>
          <Field size="long" label={text('description')}>
            {(props) => (
              <textarea
                {...props}
                rows={3}
                value={description}
                maxLength={8192}
                onChange={(event) => setDescription(event.target.value)}
              />
            )}
          </Field>
        </Fields>
        <div className="fatfish-period-switches">
          <Toggle label={text('visible_in_directory')} checked={visible} onChange={setVisible} />
          <Toggle label={text('pause_challenges')} checked={paused} onChange={setPaused} />
          <Toggle
            label={text('public_after_close')}
            checked={pastPublic}
            onChange={setPastPublic}
          />
        </div>
        <p className="nb-muted nb-small">
          {copy(
            '隐藏只影响期次列表，知道链接的用户仍可访问。暂停会阻止新挑战，已准备但还没开始的挑战会失效。',
            'Unlisting hides this period from the list only. Pausing blocks new challenges and expires prepared challenges that have not started.',
          )}
        </p>
      </div>
      <TimeContextNotice station="admin" />
      <div inert={editingLocked}>
        <Fields>
          <TimeInput
            label={text('start_time')}
            station="admin"
            draft={start}
            showZoneHint={false}
            onChange={(value) => {
              setNotice('');
              setStart(value);
            }}
          />
          <TimeInput
            label={text('end_time_exclusive')}
            station="admin"
            draft={end}
            showZoneHint={false}
            onChange={(value) => {
              setNotice('');
              setEnd(value);
            }}
          />
        </Fields>
      </div>
      <p className="nb-small nb-muted">
        {state === 'draft'
          ? text('saving_a_draft_never_opens_a_formal_period_check_reachability_and_play')
          : state === 'open'
            ? copy(
                '本期已发布。改动保存后立即生效，发布下一期前需先关闭本期。',
                'This period is published. Saved edits apply immediately. Close this period before publishing another.',
              )
            : copy(
                '重新开放前须通过发布检查，结束时间也必须晚于当前时间。',
                'To reopen, the period must pass publishing checks and its end time must still be in the future.',
              )}
      </p>
      {!validDates && (dirty || initial) && (
        <p className="nb-field__error" role="alert">
          {copy(
            '填好起止时间，结束时间需晚于开始时间。',
            'Enter both dates. The end must follow the start.',
          )}
        </p>
      )}
      {dirty ? <p role="status">{text('unsaved_changes')}</p> : null}
      {!textValid ? (
        <p role="alert">{text('title_is_limited_to_128_utf_8_bytes_description_to_8192_bytes')}</p>
      ) : null}
      {uncertain ? (
        <Note tone="warn">{text('save_outcome_unknown_retry_the_same_request')}</Note>
      ) : null}
      {transitionUnknown && transition.variables && (
        <Note
          tone="warn"
          action={
            <Button
              disabled={pending}
              onClick={() => void changeState(transition.variables!.action)}
            >
              {copy('核对操作结果', 'Check original request')}
            </Button>
          }
        >
          {copy(
            '尚未确认这次期次状态变更。请先核对原请求，避免重复发布或关闭。',
            'The period change was not confirmed. Retry the original request before making another change.',
          )}
        </Note>
      )}
      <FormActions>
        <Button
          variant="primary"
          disabled={
            pending ||
            nodeBusy ||
            transitionUnknown ||
            (!uncertain && (!title.trim() || !textValid || !validDates || stale))
          }
          onClick={() => void submit()}
        >
          {uncertain ? text('retry_save') : text('save_period')}
        </Button>
        {period && (
          <>
            <Button
              disabled={editingLocked || nodeDirty || stale || noNodes}
              onClick={() => void checkGraph()}
            >
              {text('check_and_preview_publish_conditions')}
            </Button>
            <Button
              variant={state === 'open' ? 'danger-outline' : 'secondary'}
              disabled={
                editingLocked || dirty || nodeDirty || stale || (noNodes && state !== 'open')
              }
              onClick={() =>
                setConfirmAction(
                  state === 'draft' ? 'publish' : state === 'open' ? 'close' : 'reopen',
                )
              }
            >
              {state === 'draft'
                ? text('publish_period')
                : state === 'open'
                  ? text('close_period')
                  : text('reopen_period')}
            </Button>
          </>
        )}
      </FormActions>
      {nodeDirty && (
        <p className="nb-muted nb-small">
          {copy(
            '请先保存下方的节点，再检查或调整期次状态。',
            'Save the node below before checking or changing period status.',
          )}
        </p>
      )}
      <ConfirmDialog
        open={confirmAction !== null}
        title={period?.title ?? t('common.operations.management.periodActions')}
        description={t('common.operations.management.periodActionHelp', {
          action:
            confirmAction === 'publish'
              ? text('publish_period')
              : confirmAction === 'close'
                ? text('close_period')
                : text('reopen_period'),
        })}
        confirmLabel={
          confirmAction === 'publish'
            ? text('publish_period')
            : confirmAction === 'close'
              ? text('close_period')
              : text('reopen_period')
        }
        danger={confirmAction === 'close'}
        busy={transition.isPending}
        onCancel={() => setConfirmAction(null)}
        onConfirm={() => {
          if (confirmAction) {
            void changeState(confirmAction);
            setConfirmAction(null);
          }
        }}
      >
        <p>
          {time(starts)} – {time(ends)}
        </p>
        {confirmAction === 'close' ? (
          <p>
            {pastPublic
              ? copy('关闭后可在往期查看。', 'The period will remain visible in the archive.')
              : copy('关闭后不公开展示本期。', 'The period will be hidden after closing.')}
          </p>
        ) : (
          <>
            <p>
              {copy(
                '同一时间只能发布一个期次。发布前会重新检查关卡能否到达、是否完成试玩。',
                'Only one period may be published. Reachability and playtest records will be checked again.',
              )}
            </p>
            {(!visible || paused) && (
              <Note tone="warn">
                {paused
                  ? copy(
                      '本期仍暂停，发布也不能开启挑战。',
                      'Challenges are paused even after publication.',
                    )
                  : copy('本期仍隐藏，不会出现在期次列表。', 'This period will stay unlisted.')}
              </Note>
            )}
          </>
        )}
      </ConfirmDialog>
      {period && noNodes ? <Note>{text('screen_period_empty')}</Note> : null}
      {graph && period && !nodeDirty && !noNodes ? (
        <GraphPreview
          graph={graph}
          nodes={period.nodes ?? []}
          onReview={(id) =>
            void selectNode(id).then((ok) => {
              if (ok) showNodeEditor();
            })
          }
        />
      ) : null}
      {notice ? <p role="status">{notice}</p> : null}
      {error && !stale && !uncertain && !transitionUnknown ? <ErrorState error={error} /> : null}
      {transition.outcome === 'conflict' && !stale && (
        <p>
          {copy(
            '若另有已发布的期次，请先关闭它。也可刷新本期，再核对截止时间和发布检查。',
            'Close any other published period first. Refresh this period to check its deadline and publishing checks.',
          )}
        </p>
      )}
      {period ? (
        <div inert={editingLocked}>
          <div className="fatfish-actions">
            <h3>{text('node_arrangement')}</h3>
            <button
              type="button"
              disabled={nodeBusy || state === 'closed' || (period.nodes?.length ?? 0) >= 128}
              onClick={newNodeForm}
            >
              {text('add_node')}
            </button>
          </div>
          {!noNodes ? (
            <div inert={nodeBusy}>
              <PeriodGraph
                period={period}
                selectedID={selectedNodeID}
                selectedCondition={selectedCondition}
                conditionNotice={nodeNotice?.kind === 'map' ? nodeNotice.message : undefined}
                onSelect={selectNode}
                onConnect={(source, target) => {
                  const value = graphCondition(target),
                    next = addPassedPrerequisite(value, source);
                  if (next === value)
                    setNodeNotice({ kind: 'map', message: text('node_already_linked') });
                  else void applyCondition(target, next);
                }}
                onRemove={removeEdge}
              />
            </div>
          ) : null}
          {selectedNodeID || newNode ? (
            <NodeEditor
              key={selectedNodeID ?? 'new-' + newNodeKey}
              period={period}
              nodeID={selectedNodeID}
              conditionValue={selectedCondition}
              onCondition={(condition) => {
                setSelectedCondition(condition);
                setNodeNotice(undefined);
              }}
              onDirty={setNodeDirty}
              onBusy={setNodeBusy}
              periodStale={stale}
              savedRevision={nodeNotice?.kind === 'saved' ? nodeNotice.revision : undefined}
              backToMap={
                !noNodes
                  ? () =>
                      document
                        .querySelector('.fatfish-node-map')
                        ?.scrollIntoView?.({ block: 'start' })
                  : undefined
              }
              onSaved={(node) => {
                setSelectedNodeID(node.id);
                setNodeNotice({ kind: 'saved', revision: node.revision });
                setSelectedCondition(undefined);
                setNewNode(false);
                setNodeDirty(false);
                setGraph(null);
              }}
            />
          ) : null}
        </div>
      ) : null}
      <ConfirmDialog
        open={!!emptyEdge}
        title={text('the_condition_group_would_be_empty')}
        description={text('choose_to_remove_the_empty_group_or_make_it_always_true_other_conditio')}
        confirmLabel={text('remove_empty_group')}
        onCancel={() => setEmptyEdge(null)}
        onConfirm={() => {
          if (emptyEdge)
            applyCondition(
              emptyEdge.target,
              removeConditionEdge(emptyEdge.value, emptyEdge.path, 'remove_group'),
            );
          setEmptyEdge(null);
        }}
      >
        <button
          type="button"
          onClick={() => {
            if (emptyEdge)
              applyCondition(
                emptyEdge.target,
                removeConditionEdge(emptyEdge.value, emptyEdge.path, 'always'),
              );
            setEmptyEdge(null);
          }}
        >
          {text('make_always_true')}
        </button>
      </ConfirmDialog>
    </div>
  );
}

export function PeriodManager({ availability }: { availability?: DirectoryActivity } = {}) {
  const time = useDateTimeFormatter();
  const copy = usePictureBookText();
  const text = useFatFishText();
  const [page, setPage] = useState(1),
    [selectedID, setSelectedID] = useState<string | null>(null),
    [generation, setGeneration] = useState(0);
  const [draftDirty, setDraftDirty] = useState(false);
  const list = useQuery({
    queryKey: ['fatfish', 'periods', page],
    queryFn: () => listPeriods(page),
  });
  const detail = useQuery({
    queryKey: ['fatfish', 'period', selectedID],
    queryFn: () => getPeriod(selectedID!),
    enabled: !!selectedID,
  });
  const switching = useWorkspaceConfirm();
  const switchTo = async (id: string | null) => {
    if (id && id === selectedID) return;
    if (draftDirty && !(await switching.confirm(text('discard_unsaved_period_or_node_changes'))))
      return;
    setSelectedID(id);
    setGeneration((value) => value + 1);
    setDraftDirty(false);
  };
  return (
    <div className="fatfish-manager">
      {switching.dialog}
      <aside className="fatfish-directory fatfish-period-directory">
        <h2>{text('period_directory')}</h2>
        <button type="button" onClick={() => switchTo(null)}>
          {text('new_period')}
        </button>
        {list.isPending ? (
          <LoadingState />
        ) : list.error ? (
          <ErrorState error={list.error} onRetry={() => void list.refetch()} />
        ) : (
          <>
            {!list.data.items.length && (
              <p className="nb-muted">
                {copy(
                  '还没有期次。先起个名字并安排时间，再添加关卡。',
                  'No periods yet. Add a title and dates, then add levels.',
                )}
              </p>
            )}
            <ul>
              {list.data?.items.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    aria-current={selectedID === item.id ? 'page' : undefined}
                    aria-labelledby={`period-title-${item.id}`}
                    aria-describedby={`period-details-${item.id}`}
                    onClick={() => switchTo(item.id)}
                  >
                    <span id={`period-title-${item.id}`}>
                      {item.title} ·{' '}
                      {item.state === 'open'
                        ? text('state_open')
                        : item.state === 'closed'
                          ? text('state_closed')
                          : text('state_draft')}
                    </span>
                    <small id={`period-details-${item.id}`}>
                      <span>{time(item.starts_at)}</span> – <span>{time(item.ends_at)}</span>
                      {item.paused && <span> · {copy('已暂停', 'Paused')}</span>}
                      {!item.visible && <span> · {copy('已隐藏', 'Unlisted')}</span>}
                    </small>
                  </button>
                </li>
              ))}
            </ul>
            <SimplePager
              page={page}
              hasMore={Boolean(list.data?.has_more)}
              onPrev={() => setPage(page - 1)}
              onNext={() => setPage(page + 1)}
              labels={{ previous: text('previous'), next: text('next') }}
            />
          </>
        )}
      </aside>
      {selectedID && detail.error && detail.data && (
        <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
      )}
      {selectedID && detail.isPending ? (
        <LoadingState />
      ) : selectedID && detail.error && !detail.data ? (
        <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
      ) : (
        <PeriodDraftEditor
          key={`${selectedID ?? 'new'}-${generation}`}
          initial={selectedID ? (detail.data ?? null) : null}
          availability={availability}
          onDirty={setDraftDirty}
          onSaved={(item) => {
            setSelectedID(item.id);
            setDraftDirty(false);
          }}
        />
      )}
    </div>
  );
}
