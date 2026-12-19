import {
  useCallback,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
  type KeyboardEvent,
} from 'react';
import { releaseCapture, usePointerInterruption } from '@shared/fatfish/usePointerInterruption';
import { useFatFishText } from './copy';
import { closestNode, nodeMarkers, useMapStage } from './mapMarkers';
import type { Condition, NodeRecord } from './api';
import { conditionBadges, conditionEdges, type ConditionPath } from './conditionEdges';
import {
  home,
  insideFrame,
  fitNodes,
  zoomFrame,
  centerFrame,
  moveNode,
  type Frame,
} from './nodePositions';
interface Props {
  nodes: NodeRecord[];
  selectedID: string | null;
  selectedCondition?: Condition;
  conditionNotice?: string;
  onConnect(source: string, target: string): void;
  onRemove(target: string, path: ConditionPath): void;
  onSelect(id: string, edit?: boolean): boolean | Promise<boolean>;
  onMove(id: string, x: number, y: number): void;
  previewing?: boolean;
  closed?: boolean;
  revision?: string;
}
type Gesture = {
  pointer: number;
  threshold: number;
  startX: number;
  startY: number;
  kind: 'pan' | 'connect' | 'select' | 'move';
  node?: NodeRecord;
  revision?: string;
  view: Frame;
  dx: number;
  dy: number;
};
const initialFrame = (nodes: NodeRecord[]) =>
  nodes.every((node) => insideFrame(home, node)) ? home : fitNodes(nodes);
const shift: Record<string, [number, number]> = {
  ArrowRight: [8, 0],
  ArrowLeft: [-8, 0],
  ArrowUp: [0, -8],
  ArrowDown: [0, 8],
};

