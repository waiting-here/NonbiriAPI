import { useEffect, useMemo, useState } from 'react';
import { Affix, Button, Field, Fields, FormActions, Note, Toggle } from '@shared/components/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ErrorState, LoadingState } from '@shared/components/States';
import { useFatFishText } from './copy';
import { responseOutcomeUnknown } from '@shared/operations/api';
import { useRetainedOperation } from '@shared/operations/useRetainedOperation';
import {
  getNode,
  saveNode,
  type Amounts,
  type Condition,
  type GraphLayout,
  type NodeInput,
  type NodeRecord,
  type PeriodRecord,
} from './api';
import { ConditionEditor } from './conditions';
import { validateCondition } from './conditionRules';
import { utf8Bytes } from './draft';
import {
  creditAmounts,
  creditInput,
  mergeNodeDraft,
  nodeDraft,
  wholeNumber,
  type NodeDraft,
} from './nodeDraft';
import { nextPosition, crowded, layoutKey, positioned } from './nodePositions';
import { VersionPicker } from './VersionPicker';

interface Props {
  period: PeriodRecord;
  conditionValue?: Condition;
  onCondition?(value: Condition): void;
  onSaved(node: NodeRecord): void;
  onDirty(dirty: boolean): void;
  onBusy?(busy: boolean): void;
  periodStale?: boolean;
  savedRevision?: string;
  backToMap?(): void;
}

export function NodeEditor({ nodeID, ...props }: Props & { nodeID: string | null }) {
  const { period } = props;
  const detail = useQuery({
    queryKey: ['fatfish', 'node', period.id, nodeID],
    queryFn: () => getNode(period.id, nodeID!),
    enabled: !!nodeID,
  });
  // A period refresh already includes full node revisions, including all amounts.
  const entry = period.nodes?.find((node) => node.id === nodeID);
  const complete = entry?.amounts && entry.condition ? entry : null;
  const latest =
    complete && (!detail.data || BigInt(complete.revision) > BigInt(detail.data.revision))
      ? complete
      : detail.data;
  if (nodeID && !latest && detail.isPending) return <LoadingState />;
  return (
    <>
      {detail.error ? (
        <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
      ) : null}
      {!nodeID || latest ? (
        <NodeForm key={period.id + '-' + (nodeID ?? 'new')} {...props} initial={latest ?? null} />
      ) : null}
    </>
  );
}
function ChangedFields({ base, latest }: { base: NodeDraft; latest: NodeDraft }) {
  const text = useFatFishText();
  const entries: Array<[string, string]> = [];
  const change = (label: string, old: string, next: string) => {
    if (old !== next) entries.push([label, next || '—']);
  };
  change(text('title'), base.title, latest.title);
  change(text('description'), base.description, latest.description);
  change(text('order'), base.order, latest.order);
  if (base.hidden !== latest.hidden)
    entries.push([text('hide_until_eligible'), text(latest.hidden ? 'yes' : 'no_2')]);
  if (base.versionID !== latest.versionID)
    entries.push([text('immutable_version'), text('value_changed')]);
  if (JSON.stringify(base.condition) !== JSON.stringify(latest.condition))
    entries.push([text('condition'), text('value_changed')]);
  for (const name of ['unlock_cost', 'ticket_price', 'first_clear_reward'] as const)
    change(text(name), base.amounts[name], latest.amounts[name]);
  latest.amounts.star_rewards.forEach((reward, index) =>
    change(index + 1 + '★ ' + text('reward'), base.amounts.star_rewards[index], reward),
  );
  return entries.length ? (
    <div className="ff-node-changes">
      <strong>{text('node_latest_values')}</strong>
      <ul>
        {entries.map(([label, value]) => (
          <li key={label}>
            {label} · {value}
          </li>
        ))}
      </ul>
    </div>
  ) : null;
}

