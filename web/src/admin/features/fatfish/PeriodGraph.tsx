import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ErrorState, LoadingState } from '@shared/components/States';
import { useFatFishText } from './copy';
import { responseOutcomeUnknown } from '@shared/operations/api';
import { useRetainedOperation } from '@shared/operations/useRetainedOperation';
import {
  getGraphLayout,
  saveGraphLayout,
  type Condition,
  type GraphLayout,
  type GraphPosition,
  type PeriodRecord,
} from './api';
import { NodeMap } from './NodeMap';
import type { ConditionPath } from './conditionEdges';

import { layoutKey, orderedLayout, positioned } from './nodePositions';

interface Edit {
  expected_revision: string;
  nodes: GraphPosition[];
  before: GraphPosition[];
  undo?: boolean;
}
const sameIDs = (a: GraphPosition[], b: GraphPosition[]) =>
  a.length === b.length && a.every((point) => b.some((other) => point.node_id === other.node_id));

export function PeriodGraph({
  period,
  selectedID,
  selectedCondition,
  conditionNotice,
  onSelect,
  onConnect,
  onRemove,
}: {
  period: PeriodRecord;
  selectedID: string | null;
  selectedCondition?: Condition;
  conditionNotice?: string;
  onSelect(id: string, edit?: boolean): boolean | Promise<boolean>;
  onConnect(source: string, target: string): void;
  onRemove(target: string, path: ConditionPath): void;
}) {
  const text = useFatFishText(),
    client = useQueryClient();
  const key = layoutKey(period.id);
  const [preview, setPreview] = useState<Edit | null>(null);
  const [undo, setUndo] = useState<Edit | null>(null);
  const layout = useQuery({ queryKey: key, queryFn: () => getGraphLayout(period.id) });
  const save = useRetainedOperation(
    async (input: Edit, operation, context) => {
      await client.cancelQueries({ queryKey: key });
      context.assertCurrent();
      const result = await saveGraphLayout(
        period.id,
        { expected_revision: input.expected_revision, nodes: input.nodes },
        operation,
      );
      context.commit(() => {
        client.setQueryData<GraphLayout>(key, (latest) =>
          latest && BigInt(latest.revision) > BigInt(result.revision) ? latest : result,
        );
        setUndo(
          input.undo
            ? null
            : {
                expected_revision: result.revision,
                nodes: input.before,
                before: result.nodes,
                undo: true,
              },
        );
        setPreview(null);
      });
      return result;
    },
    (_input, error) =>
      error
        ? Promise.all([
            client.invalidateQueries({ queryKey: key }),
            client.invalidateQueries({ queryKey: ['fatfish', 'period', period.id] }),
          ])
        : undefined,
    ['admin', 'fatfish'],
  );
  const uncertain = save.isError && responseOutcomeUnknown(save.error);
  const locked = save.isPending || uncertain;
  if (!layout.data)
    return layout.error ? (
      <ErrorState error={layout.error} onRetry={() => void layout.refetch()} />
    ) : (
      <LoadingState />
    );
  const { revision } = layout.data;
  const actual = positioned(period.nodes ?? [], layout.data);
  const before = actual.map(({ id, map_x, map_y }) => ({ node_id: id, map_x, map_y }));
  const outdated = layout.data.nodes.some(
    (entry) => !actual.some((node) => node.id === entry.node_id),
  );
  const valid = (edit: Edit) => edit.expected_revision === revision && sameIDs(before, edit.nodes);
  const arranged = preview && valid(preview) && !outdated ? preview : null;
  const positions = locked && save.variables ? save.variables : arranged;
  const nodes = positions ? positioned(actual, positions) : actual;
  const submit = (edit: Edit) => {
    if (locked || outdated || !valid(edit)) return;
    void save.mutateAsync(edit).catch(() => undefined);
  };
  return (
    <section>
      {layout.error ? (
        <ErrorState error={layout.error} onRetry={() => void layout.refetch()} />
      ) : null}
      {outdated || save.outcome === 'conflict' || (preview && !arranged) ? (
        <div role="status" className="fatfish-actions">
          {text('layout_stale')}
          <button
            type="button"
            disabled={locked}
            onClick={() => {
              setPreview(null);
              save.reset();
              void layout.refetch();
              void client.invalidateQueries({ queryKey: ['fatfish', 'period', period.id] });
            }}
          >
            {text('layout_refresh')}
          </button>
        </div>
      ) : null}
      <div inert={locked || outdated}>
        <div className="fatfish-actions">
          {arranged ? (
            <>
              <span role="status">{text('layout_preview')}</span>
              <button type="button" onClick={() => submit(arranged)}>
                {text('layout_apply')}
              </button>
              <button type="button" onClick={() => setPreview(null)}>
                {text('layout_cancel')}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() =>
                  setPreview({ expected_revision: revision, nodes: orderedLayout(actual), before })
                }
              >
                {text('auto_arrange')}
              </button>
              {undo && valid(undo) ? (
                <button type="button" onClick={() => submit(undo)}>
                  {text('revert_layout')}
                </button>
              ) : null}
              {save.outcome === 'confirmed' && save.data?.revision === revision ? (
                <small role="status">{text('layout_saved')}</small>
              ) : null}
            </>
          )}
        </div>
        <NodeMap
          key={arranged ? 'preview' : 'saved'}
          revision={revision}
          nodes={nodes}
          previewing={!!arranged}
          closed={period.state === 'closed'}
          selectedID={selectedID}
          selectedCondition={selectedCondition}
          conditionNotice={conditionNotice}
          onSelect={onSelect}
          onConnect={onConnect}
          onRemove={onRemove}
          onMove={(id, x, y) => {
            if (!arranged)
              submit({
                expected_revision: revision,
                before,
                nodes: before.map((entry) =>
                  entry.node_id === id ? { node_id: id, map_x: x, map_y: y } : entry,
                ),
              });
          }}
        />
      </div>
      {save.error && save.outcome !== 'conflict' ? <ErrorState error={save.error} /> : null}
      {uncertain ? (
        <button
          type="button"
          onClick={() => {
            if (save.variables) void save.mutateAsync(save.variables).catch(() => undefined);
          }}
        >
          {text('retry_the_same_layout_save')}
        </button>
      ) : null}
    </section>
  );
}