export function NodeMap({
  nodes,
  selectedID,
  selectedCondition,
  conditionNotice,
  onSelect,
  onMove,
  onConnect,
  onRemove,
  previewing,
  closed,
  revision,
}: Props) {
  const text = useFatFishText();
  const [frame, setFrame] = useState(() => initialFrame(nodes));
  const { zoom } = frame;
  const overview = zoom < 0.65;
  const { stage, compact, unit } = useMapStage();
  const markers = useMemo(
    () => nodeMarkers(nodes, zoom, unit, compact),
    [nodes, zoom, unit, compact],
  );
  const inset = compact ? 23 * unit : 0;
  const size = unit / zoom;
  const canLink = !previewing && !closed && nodes.length > 1;
  const [preview, setPreview] = useState<{ id: string; x: number; y: number } | null>(null);
  const [connectionPoint, setConnectionPoint] = useState<{
    source: string;
    x: number;
    y: number;
  } | null>(null);
  const [link, setLink] = useState<{ source?: string } | null>(null);
  const held = useRef<Gesture | null>(null);
  const selected = nodes.find((node) => node.id === selectedID);
  const sourceNode = canLink ? nodes.find((node) => node.id === link?.source) : undefined;
  const picking = canLink && link !== null && !link.source;
  const linking = picking || !!sourceNode;
  const mapHint = () => {
    if (sourceNode) return text('connect_target', { name: sourceNode.title });
    if (picking) return text('pick_link_source');
    if (conditionNotice && !previewing && !closed) return conditionNotice;
    if (overview) return text('layout_overview');
    if (previewing) return '';
    return canLink && !compact
      ? text('layout_release') + ' ' + text('layout_help')
      : text('layout_release');
  };
  const finishLink = (start: NodeRecord, target: NodeRecord) => {
    setLink(null);
    if (start.id !== target.id) onConnect(start.id, target.id);
  };
  const cancel = useCallback(() => {
    const drag = held.current;
    held.current = null;
    if (drag) releaseCapture(stage.current, drag.pointer);
    setPreview(null);
    setConnectionPoint(null);
  }, [stage]);
  usePointerInterruption(cancel);
  const locate = (node: NodeRecord) => {
    setFrame((current) => centerFrame({ ...current, zoom: Math.max(1, current.zoom) }, node));
    stage.current?.scrollIntoView?.({ block: 'nearest' });
  };
  const choose = async (node: NodeRecord, edit = false) => {
    if (sourceNode) {
      finishLink(sourceNode, node);
      return;
    }
    if (picking) {
      setLink({ source: node.id });
      return;
    }
    if (
      previewing ||
      ((await onSelect(node.id, edit)) && (overview || !insideFrame(frame, node, inset)))
    )
      locate(node);
  };
  const key = (event: KeyboardEvent<HTMLButtonElement>, node: NodeRecord) => {
    if (event.key === 'Escape') {
      setLink(null);
      cancel();
      return;
    }
    const delta = shift[event.key];
    if (
      !delta ||
      event.altKey ||
      event.metaKey ||
      event.ctrlKey ||
      linking ||
      previewing ||
      event.repeat
    )
      return;
    event.preventDefault();
    const step = event.shiftKey ? 5 : 1;
    const next = {
      ...node,
      map_x: moveNode(node.map_x + delta[0] * step),
      map_y: moveNode(node.map_y + delta[1] * step),
    };
    if (next.map_x === node.map_x && next.map_y === node.map_y) return;
    if (!insideFrame(frame, next, inset)) locate(next);
    onMove(node.id, next.map_x, next.map_y);
  };
  const begin = async (
    event: PointerEvent<SVGElement>,
    kind: Gesture['kind'],
    node?: NodeRecord,
  ) => {
    event.stopPropagation();
    if (event.button > 0 || (event.pointerType && event.isPrimary === false) || held.current)
      return;
    if (node && ((overview && !linking) || previewing)) {
      await choose(node);
      return;
    }
    if (node && linking) kind = 'connect';
    const rect = stage.current?.getBoundingClientRect();
    if (!rect) return;
    const gesture: Gesture = {
      pointer: event.pointerId,
      threshold: event.pointerType === 'touch' ? 7 : 3,
      kind,
      node,
      revision,
      startX: event.clientX,
      startY: event.clientY,
      view: frame,
      dx: 800 / (zoom * (rect.width || 800)),
      dy: 500 / (zoom * (rect.height || 500)),
    };
    held.current = gesture;
    stage.current?.setPointerCapture?.(event.pointerId);
    if (kind === 'connect' && node) {
      setConnectionPoint({ source: sourceNode?.id ?? node.id, x: node.map_x, y: node.map_y });
      return;
    }
    if (kind === 'select' && node) {
      const accepted = await onSelect(node.id);
      if (held.current !== gesture) return;
      if (!accepted) {
        cancel();
        return;
      }
      gesture.kind = 'move';
    }
  };
  const update = (event: PointerEvent<SVGSVGElement>, finish: boolean) => {
    const gesture = held.current;
    if (!gesture || gesture.pointer !== event.pointerId) return;
    const { node, kind } = gesture;
    if (finish) cancel();
    if (gesture.revision !== revision) {
      cancel();
      return;
    }
    if (kind === 'select') return;
    const mx = event.clientX - gesture.startX,
      my = event.clientY - gesture.startY;
    const tap = Math.hypot(mx, my) < gesture.threshold;
    if (kind === 'connect' && node && canLink) {
      const start = sourceNode ?? node;
      if (finish && tap) {
        if (sourceNode) finishLink(sourceNode, node);
        else setLink({ source: node.id });
        return;
      }
      const rect = event.currentTarget.getBoundingClientRect();
      const x = gesture.view.x + (event.clientX - rect.left) * gesture.dx;
      const y = gesture.view.y + (event.clientY - rect.top) * gesture.dy;
      if (!finish) {
        setConnectionPoint({ source: start.id, x, y });
        return;
      }
      const target = closestNode(nodes, x, y, (compact ? 25 : 30) * size);
      if (target) finishLink(start, target);
      return;
    }
    if (kind === 'pan') {
      setFrame({
        ...gesture.view,
        x: gesture.view.x - mx * gesture.dx,
        y: gesture.view.y - my * gesture.dy,
      });
      return;
    }
    if (!node || previewing || kind !== 'move') return;
    if (tap) {
      setPreview(null);
      return;
    }
    const x = moveNode(node.map_x + mx * gesture.dx),
      y = moveNode(node.map_y + my * gesture.dy);
    if (!finish) setPreview({ id: node.id, x, y });
    else if (x !== node.map_x || y !== node.map_y) {
      if (!insideFrame(frame, { map_x: x, map_y: y }, inset))
        setFrame(centerFrame(frame, { map_x: x, map_y: y }));
      onMove(node.id, x, y);
    }
  };
  const interrupted = (event: PointerEvent<SVGSVGElement>) => {
    if (held.current?.pointer === event.pointerId) cancel();
  };
  const pan = (x: number, y: number) =>
    setFrame((current) => ({
      ...current,
      x: current.x + x / current.zoom,
      y: current.y + y / current.zoom,
    }));
  const distance = 100;
  const position = (node: NodeRecord) =>
    preview?.id === node.id ? { x: preview.x, y: preview.y } : { x: node.map_x, y: node.map_y };
  const references = nodes.flatMap((target) =>
    conditionEdges(
      target.id === selectedID && selectedCondition ? selectedCondition : (target.condition ?? {}),
    ).map((edge) => ({ ...edge, target })),
  );
  const source = connectionPoint ? nodes.find((item) => item.id === connectionPoint.source) : null;
  return (
    <section
      className="fatfish-node-map"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          setLink(null);
          cancel();
        }
      }}
    >
      <div className="fatfish-actions ff-map-nav">
        <strong>{text('period_map')}</strong>
        <div>
          <button
            type="button"
            aria-label={text('zoom_out')}
            onClick={() => setFrame(zoomFrame(frame, 0.8, nodes))}
          >
            −
          </button>
          <span>{Math.max(0.01, Math.round(zoom * 10000) / 100)}%</span>
          <button
            type="button"
            aria-label={text('zoom_in')}
            onClick={() => setFrame(zoomFrame(frame, 1.25, nodes))}
          >
            +
          </button>
        </div>
        <div>
          <button type="button" aria-label={text('pan_left')} onClick={() => pan(-distance, 0)}>
            ←
          </button>
          <button type="button" aria-label={text('pan_right')} onClick={() => pan(distance, 0)}>
            →
          </button>
          <button type="button" aria-label={text('pan_up')} onClick={() => pan(0, -distance)}>
            ↑
          </button>
          <button type="button" aria-label={text('pan_down')} onClick={() => pan(0, distance)}>
            ↓
          </button>
        </div>
        <button type="button" onClick={() => setFrame(fitNodes(nodes))}>
          {text('fit_nodes')}
        </button>
        {canLink ? (
          <button
            type="button"
            aria-pressed={linking}
            onClick={() => {
              cancel();
              setLink(linking ? null : {});
            }}
          >
            {linking ? text('cancel_connection') : text('link_stages')}
          </button>
        ) : null}
        {selected ? (
          <button type="button" onClick={() => locate(selected)}>
            {text('locate_node')}
          </button>
        ) : null}
      </div>
      <p role="status">{mapHint()}</p>
      <div className="ff-node-grid">
        <svg
          ref={stage}
          viewBox={`${frame.x} ${frame.y} ${800 / zoom} ${500 / zoom}`}
          role="img"
          aria-label={text('draggable_node_layout')}
          onPointerDown={(event) => void begin(event, 'pan')}
          onPointerMove={(event) => update(event, false)}
          onPointerUp={(event) => update(event, true)}
          onPointerCancel={interrupted}
          onLostPointerCapture={interrupted}
        >
          <defs>
            <marker
              id="fatfish-graph-arrow"
              viewBox="0 0 8 8"
              markerWidth={compact ? 5 : 8}
              markerHeight={compact ? 5 : 8}
              refX="7"
              refY="4"
              orient="auto"
            >
              <path d="M0,0 L8,4 L0,8" fill="var(--nb-color-text-muted)" />
            </marker>
          </defs>
          <rect
            x={frame.x}
            y={frame.y}
            width={800 / zoom}
            height={500 / zoom}
            fill="var(--nb-color-surface-muted)"
          />
          {references.map((edge) => {
            const source = nodes.find((node) => node.id === edge.source);
            if (!source) return null;
            const from = position(source),
              to = position(edge.target);
            const key = edge.target.id + JSON.stringify(edge.path);
            const start = markers.get(source.id)!.radius;
            const end = markers.get(edge.target.id)!.radius;
            if (source.id === edge.target.id)
              return (
                <path
                  key={key}
                  transform={`translate(${from.x} ${from.y}) scale(${(size * start) / 24})`}
                  d="M -16 -18 C -80 -90, 80 -90, 16 -18"
                  fill="none"
                  stroke="var(--nb-color-text-muted)"
                  markerEnd="url(#fatfish-graph-arrow)"
                />
              );
            const length = Math.hypot(to.x - from.x, to.y - from.y);
            if (length <= (start + end + 4) * size) return null;
            const dx = (to.x - from.x) / length,
              dy = (to.y - from.y) / length;
            return (
              <line
                key={key}
                x1={from.x + dx * (start + 1) * size}
                y1={from.y + dy * (start + 1) * size}
                x2={to.x - dx * (end + 3) * size}
                y2={to.y - dy * (end + 3) * size}
                stroke="var(--nb-color-text-muted)"
                strokeWidth={(compact ? 1.5 : 2) * size}
                markerEnd="url(#fatfish-graph-arrow)"
              />
            );
          })}

          {source && connectionPoint ? (
            <line
              x1={source.map_x}
              y1={source.map_y}
              x2={connectionPoint.x}
              y2={connectionPoint.y}
              stroke="var(--nb-color-accent)"
              strokeWidth={3 * size}
              strokeDasharray={`${6 * size} ${4 * size}`}
            />
          ) : null}
          {nodes.map((node, index) => {
            const { radius, hit } = markers.get(node.id)!;
            const point = position(node),
              current = node.id === selectedID,
              origin = node.id === sourceNode?.id;
            const short = Array.from(node.title);
            const caption = short.length > 7 ? short.slice(0, 6).join('') + '…' : node.title;
            return (
              <g
                key={node.id}
                style={{
                  cursor: linking ? 'crosshair' : previewing || overview ? 'zoom-in' : 'grab',
                }}
                transform={`translate(${point.x} ${point.y}) scale(${size})`}
                onPointerDown={(event) => void begin(event, 'select', node)}
              >
                <title>
                  {index + 1}. {node.title}
                </title>
                {hit > radius ? <circle fill="transparent" r={hit} /> : null}
                <circle
                  r={radius}
                  fill={current || origin ? 'var(--nb-color-accent)' : 'var(--nb-color-surface)'}
                  stroke={origin ? 'var(--nb-color-info)' : 'var(--nb-color-accent)'}
                  strokeWidth={origin ? 5 : 2}
                />
                {radius >= (compact ? 9 : 14) ? (
                  <text
                    textAnchor="middle"
                    y={radius / 4}
                    fontSize={compact ? Math.min(15, radius) : radius * 0.72}
                    fontWeight={650}
                    fill={
                      current || origin ? 'var(--nb-color-accent-contrast)' : 'var(--nb-color-text)'
                    }
                  >
                    {index + 1}
                  </text>
                ) : null}
                {!overview && !compact ? (
                  <text
                    textAnchor="middle"
                    y={46}
                    fontSize={16}
                    fontWeight={current ? 700 : 500}
                    paintOrder="stroke"
                    strokeWidth={5}
                    stroke="var(--nb-color-surface-muted)"
                    fill="var(--nb-color-text)"
                  >
                    {caption}
                  </text>
                ) : null}
                {canLink && !compact && !overview && !linking ? (
                  <g
                    style={{ cursor: 'crosshair' }}
                    onPointerDown={(event) => void begin(event, 'connect', node)}
                  >
                    <title>{text('connect_from_here')}</title>
                    <circle cx={33} r={16} fill="transparent" />
                    <circle
                      cx={33}
                      r={10}
                      fill="var(--nb-color-info)"
                      stroke="var(--nb-color-surface)"
                      strokeWidth={2}
                    />
                  </g>
                ) : null}
              </g>
            );
          })}
        </svg>
        <ul className="fatfish-node-list">
          {nodes.map((node, index) => (
            <li key={node.id}>
              <button
                type="button"
                aria-current={selectedID === node.id ? 'true' : undefined}
                onKeyDown={(event) => key(event, node)}
                onClick={() => void choose(node, true)}
              >
                {index + 1}. {node.title} · ({node.map_x}, {node.map_y})
              </button>
              {canLink && sourceNode?.id !== node.id ? (
                <button
                  className="ff-join"
                  type="button"
                  onClick={() => {
                    if (sourceNode) void choose(node);
                    else setLink({ source: node.id });
                  }}
                >
                  {text(sourceNode ? 'connect_here' : 'connect_from_here')}
                </button>
              ) : null}
              <small>
                {conditionBadges(
                  node.id === selectedID && selectedCondition
                    ? selectedCondition
                    : (node.condition ?? {}),
                )
                  .map(
                    (badge) =>
                      text(badge.kind) + (badge.min !== undefined ? ' ≥ ' + badge.min : ''),
                  )
                  .join(' · ')}
              </small>
            </li>
          ))}
        </ul>
      </div>
      {references.length ? (
        <ul className="ff-node-edges">
          {references.map((edge) => (
            <li key={edge.target.id + JSON.stringify(edge.path)}>
              <span>
                {nodes.find((node) => node.id === edge.source)?.title ?? text('unknown_node')} →{' '}
                {edge.target.title} · {text(edge.kind === 'passed' ? 'passed_node' : 'node_stars')}
                {edge.min ? ' ≥ ' + edge.min : ''}
              </span>
              <small>
                {edge.path
                  .map(
                    (part) =>
                      text(part.group === 'all' ? 'all_of' : 'any_of') + ' · ' + (part.index + 1),
                  )
                  .join(' → ')}
              </small>
              {canLink ? (
                <button type="button" onClick={() => onRemove(edge.target.id, edge.path)}>
                  {text('remove_this_condition_edge')}
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
