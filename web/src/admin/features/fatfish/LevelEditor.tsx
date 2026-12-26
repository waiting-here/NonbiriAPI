import { StudioFrame } from './StudioFrame';
import { EditorIcon } from './EditorIcon';
import { MoreMenu } from '@shared/components/ui/MoreMenu';
import { Field, Fold, WrappingSelect } from '@shared/components/ui';
import { useLevelFiles } from './useLevelFiles';
import { LevelTrial } from './LevelTrial';
import { DraftRun } from './draftRun';
import { useActivityText } from '@shared/limitedactivities/copy';
import { ApiError } from '@shared/query/http';
import { CopyLevelDialog, LevelReview } from './LevelReview';
import type { LevelTextAndBoard } from './levelRevisions';
import { contentHash, normalizeLevel } from '@shared/fatfish/engine/canonical';
import { NumberField } from './NumberField';
import { ObjectPalette } from './ObjectPalette';
import { materialize, type Plan, type Stamp } from './placement';
import {
  describeIssue,
  issueSelection,
  nearestPlacement,
  selectionCenter,
  objectLabels,
  readiness,
} from './editorState';
import { SimplePager } from '@shared/operations/SimplePager';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { replaceEqualDeep, useQuery, useQueryClient } from '@tanstack/react-query';
import { ErrorState, LoadingState } from '@shared/components/States';
import { toolCopy, useFatFishText } from './copy';
import { responseOutcomeUnknown } from '@shared/operations/api';
import { useRetainedOperation } from '@shared/operations/useRetainedOperation';
import { ENGINE_VERSION, type Level } from '@shared/fatfish/engine/types';
import { formatScoreUnits } from '@shared/fatfish/api';
import { laidOutLevel } from '@shared/fatfish/workspace';
import {
  deleteLevel,
  getLevel,
  getVersion,
  listLevels,
  listPlaytests,
  listVersions,
  publishVersion,
  saveLevel,
  validateLevelOnServer,
  type LevelInput,
  type LevelRecord,
  type VersionRecord,
} from './api';
import { LevelCanvas, type LevelCanvasHandle } from './LevelCanvas';
import { ShapeInspector } from './ShapeInspector';
import { ExamplePicker } from './ExamplePicker';
import { PlaytestPane, type PlaytestWorkspace } from './PlaytestPane';
import { PlaytestDraft } from './playtestDraft';
import {
  blankLevel,
  cloneLevel,
  convertToCurrentDraft,
  utf8Bytes,
  type ObjectKind,
  type Selection,
  unit,
  snap,
} from './draft';
import { transformItem } from './transformItem';
import { addObject, duplicate, removeObject, limits } from './layoutObjects';
import { useHistory } from './history';
import { useDraftGuard, useWorkspaceConfirm } from './useDraftGuard';