function NodeForm({
  period,
  initial,
  conditionValue,
  onCondition,
  onSaved,
  onDirty,
  onBusy,
  periodStale,
  savedRevision,
  backToMap,
}: Props & { initial: NodeRecord | null }) {
  const text = useFatFishText(),
    client = useQueryClient();
  const layout = () => client.getQueryData<GraphLayout>(layoutKey(period.id));
  const [base, setBase] = useState(() => ({
    revision: initial?.revision,
    fields: nodeDraft(initial, period, layout()),
  }));
  const [fields, setFields] = useState(base.fields);
  const [pickerKey, setPickerKey] = useState(0);
  const [review, setReview] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const condition = conditionValue ?? fields.condition;
  const current = { ...fields, condition };
  const { title, description, mapX, mapY, order, versionID, hidden, amounts } = current;
  const update = (patch: Partial<NodeDraft>) => setFields((last) => ({ ...last, ...patch }));
  const dirty = JSON.stringify(current) !== JSON.stringify(base.fields);
  const nodes = useMemo(() => period.nodes ?? [], [period.nodes]);
  const ids = useMemo(() => new Set(nodes.map((node) => node.id)), [nodes]);
  const conditionError = validateCondition(condition, ids);
  const prices = creditAmounts(amounts);
  const textValid = utf8Bytes(title) <= 128 && utf8Bytes(description) <= 4096;
  const coordinates =
    wholeNumber(mapX, -1000000, 1000000) &&
    wholeNumber(mapY, -1000000, 1000000) &&
    wholeNumber(order, 0, 127);
  const valid =
    title.trim().length > 0 &&
    textValid &&
    !!versionID &&
    !conditionError &&
    !!prices &&
    coordinates;

  const save = useRetainedOperation(
    (request: { id: string | null; input: NodeInput }, key) =>
      saveNode(period.id, request.id, request.input, key),
    async (request, cause) => {
      const refresh = [client.invalidateQueries({ queryKey: ['fatfish', 'period', period.id] })];
      if (!request.id) refresh.push(client.invalidateQueries({ queryKey: layoutKey(period.id) }));
      if (cause && request.id)
        refresh.push(
          client.invalidateQueries({ queryKey: ['fatfish', 'node', period.id, request.id] }),
        );
      await Promise.all(refresh);
    },
    ['admin', 'fatfish'],
  );
  const uncertain = save.isError && responseOutcomeUnknown(save.error);
  const busy = save.isPending || uncertain;
  const closed = period.state === 'closed';
  const editingLocked = busy || closed;
  const stale = !!initial && !!base.revision && BigInt(initial.revision) > BigInt(base.revision);
  useEffect(() => onDirty(dirty || busy), [dirty, busy, onDirty]);
  useEffect(() => onBusy?.(busy), [busy, onBusy]);
  const replace = (node: NodeRecord, keep: boolean, notify: boolean) => {
    const latest = nodeDraft(node, period);
    const next = keep ? mergeNodeDraft(base.fields, current, latest) : latest;
    setBase({ revision: node.revision, fields: latest });
    setFields(next);
    setPickerKey(pickerKey + 1);
    setReview(keep);
    setError(null);
    if (notify) onCondition?.(next.condition);
  };
  if (stale && !dirty && !busy && !conditionValue && initial) replace(initial, false, false);
  const submit = async () => {
    if (save.isPending) return;
    let request = uncertain ? save.variables : undefined;
    if (!request) {
      if (!valid || !prices || closed || stale || periodStale) return;
      request = {
        id: initial?.id ?? null,
        input: {
          title,
          description,
          map_x: Number(mapX),
          map_y: Number(mapY),
          order: Number(order),
          version_id: versionID,
          condition,
          hidden_until_eligible: hidden,
          amounts: prices,
          expected_period_revision: period.revision,
          ...(base.revision ? { expected_revision: base.revision } : {}),
        },
      };
    }
    setError(null);
    try {
      const result = await save.mutateAsync(request);
      client.setQueryData<NodeRecord>(['fatfish', 'node', period.id, result.id], (latest) =>
        latest && BigInt(latest.revision) > BigInt(result.revision) ? latest : result,
      );
      replace(result, false, false);
      onSaved(result);
    } catch (cause) {
      setError(cause);
    }
  };
  const setAmount = (name: keyof Omit<Amounts, 'star_rewards'>, value: string) =>
    update({ amounts: { ...amounts, [name]: value } });
  const showSaved = !editingLocked && !dirty && !stale && !review && !error && !periodStale;
  const placed = positioned(nodes, layout());
  const overlap =
    !initial && coordinates && crowded(placed, { map_x: Number(mapX), map_y: Number(mapY) });
  return (
    <section className="fatfish-node-editor">
      <h3>{initial ? text('edit_node') : text('new_node')}</h3>
      {closed ? <p>{text('closed_periods_cannot_change_nodes')}</p> : null}
      <div inert={editingLocked}>
        <VersionPicker
          key={pickerKey}
          value={versionID}
          change={(versionID) => update({ versionID })}
          canFill={!title.trim() || !description.trim()}
          fill={(level) =>
            update({
              title: title.trim() ? title : level.title,
              description: description.trim() ? description : (level.description ?? ''),
            })
          }
        />
        <Fields>
          <Field label={text('title')}>
            {(props) => (
              <input
                {...props}
                value={title}
                maxLength={128}
                onChange={(event) => update({ title: event.target.value })}
              />
            )}
          </Field>
          <Field size="short" label={text('order')} help={text('order_hint')}>
            {(props) => (
              <input
                {...props}
                type="number"
                min={0}
                max={127}
                value={order}
                onChange={(event) => update({ order: event.target.value })}
              />
            )}
          </Field>
          <Field size="long" label={text('description')}>
            {(props) => (
              <textarea
                {...props}
                rows={2}
                value={description}
                maxLength={4096}
                onChange={(event) => update({ description: event.target.value })}
              />
            )}
          </Field>
        </Fields>
        <p className="nb-muted nb-small">{text('draft_text_hint')}</p>
        {!initial ? (
          <>
            <Fields>
              <Field size="short" label={text('map_x')}>
                {(props) => (
                  <input
                    {...props}
                    type="number"
                    min={-1000000}
                    max={1000000}
                    value={mapX}
                    onChange={(event) => update({ mapX: event.target.value })}
                  />
                )}
              </Field>
              <Field size="short" label={text('map_y')}>
                {(props) => (
                  <input
                    {...props}
                    type="number"
                    min={-1000000}
                    max={1000000}
                    value={mapY}
                    onChange={(event) => update({ mapY: event.target.value })}
                  />
                )}
              </Field>
              <Button
                variant="secondary"
                onClick={() => {
                  const point = nextPosition(positioned(nodes, layout()));
                  update({ mapX: String(point.map_x), mapY: String(point.map_y) });
                }}
              >
                {text('place_free')}
              </Button>
            </Fields>
            {overlap ? <p role="status">{text('overlap_node')}</p> : null}
          </>
        ) : null}
        <Toggle
          label={text('hide_until_eligible')}
          checked={hidden}
          onChange={(hidden) => update({ hidden })}
        />
        <ConditionEditor
          value={condition}
          nodes={nodes}
          currentID={initial?.id}
          onChange={(condition) => {
            update({ condition });
            onCondition?.(condition);
          }}
        />
      </div>
      <fieldset className="nb-fieldset" disabled={editingLocked}>
        <Fields legend={text('general_credit_amounts_up_to_three_decimals')}>
          {(
            [
              ['unlock_cost', text('unlock_cost')],
              ['ticket_price', text('ticket_price')],
              ['first_clear_reward', text('first_clear_reward')],
            ] as const
          ).map(([name, caption]) => (
            <Field size="short" key={name} label={caption}>
              {(props) => (
                <Affix
                  {...props}
                  unit={text('general_credits_unit')}
                  inputMode="decimal"
                  value={amounts[name]}
                  aria-invalid={creditInput(amounts[name]) === null}
                  onChange={(event) => setAmount(name, event.target.value)}
                />
              )}
            </Field>
          ))}
          {amounts.star_rewards.map((value, index) => (
            <Field
              size="short"
              key={index}
              label={
                <>
                  {index + 1}★ {text('reward')}
                </>
              }
            >
              {(props) => (
                <Affix
                  {...props}
                  unit={text('general_credits_unit')}
                  inputMode="decimal"
                  value={value}
                  aria-invalid={creditInput(value) === null}
                  onChange={(event) => {
                    const next = [...amounts.star_rewards] as Amounts['star_rewards'];
                    next[index] = event.target.value;
                    update({ amounts: { ...amounts, star_rewards: next } });
                  }}
                />
              )}
            </Field>
          ))}
        </Fields>
      </fieldset>

      {conditionError ? <p role="alert">{text(conditionError)}</p> : null}
      {!textValid ? (
        <p role="alert">{text('title_is_limited_to_128_utf_8_bytes_description_to_4096_bytes')}</p>
      ) : null}
      {!prices ? (
        <p role="alert">{text('amounts_must_be_canonical_nonnegative_milli_credit_strings')}</p>
      ) : null}
      {!coordinates ? <p role="alert">{text('node_bad_coords')}</p> : null}
      {stale && initial && !busy ? (
        <Note tone="warn">
          <p>{text('node_changed')}</p>
          <ChangedFields base={base.fields} latest={nodeDraft(initial, period)} />
          <FormActions>
            {!closed ? (
              <Button onClick={() => replace(initial, true, true)}>{text('node_keep')}</Button>
            ) : null}
            <Button variant="secondary" onClick={() => replace(initial, false, true)}>
              {text('node_reload')}
            </Button>
          </FormActions>
        </Note>
      ) : review ? (
        <Note>{text('node_keep_note')}</Note>
      ) : null}
      {error && !stale && !periodStale ? <ErrorState error={error} /> : null}
      {initial && initial.revision === savedRevision && showSaved ? (
        <p role="status">{text('node_saved', { name: initial.title })}</p>
      ) : null}
      {uncertain ? (
        <p role="status">{text('write_outcome_unknown_retry_the_same_operation')}</p>
      ) : null}
      <FormActions>
        {backToMap ? (
          <Button variant="ghost" onClick={backToMap}>
            {text('back_map')}
          </Button>
        ) : null}
        <Button
          variant="primary"
          disabled={save.isPending || (!uncertain && (!valid || stale || closed || periodStale))}
          onClick={() => void submit()}
        >
          {uncertain ? text('retry_node_save') : text('save_node')}
        </Button>
        {!busy && !closed && periodStale ? <p>{text('period_review_first')}</p> : null}
        {!busy && !closed && !periodStale && (!title.trim() || !versionID) ? (
          <p>
            {text(
              !title.trim() && !versionID
                ? 'node_missing'
                : !title.trim()
                  ? 'node_title_missing'
                  : 'node_choose',
            )}
          </p>
        ) : null}
      </FormActions>
    </section>
  );
}