function VersionShelf({
  levelID,
  onPlay,
}: {
  levelID: string;
  onPlay(version: VersionRecord): void;
}) {
  const text = useFatFishText();
  const [page, setPage] = useState(1),
    [versionID, setVersionID] = useState<string | null>(null);
  const versions = useQuery({
    queryKey: ['fatfish', 'versions', levelID, page],
    queryFn: () => listVersions(levelID, page),
  });
  const version = useQuery({
    queryKey: ['fatfish', 'version', versionID],
    queryFn: () => getVersion(versionID!),
    enabled: !!versionID,
  });
  const proofs = useQuery({
    queryKey: ['fatfish', 'playtests', versionID],
    queryFn: () => listPlaytests(versionID!),
    enabled: !!versionID,
  });
  return (
    <section className="fatfish-shelf">
      <h3>{text('immutable_versions_and_playtest_proofs')}</h3>
      {versions.isPending ? (
        <LoadingState />
      ) : versions.error ? (
        <ErrorState error={versions.error} />
      ) : (
        <>
          <ul>
            {versions.data?.items.map((item) => (
              <li key={item.id}>
                <button type="button" onClick={() => setVersionID(item.id)}>
                  {text('version')} {item.version_number} · {item.playtest_summary?.best_stars ?? 0}
                  ★
                </button>
              </li>
            ))}
          </ul>
          <SimplePager
            page={page}
            hasMore={Boolean(versions.data?.has_more)}
            onPrev={() => setPage(page - 1)}
            onNext={() => setPage(page + 1)}
            labels={{ previous: text('previous'), next: text('next') }}
          />
        </>
      )}
      {versionID ? (
        <div>
          {version.isPending ? (
            <LoadingState />
          ) : version.error ? (
            <ErrorState error={version.error} />
          ) : (
            <Fold plain title={text('version_details')}>
              <code>{version.data?.content_hash}</code>
            </Fold>
          )}
          {version.data ? (
            <button type="button" onClick={() => onPlay(version.data!)}>
              {text('playtest_this_version')}
            </button>
          ) : null}
          {proofs.isPending ? (
            <LoadingState />
          ) : proofs.error ? (
            <ErrorState error={proofs.error} />
          ) : (
            <>
              <p>
                {text('verified_one_star_proof_in_recent_records')}:{' '}
                {proofs.data?.some((item) => item.passed && item.stars >= 1)
                  ? text('available')
                  : text('not_shown_recently_the_server_checks_the_full_record_before_publicatio')}
              </p>
              <ul>
                {proofs.data?.map((item) => (
                  <li key={item.id}>
                    {item.stars}★ · {formatScoreUnits(item.score_units)}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      ) : null}
    </section>
  );
}

function LevelSettingsSection({
  level,
  showHeading = true,
  onCommit,
}: {
  level: Level;
  showHeading?: boolean;
  onCommit(next: Level): void;
}) {
  const text = useFatFishText();
  return (
    <section id="fatfish-level-settings" className="fatfish-inspector">
      {showHeading ? <h3>{text('level_settings')}</h3> : null}
      <div className="ff-rules">
        <NumberField
          label={text('duration_seconds')}
          min={10}
          max={600}
          value={level.duration_seconds}
          onChange={(duration_seconds) => onCommit({ ...level, duration_seconds })}
        />
        <NumberField
          label={text('speed_pixels_second')}
          min={16}
          max={160}
          value={level.speed_pixels_per_second}
          onChange={(speed_pixels_per_second) => onCommit({ ...level, speed_pixels_per_second })}
        />
      </div>
      <div className="ff-targets">
        {level.thresholds.map((value, index) => (
          <NumberField
            key={index}
            label={index + 1 + '★ ' + text('fish_required')}
            min={1}
            max={level.fish.length}
            value={value}
            onChange={(value) => {
              const next = cloneLevel(level);
              next.thresholds[index] = value;
              onCommit(next);
            }}
          />
        ))}
      </div>
      <button
        type="button"
        disabled={!level.fish.length}
        onClick={() => {
          const available = Math.max(
            1,
            Math.min(
              level.fish.length,
              level.bowls.reduce((sum, item) => sum + item.capacity, 0),
            ),
          );
          onCommit({
            ...level,
            thresholds: [Math.ceil(available * 0.5), Math.ceil(available * 0.8), available],
          });
        }}
      >
        {text('set_stars')}
      </button>
      {level.bowls.length === 1 && level.bowls[0].capacity === level.fish.length ? (
        <p className="muted">{text('auto_bowl')}</p>
      ) : null}
    </section>
  );
}

function LevelDraftEditor({
  initial,
  onRefresh,
  refreshFailed,
  onSaved,
  onDirty,
  onDeleted,
}: {
  initial: LevelRecord | null;
  onRefresh(): void;
  refreshFailed: boolean;
  onSaved(record: LevelRecord): void;
  onDirty(dirty: boolean): void;
  onDeleted(): void;
}) {
  const text = useFatFishText(),
    client = useQueryClient();
  const activityText = useActivityText();
  const [trial, setTrial] = useState<DraftRun | null>(null);
  const baseline = initial?.draft ?? blankLevel();
  const history = useHistory({
    level: baseline,
    title: initial?.title ?? '',
    description: initial?.description ?? '',
    requiredPlacement: 0,
  });
  const { level, title, description, requiredPlacement } = history.state.present;
  const visualLevel = useMemo(() => laidOutLevel(level), [level]);
  const lastField = useRef<'title' | 'description' | null>(null);
  const editText = (key: 'title' | 'description', value: string) => {
    const next = { ...history.state.present, [key]: value };
    // Keep native text undo within the field. Board undo treats one edit as a unit.
    if (lastField.current === key) history.replace(next);
    else history.commit(next);
    lastField.current = key;
    setNotice('');
  };
  const [levelID, setLevelID] = useState(initial?.id ?? null);
  const [revision, setRevision] = useState(initial?.revision),
    [choice, setSelected] = useState<Selection | null>(null);
  const selected =
    choice && level[choice.kind].some((item) => item.id === choice.id) ? choice : null;
  const detailPanel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (detailPanel.current) detailPanel.current.scrollTop = 0;
  }, [selected?.kind, selected?.id]);
  const [canvasPending, setCanvasPending] = useState(false),
    [inspectorPending, setInspectorPending] = useState(false);
  const geometryPending = canvasPending || inspectorPending;
  const [grid, setGrid] = useState(true),
    [pick, setPick] = useState<Stamp | null>(null),
    [armed, setArmed] = useState(false),
    [fishCount, setFishCount] = useState(1),
    [fishHeading, setFishHeading] = useState(0);
  const canvas = useRef<LevelCanvasHandle>(null),
    titleInput = useRef<HTMLInputElement>(null),
    fileInput = useRef<HTMLInputElement>(null);
  const [showExamples, setShowExamples] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const results = useRef<HTMLDivElement>(null);
  const board = useRef<HTMLDivElement>(null);
  const revealResults = () =>
    requestAnimationFrame(() => {
      const panel = results.current;
      panel?.focus({ preventScroll: true });
      panel?.scrollIntoView?.({ block: 'start' });
    });
  const [notice, setNotice] = useState('');
  const [error, setError] = useState<unknown>(null),
    [serverValidation, setServerValidation] = useState<VersionRecord | null>(null);
  const [copying, setCopying] = useState(false);
  const [savedSnapshot, setSavedSnapshot] = useState<LevelTextAndBoard>(() => ({
    title: initial?.title ?? '',
    description: initial?.description ?? '',
    level: baseline,
  }));
  const dirty = useMemo(
    () =>
      savedSnapshot.title !== title ||
      savedSnapshot.description !== description ||
      replaceEqualDeep(savedSnapshot.level, level) !== savedSnapshot.level,
    [savedSnapshot, title, description, level],
  );
  const newer =
    initial?.id === levelID &&
    initial.draft &&
    revision &&
    BigInt(initial.revision) > BigInt(revision)
      ? { title: initial.title, description: initial.description, level: initial.draft }
      : null;
  const readAfterConflict = (cause: unknown) => {
    if (levelID && cause instanceof ApiError && cause.status === 409)
      void client.invalidateQueries({ queryKey: ['fatfish', 'level', levelID], exact: true });
  };
  const rememberSaved = (record: LevelRecord, captured: LevelInput) => {
    setLevelID(record.id);
    setRevision(record.revision);
    setSavedSnapshot({
      title: captured.title,
      description: captured.description,
      level: captured.draft,
    });
    client.setQueryData<LevelRecord>(['fatfish', 'level', record.id], (current) =>
      current && BigInt(current.revision) > BigInt(record.revision)
        ? current
        : { ...record, draft: captured.draft },
    );
    onSaved(record);
  };
  const ready = useMemo(
    () => readiness(level, title, description, requiredPlacement, geometryPending),
    [level, title, description, requiredPlacement, geometryPending],
  );
  const save = useRetainedOperation(
    (request: { id: string | null; input: LevelInput }, key) =>
      saveLevel(request.id, request.input, key),
    () => client.invalidateQueries({ queryKey: ['fatfish', 'levels'] }),
    ['admin', 'fatfish'],
  );
  const publish = useRetainedOperation(
    (request: { id: string; revision: string }, key) =>
      publishVersion(request.id, request.revision, key),
    () => client.invalidateQueries({ queryKey: ['fatfish', 'versions'] }),
    ['admin', 'fatfish'],
  );
  const deletion = useRetainedOperation(
    (request: { id: string; revision: string }, key) =>
      deleteLevel(request.id, request.revision, key),
    () => client.invalidateQueries({ queryKey: ['fatfish', 'levels'] }),
    ['admin', 'fatfish'],
  );
  const confirmDeletion = useWorkspaceConfirm({
    title: text('delete_level'),
    confirmLabel: text('delete_level'),
    danger: true,
  });
  const playtest = useRef<PlaytestWorkspace>(null);
  const intent = useRef<PlaytestDraft | null>(null);
  const play = useRetainedOperation(
    async (
      variables: { id: string | null; input: LevelInput; validateKey: string },
      _key,
      context,
    ) => {
      const request = intent.current;
      if (!request || request.validateKey !== variables.validateKey)
        throw new Error('The draft operation has closed.');
      const version = await request.run(
        (record, captured) =>
          context.commit(() => {
            rememberSaved(record, captured);
            void client.invalidateQueries({ queryKey: ['fatfish', 'levels'] });
          }),
        context.assertCurrent,
      );
      context.assertCurrent();
      void client.invalidateQueries({ queryKey: ['fatfish', 'versions', version.level_id] });
      await playtest.current?.prepare({
        ...version,
        content: version.content ?? request.input.draft,
        title: request.input.title,
        hint: request.input.description,
      });
      context.assertCurrent();
      return version;
    },
    () => undefined,
    ['admin', 'fatfish'],
    {
      clearSecrets: () => {
        intent.current = null;
        playtest.current?.reset();
      },
    },
  );
  const playThisLevel = async () => {
    if (play.isPending || (!intent.current && (!ready.ready || newer || refreshFailed))) return;
    setError(null);
    intent.current ??= new PlaytestDraft(levelID, {
      title,
      description,
      draft: level,
      ...(revision ? { expected_revision: revision } : {}),
    });
    try {
      await play.mutateAsync({
        id: intent.current.id,
        input: intent.current.input,
        validateKey: intent.current.validateKey,
      });
      intent.current = null;
      revealResults();
    } catch (cause) {
      if (!responseOutcomeUnknown(cause)) intent.current = null;
      readAfterConflict(cause);
      setError(cause);
    }
  };
  const playUncertain = play.isError && responseOutcomeUnknown(play.error);
  const deleteUncertain = deletion.isError && responseOutcomeUnknown(deletion.error);
  const uncertain = save.isError && responseOutcomeUnknown(save.error);
  const editingLocked =
    play.isPending || save.isPending || uncertain || deletion.isPending || deleteUncertain;
  const { mayReplace, dialog: leaveDialog } = useDraftGuard(
    dirty || editingLocked || playUncertain || geometryPending,
  );
  useEffect(
    () => onDirty(dirty || editingLocked || playUncertain || geometryPending),
    [dirty, editingLocked, playUncertain, geometryPending, onDirty],
  );
  const commit = (next: Level) => {
    if (editingLocked) return;
    canvas.current?.cancelGesture();
    lastField.current = null;
    history.commit({ ...history.state.present, level: next });
    setServerValidation(null);
    setNotice('');
    setError(null);
  };
  const [geometryGeneration, setGeometryGeneration] = useState(0);
  const [boardID, setBoardID] = useState(0);
  const clearGeometry = (replace = false) => {
    lastField.current = null;
    canvas.current?.cancelGesture();
    if (replace) {
      setBoardID((n) => n + 1);
      setPick(null);
    }
    setGeometryGeneration((value) => value + 1);
    setCanvasPending(false);
    setInspectorPending(false);
  };
  const undo = () => {
    if (!editingLocked) {
      clearGeometry();
      history.undo();
      setServerValidation(null);
      setNotice('');
      setError(null);
    }
  };
  const redo = () => {
    if (!editingLocked) {
      clearGeometry();
      history.redo();
      setServerValidation(null);
      setNotice('');
      setError(null);
    }
  };
  const removeSelected = () => {
    if (selected) {
      const next = removeObject(level, selected);
      commit(next);
      if (
        selected.kind === 'fish' &&
        next.fish.length &&
        (next.bowls.some((b, i) => b.capacity !== level.bowls[i].capacity) ||
          next.thresholds.some((n, i) => n !== level.thresholds[i]))
      )
        setNotice(text('adjusted_targets'));
      setSelected(null);
      setInspectorPending(false);
    }
  };
  const selectAdded = (next: { level: Level; selection: Selection }) => {
    commit(next.level);
    setSelected(next.selection);
    setPick(null);
    setInspectorPending(false);
    requestAnimationFrame(() => canvas.current?.locate(next.selection));
  };
  const copySelected = () => {
    if (!selected || geometryPending || editingLocked) return;
    const next = duplicate(level, selected);
    if (next) selectAdded(next);
  };
  const rotate = (turn = 1024) => {
    if (!selected || geometryPending || editingLocked) return;
    commit(transformItem(level, selected, { turn }));
  };
  const linkPartner = () => {
    if (
      !selected ||
      (selected.kind !== 'gates' && selected.kind !== 'switches') ||
      editingLocked ||
      geometryPending
    )
      return;
    const kind = selected.kind === 'gates' ? 'switches' : 'gates';
    if (level[kind].length >= limits[kind]) return;
    const pair = addObject(level, kind);
    const gate = pair.level.gates.find(
      (g) => g.id === (kind === 'gates' ? pair.selection.id : selected.id),
    )!;
    gate.switch_ids = [
      ...(gate.switch_ids ?? []),
      kind === 'switches' ? pair.selection.id : selected.id,
    ];
    const center = selectionCenter(visualLevel, selected);
    const step = center.x < unit(240) ? 96 : -96;
    selectAdded({
      ...pair,
      level: nearestPlacement(pair.level, pair.selection, {
        x: snap(center.x + unit(step), grid),
        y: snap(center.y, grid),
      }),
    });
  };
  const place = (plan: Plan) => {
    const next = materialize(level, plan, fishHeading);
    if (!next) return;
    if (
      plan.stamp.kind === 'fish' &&
      pick?.kind === 'fish' &&
      next.level.fish.length < limits.fish
    ) {
      commit(next.level);
      setSelected(next.selection);
    } else {
      commit(next.level);
      setSelected(next.selection);
      setPick(null);
      setInspectorPending(false);
    }
  };
  const adopt = (next: LevelTextAndBoard, merged: boolean) => {
    if (!initial || !newer || editingLocked || playUncertain || geometryPending) return;
    clearGeometry(true);
    setSelected(null);
    setSavedSnapshot(newer);
    setRevision(initial.revision);
    history.commit({
      ...next,
      requiredPlacement: merged && next.level === level ? requiredPlacement : 0,
    });
    setError(null);
    setServerValidation(null);
    setNotice(text(merged ? 'level_merged' : 'level_loaded'));
  };
  const submit = async (newTitle?: string) => {
    if (save.isPending || playUncertain) return;
    const copy = newTitle !== undefined;
    if (!uncertain && ((!ready.ready && !copy) || (newer && !copy))) return;
    setError(null);
    const request =
      uncertain && save.variables
        ? save.variables
        : {
            id: copy ? null : levelID,
            input: {
              title: newTitle ?? title,
              description,
              draft: level,
              ...(!copy && revision ? { expected_revision: revision } : {}),
            },
          };
    try {
      const result = await save.mutateAsync(request);
      const copied = levelID !== null && request.id === null;
      if (copied) {
        lastField.current = null;
        history.commit({ ...history.state.present, title: request.input.title });
      }
      rememberSaved(result, request.input);
      setNotice(copied ? text('copy_saved', { name: request.input.title }) : text('draft_saved'));
    } catch (cause) {
      setError(cause);
      if (request.id) readAfterConflict(cause);
    }
  };
  const validation = useRetainedOperation(
    (draft: Level, key) => validateLevelOnServer(draft, key),
    () => undefined,
    ['admin', 'fatfish'],
  );
  const currentLevel = useRef(level);
  useLayoutEffect(() => {
    currentLevel.current = level;
  }, [level]);
  const validate = async () => {
    if (!ready.ready) return;
    setError(null);
    setServerValidation(null);
    try {
      const result = await validation.mutateAsync(level);
      if (currentLevel.current === level) setServerValidation(result);
    } catch (cause) {
      if (currentLevel.current === level) setError(cause);
    }
  };
  const publishCurrent = async () => {
    if (
      !levelID ||
      !revision ||
      newer ||
      playUncertain ||
      dirty ||
      !ready.ready ||
      publish.isPending ||
      editingLocked
    )
      return;
    setError(null);
    try {
      const value = await publish.mutateAsync({ id: levelID, revision });
      setNotice(`${text('version_published')}: ${value.version_number}`);
    } catch (cause) {
      readAfterConflict(cause);
      setError(cause);
    }
  };
  const deleteCurrent = async () => {
    if (
      !initial?.id ||
      !revision ||
      deletion.isPending ||
      save.isPending ||
      uncertain ||
      publish.isPending
    )
      return;
    if (!deleteUncertain && !(await confirmDeletion.confirm(text('delete_level_body')))) return;
    setError(null);
    try {
      await deletion.mutateAsync(
        deleteUncertain && deletion.variables ? deletion.variables : { id: initial.id, revision },
      );
      client.removeQueries({ queryKey: ['fatfish', 'level', initial.id], exact: true });
      onDirty(false);
      onDeleted();
    } catch (cause) {
      readAfterConflict(cause);
      setError(cause);
    }
  };
  const {
    importFile,
    exportFile,
    message: fileMessage,
    dismiss: dismissFile,
  } = useLevelFiles({
    snapshot: history.state.present,
    revision,
    busy: editingLocked || geometryPending || playUncertain,
    mayReplace,
    onImport: (converted) => {
      clearGeometry(true);
      setError(null);
      setSelected(null);
      history.commit({
        level: converted.level,
        title: converted.title,
        description: converted.description,
        requiredPlacement: converted.pendingFishCount,
      });
      setNotice(
        text(
          converted.pendingFishCount ? 'file_converted' : 'imported_revalidate_before_publishing',
        ),
      );
      setServerValidation(null);
    },
  });
  const selectError = (raw: string, target: Selection | null) => {
    const selection = target ?? issueSelection(raw, level, selected);
    if (selection) {
      setSelected(selection);
      canvas.current?.locate(selection);
    } else {
      setSelected(null);
      setInspectorPending(false);
      requestAnimationFrame(() =>
        document.getElementById('fatfish-level-settings')?.scrollIntoView({ block: 'nearest' }),
      );
    }
  };
  const add = (stamp: Stamp) => {
    const { kind, resourceKey } = stamp;
    if (kind === 'fish' || armed) {
      canvas.current?.cancelGesture();
      setPick((value) =>
        value?.kind === kind && value?.resourceKey === resourceKey ? null : stamp,
      );
      requestAnimationFrame(() => canvas.current?.focus());
      return;
    }
    const next = addObject(level, kind, resourceKey);
    selectAdded({
      ...next,
      level: nearestPlacement(
        next.level,
        next.selection,
        canvas.current?.center() ?? { x: unit(240), y: unit(280) },
      ),
    });
  };
  const pendingAction =
    play.isPending ||
    save.isPending ||
    publish.isPending ||
    validation.isPending ||
    deletion.isPending;
  const saveDisabled =
    pendingAction ||
    deleteUncertain ||
    playUncertain ||
    (uncertain ? !save.variables : !ready.ready || !!newer || refreshFailed);
  const canCopy =
    !!levelID &&
    !pendingAction &&
    !editingLocked &&
    !playUncertain &&
    !geometryPending &&
    !ready.issues.length &&
    !ready.missingFish &&
    utf8Bytes(description) <= 4096;
  const trialDisabled = !!(
    ready.issues.length ||
    ready.pending ||
    ready.missingFish ||
    pendingAction
  );
  const startTrial = () => {
    try {
      setTrial(new DraftRun(level));
    } catch (cause) {
      setError(cause);
    }
  };
  const playDisabled =
    pendingAction ||
    editingLocked ||
    (!playUncertain && (!ready.ready || !!newer || refreshFailed));
  const publishDisabled =
    !!newer ||
    refreshFailed ||
    playUncertain ||
    !ready.ready ||
    !levelID ||
    dirty ||
    pendingAction ||
    editingLocked;
  const issueSummary = [
    ...(ready.missingTitle ? [text('missing_title')] : []),
    ...(ready.textTooLong
      ? [text('title_is_limited_to_128_utf_8_bytes_description_to_4096_bytes')]
      : []),
    ...(ready.missingFish
      ? [text('missing_fish', { placed: level.fish.length, required: requiredPlacement })]
      : []),
    ...(ready.pending ? [text('pending_geometry')] : []),
    ...ready.issues.map((issue) => describeIssue(issue.raw, text)),
    ...(pendingAction ? [text('busy_action')] : []),
  ].join(' · ');
  const fileItems = [
    {
      label: text('import_json_convert_v0_6'),
      disabled: editingLocked,
      onSelect: () => fileInput.current?.click(),
    },
    {
      label: text('export_draft'),
      disabled:
        editingLocked || geometryPending || ready.issues.length > 0 || ready.missingFish > 0,
      onSelect: () => exportFile({ title, description, draft: level }),
    },
    {
      label: text('example_level'),
      disabled: editingLocked,
      onSelect: () => setShowExamples((value) => !value),
    },
    {
      label: text('validate_on_server'),
      disabled: !ready.ready || pendingAction || editingLocked,
      title: issueSummary,
      onSelect: () => void validate(),
    },
    ...(initial?.id
      ? [
          {
            label: text('copy_level'),
            disabled: !canCopy,
            onSelect: () => setCopying(true),
          },
          {
            label: deleteUncertain ? text('retry_same_deletion') : text('delete_level'),
            danger: true,
            disabled:
              save.isPending ||
              uncertain ||
              publish.isPending ||
              play.isPending ||
              playUncertain ||
              deletion.isPending ||
              (!deleteUncertain && (!!newer || refreshFailed)),
            onSelect: () => void deleteCurrent(),
          },
        ]
      : []),
  ];

  return (
    <StudioFrame expanded={expanded} onExpanded={setExpanded}>
      {leaveDialog}
      {confirmDeletion.dialog}
      <section className="fatfish-toolbar">
        <div className="fatfish-editor-heading" ref={board}>
          <div className="ff-draft-heading">
            <h2>{initial ? text('edit_level_draft') : text('new_level_draft')}</h2>
            <span data-dirty={dirty || geometryPending}>
              {dirty || geometryPending
                ? text('studio_pending')
                : levelID
                  ? text('studio_saved')
                  : text('studio_ready')}
            </span>
          </div>
          <button
            className="ff-examples-open"
            type="button"
            aria-expanded={showExamples}
            disabled={editingLocked}
            onClick={() => setShowExamples((value) => !value)}
          >
            <EditorIcon name="examples" />
            {text('studios_examples')}
          </button>
          <MoreMenu label={text('file_menu')} trigger={text('file_menu')} items={fileItems} />
          <button
            className="ff-expand"
            type="button"
            aria-label={expanded ? text('studio_leave') : text('studio_enter')}
            title={expanded ? text('studio_leave') : text('studio_enter')}
            onClick={() => setExpanded(!expanded)}
          >
            <EditorIcon name={expanded ? 'close' : 'open'} />
            <span>{expanded ? text('studio_leave') : text('studio_enter')}</span>
          </button>
        </div>
        {level.engine_version !== ENGINE_VERSION && (
          <div>
            <p>{text('legacy_rules_notice')}</p>
            <button
              type="button"
              disabled={editingLocked}
              onClick={() => commit(convertToCurrentDraft(level))}
            >
              {text('convert_to_new_draft')}
            </button>
            <p>{text('conversion_keeps_the_layout_speed_and_other_settings')}</p>
          </div>
        )}
        <div className="ff-meta" inert={editingLocked}>
          <Field label={text('title')}>
            {(props) => (
              <input
                {...props}
                ref={titleInput}
                value={title}
                maxLength={128}
                onChange={(event) => editText('title', event.target.value)}
                onBlur={() => {
                  lastField.current = null;
                }}
              />
            )}
          </Field>
          <Field size="long" label={text('description')}>
            {(props) => (
              <textarea
                {...props}
                rows={1}
                value={description}
                maxLength={4096}
                onChange={(event) => editText('description', event.target.value)}
                onBlur={() => {
                  lastField.current = null;
                }}
              />
            )}
          </Field>
        </div>
        <input
          ref={fileInput}
          hidden
          type="file"
          aria-label={text('import_json_convert_v0_6')}
          accept=".json,application/json"
          disabled={editingLocked}
          onChange={(event) => {
            void importFile(event.target.files?.[0]);
            event.target.value = '';
          }}
        />
        {showExamples && (
          <div inert={editingLocked}>
            <p className="muted ff-example-help">{text('import_help')}</p>
            <ExamplePicker
              onImport={async (example) => {
                if (!(await mayReplace(text('discard_unsaved_draft_and_load_example')))) return;
                clearGeometry(true);
                history.commit({
                  level: example.level,
                  title: example.title,
                  description: example.description,
                  requiredPlacement: 0,
                });
                setSelected(null);
                setShowExamples(false);
                setServerValidation(null);
                setNotice(
                  text('example_loaded_into_the_draft_validate_and_playtest_before_publishing'),
                );
              }}
            />
          </div>
        )}
        {serverValidation && (
          <Fold plain title={text('server_validation_passed_content_hash')}>
            <code>{serverValidation.content_hash}</code>
          </Fold>
        )}
        {notice && (
          <p className="ff-studio-notice" role="status">
            {notice}
          </p>
        )}
        {fileMessage ? (
          <div role="status" className="ff-studio-notice fatfish-actions">
            <span>{fileMessage}</span>
            <button type="button" onClick={dismissFile} aria-label={activityText('fish.close')}>
              <EditorIcon name="close" />
            </button>
          </div>
        ) : null}
        {error && !(newer && error instanceof ApiError && error.status === 409) ? (
          <ErrorState error={error} />
        ) : null}
        {uncertain && (
          <p role="status">
            {text('save_outcome_unknown_retry_the_same_request_do_not_overwrite_with_new_')}
          </p>
        )}
        {deleteUncertain && (
          <p role="status">{text('deletion_outcome_unknown_retry_the_same_deletion')}</p>
        )}
      </section>
      <div className="fatfish-editor-body">
        <ObjectPalette
          canvas={canvas}
          level={level}
          armed={armed}
          pick={pick}
          onPick={add}
          onArm={(v) => {
            setArmed(v);
            setPick(null);
          }}
          count={fishCount}
          heading={fishHeading}
          onCount={setFishCount}
          onHeading={setFishHeading}
          disabled={editingLocked || geometryPending}
        />
        <div className="ff-editor-map" inert={editingLocked}>
          <LevelCanvas
            ref={canvas}
            key={boardID}
            level={visualLevel}
            selected={selected}
            grid={grid}
            onGridChange={setGrid}
            onSelect={(selection) => {
              setSelected(selection);
              setInspectorPending(false);
            }}
            onCommit={commit}
            onPendingChange={setCanvasPending}
            fishHeading={fishHeading}
            pick={pick}
            fishCount={fishCount}
            onPlace={place}
            onCancelPlacement={() => setPick(null)}
            onDelete={removeSelected}
            onDuplicate={copySelected}
            onRotate={rotate}
            onUndo={undo}
            onRedo={redo}
            canUndo={!!history.state.past.length}
            canRedo={!!history.state.future.length}
          />
        </div>
        <div
          ref={detailPanel}
          className="ff-editor-detail"
          inert={editingLocked}
          role="region"
          aria-label={text('inspector_label')}
        >
          <div className="ff-selection-actions">
            <WrappingSelect
              aria-label={text('object_list')}
              value={String(selected?.id ?? '')}
              onChange={(event) => {
                const id = Number(event.target.value);
                const kind = (Object.keys(objectLabels) as ObjectKind[]).find((kind) =>
                  level[kind].some((entry) => entry.id === id),
                );
                canvas.current?.cancelGesture();
                setInspectorPending(false);
                setPick(null);
                setSelected(kind ? { kind, id } : null);
                if (kind) canvas.current?.locate({ kind, id });
              }}
              options={[
                { value: '', label: text('object_none') },
                ...(Object.keys(objectLabels) as ObjectKind[])
                  .filter((kind) => level[kind].length)
                  .map((kind) => ({
                    label: text(objectLabels[kind]),
                    options: level[kind].map((item) => ({
                      value: String(item.id),
                      label:
                        '#' +
                        item.id +
                        ' · ' +
                        ('resource_key' in item
                          ? text(toolCopy[item.resource_key])
                          : text(objectLabels[kind])),
                    })),
                  })),
              ]}
            />
            {selected && (
              <>
                <button
                  type="button"
                  disabled={geometryPending || level[selected.kind].length >= limits[selected.kind]}
                  onClick={copySelected}
                >
                  <EditorIcon name="duplicate" />
                  {text('duplicate_item')}
                </button>
                <button
                  type="button"
                  disabled={geometryPending}
                  title={text('rotate_ccw')}
                  aria-label={text('rotate_ccw')}
                  onClick={() => rotate(-1024)}
                >
                  ↶
                </button>
                <button
                  type="button"
                  disabled={geometryPending}
                  title={text('rotate_cw')}
                  aria-label={text('rotate_cw')}
                  onClick={() => rotate(1024)}
                >
                  ↷
                </button>
              </>
            )}
          </div>
          {selected ? (
            <>
              <ShapeInspector
                key={geometryGeneration + ':' + selected.kind + ':' + selected.id}
                level={visualLevel}
                selected={selected}
                commit={commit}
                onDelete={removeSelected}
                onLink={
                  (selected.kind === 'switches' && level.gates.length < limits.gates) ||
                  (selected.kind === 'gates' && level.switches.length < limits.switches)
                    ? linkPartner
                    : undefined
                }
                onPendingChange={setInspectorPending}
              />
              <div className="fatfish-settings-fold">
                <Fold plain title={text('level_settings')}>
                  <LevelSettingsSection level={level} showHeading={false} onCommit={commit} />
                </Fold>
              </div>
            </>
          ) : (
            <LevelSettingsSection level={level} showHeading onCommit={commit} />
          )}
        </div>
      </div>
      {copying ? (
        <CopyLevelDialog
          title={title}
          onCancel={() => setCopying(false)}
          onSave={(name) => {
            setCopying(false);
            if (canCopy) void submit(name);
          }}
        />
      ) : null}
      {playUncertain ? <p role="status">{text('level_pending_play')}</p> : null}
      {refreshFailed ? (
        <div className="ff-level-review">
          <p role="alert">{text('level_read_error')}</p>
          <div className="fatfish-actions">
            <button type="button" onClick={onRefresh}>
              {text('refresh_draft')}
            </button>
            {levelID && !newer ? (
              <button type="button" disabled={!canCopy} onClick={() => setCopying(true)}>
                {text('copy_level')}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
      {newer && !uncertain && !deleteUncertain && !playUncertain ? (
        <LevelReview
          base={savedSnapshot}
          mine={{ title, description, level }}
          latest={newer}
          dirty={dirty}
          locked={pendingAction || geometryPending || refreshFailed}
          canCopy={canCopy}
          onCopy={() => setCopying(true)}
          onUse={adopt}
        />
      ) : null}
      <div className="fatfish-bottom-bar">
        <div
          id="fatfish-readiness"
          className="fatfish-readiness"
          role="status"
          aria-label={text('readiness_label')}
        >
          {ready.ready &&
          !pendingAction &&
          !newer &&
          !refreshFailed &&
          !playUncertain &&
          !uncertain &&
          !deleteUncertain ? (
            <strong>{text('ready_to_play')}</strong>
          ) : (
            <>
              {ready.missingTitle && (
                <button type="button" onClick={() => titleInput.current?.focus()}>
                  {text('missing_title')}
                </button>
              )}
              {ready.textTooLong && (
                <button type="button" onClick={() => titleInput.current?.focus()}>
                  {text('title_is_limited_to_128_utf_8_bytes_description_to_4096_bytes')}
                </button>
              )}
              {ready.missingFish > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setPick({ kind: 'fish' });
                    canvas.current?.locate({ kind: 'fish', id: level.fish[0]?.id ?? 0 });
                  }}
                >
                  {text('missing_fish', { placed: level.fish.length, required: requiredPlacement })}
                </button>
              )}
              {ready.pending && <span>{text('pending_geometry')}</span>}
              {ready.issues.map((issue, index) => (
                <div key={index}>
                  <button type="button" onClick={() => selectError(issue.raw, issue.selection)}>
                    {issue.selection
                      ? text(objectLabels[issue.selection.kind]) + ' #' + issue.selection.id + ': '
                      : ''}
                    {describeIssue(issue.raw, text)}
                  </button>
                  <Fold plain lazy={false} title={text('technical_details')}>
                    {issue.raw}
                  </Fold>
                </div>
              ))}
              {pendingAction && <span>{text('busy_action')}</span>}
            </>
          )}
        </div>
        <div className="fatfish-bottom-actions">
          <button
            type="button"
            className="fatfish-primary"
            disabled={saveDisabled}
            title={saveDisabled ? issueSummary : undefined}
            aria-describedby="fatfish-readiness"
            onClick={() => void submit()}
          >
            <EditorIcon name="save" />
            {uncertain ? text('retry_same_save') : text('save_draft')}
          </button>
          <button
            type="button"
            disabled={trialDisabled}
            aria-describedby="fatfish-readiness"
            title={trialDisabled ? issueSummary : activityText('fish.localOnly')}
            onClick={startTrial}
          >
            <EditorIcon name="trial" />
            {activityText('fish.local')}
          </button>
          <button
            type="button"
            disabled={playDisabled}
            title={playDisabled ? issueSummary : undefined}
            aria-describedby="fatfish-readiness"
            onClick={() => void playThisLevel()}
          >
            <EditorIcon name="verify" />
            {play.isError && responseOutcomeUnknown(play.error)
              ? text('continue_preparing_this_playtest')
              : text('playtest_this_level')}
          </button>
          <button
            type="button"
            disabled={publishDisabled}
            title={dirty || !levelID ? text('save_before_publish') : issueSummary}
            aria-describedby="fatfish-readiness"
            onClick={() => void publishCurrent()}
          >
            <EditorIcon name="publish" />
            {text('publish_immutable_version_from_saved_draft')}
          </button>
        </div>
      </div>
      <div className="ff-board-links">
        <Fold plain title={text('shortcuts')}>
          <p>{text('editor_shortcuts')}</p>
          <p>
            {text('resize_hint')} {text('rotate_hint')}
          </p>
        </Fold>
        <p>{text('trial_available')}</p>
        <button type="button" onClick={revealResults}>
          <EditorIcon name="layers" />
          {text('open_results')}
        </button>
      </div>
      {trial ? (
        <LevelTrial
          initial={trial}
          title={title}
          description={description}
          onClose={() => setTrial(null)}
        />
      ) : null}
      <div className="ff-results" ref={results} tabIndex={-1}>
        <PlaytestPane ref={playtest} />
        {levelID ? (
          <div inert={editingLocked || playUncertain}>
            <VersionShelf
              key={levelID}
              levelID={levelID}
              onPlay={(version) => {
                const matched =
                  !ready.issues.length &&
                  !ready.pending &&
                  contentHash(level) === version.content_hash;
                void playtest.current
                  ?.prepare({ ...version, title, hint: matched ? description : undefined })
                  .then(revealResults)
                  .catch(setError);
              }}
            />
          </div>
        ) : null}
        <button
          type="button"
          className="ff-return"
          onClick={() => {
            board.current?.scrollIntoView?.({ block: 'start' });
            titleInput.current?.focus({ preventScroll: true });
          }}
        >
          <EditorIcon name="up" />
          {text('board_label')}
        </button>
      </div>
    </StudioFrame>
  );
}

export function LevelManager() {
  const text = useFatFishText();
  const [page, setPage] = useState(1),
    [selectedID, setSelectedID] = useState<string | null>(null),
    [generation, setGeneration] = useState(0);
  const list = useQuery({ queryKey: ['fatfish', 'levels', page], queryFn: () => listLevels(page) });
  const detail = useQuery({
    queryKey: ['fatfish', 'level', selectedID],
    queryFn: async () => {
      const record = await getLevel(selectedID!);
      if (!record.draft) throw new Error('The level is missing its draft.');
      return { ...record, draft: normalizeLevel(record.draft) };
    },
    enabled: !!selectedID,
  });
  const [draftDirty, setDraftDirty] = useState(false);
  // The editor owns its browser/SPA guard; this extra confirmation covers directory changes without routing.
  const switching = useWorkspaceConfirm();
  const switchTo = async (id: string | null) => {
    if (draftDirty && !(await switching.confirm(text('discard_unsaved_draft')))) return;
    setSelectedID(id);
    setGeneration((value) => value + 1);
    setDraftDirty(false);
  };
  return (
    <div className="fatfish-manager">
      {switching.dialog}
      <aside className="fatfish-directory ff-level-directory">
        <h2>{text('level_directory')}</h2>
        <button type="button" onClick={() => switchTo(null)}>
          {text('new_level')}
        </button>
        {list.isPending ? (
          <LoadingState />
        ) : list.error ? (
          <ErrorState error={list.error} onRetry={() => void list.refetch()} />
        ) : (
          <>
            <ul>
              {list.data?.items.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    title={item.title}
                    aria-current={selectedID === item.id ? 'page' : undefined}
                    onClick={() => switchTo(item.id)}
                  >
                    {item.title}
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
      {selectedID && detail.isPending ? (
        <LoadingState />
      ) : selectedID && !detail.data && detail.error ? (
        <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
      ) : (
        <LevelDraftEditor
          key={generation}
          refreshFailed={!!selectedID && !!detail.error}
          onRefresh={() => void detail.refetch()}
          initial={selectedID ? (detail.data ?? null) : null}
          onDirty={setDraftDirty}
          onSaved={(item) => {
            setSelectedID(item.id);
          }}
          onDeleted={() => {
            setSelectedID(null);
            setGeneration((value) => value + 1);
            setDraftDirty(false);
            setPage(1);
          }}
        />
      )}
    </div>
  );
}
