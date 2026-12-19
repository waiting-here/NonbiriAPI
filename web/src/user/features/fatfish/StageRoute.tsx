import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { FatFishConditionHint, FatFishNode } from '@shared/fatfish/api';
import { useActivityText, type ActivityText } from '@shared/limitedactivities/copy';
import { routeMap, routeSummary } from './routeMap';

interface Props {
  nodes: FatFishNode[];
  selected?: FatFishNode;
  onChoose(id: string): void;
  canEnter: boolean;
}
function label(node: FatFishNode, text: ActivityText) {
  return node.title || text(node.hidden ? 'common.hiddenNode' : 'common.node');
}

export function StageRoute({ nodes, selected, onChoose, canEnter }: Props) {
  const text = useActivityText();
  const [zoom, setZoom] = useState(1);
  const [showMap, setShowMap] = useState(false);
  const [search, setSearch] = useState('');
  const view = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const { next, progress, numbers, title } = routeSummary(nodes);
  const map = useMemo(() => routeMap(nodes, selected), [nodes, selected]);
  const query = search.trim().toLowerCase();
  const filtered =
    nodes.length > 8 && query
      ? nodes.filter((node) => label(node, text).toLowerCase().includes(query))
      : nodes;
  const center = () => {
    const box = view.current;
    const point = box?.querySelector<HTMLButtonElement>('button[aria-current="step"]');
    if (box && point) {
      box.scrollLeft = point.offsetLeft - box.clientWidth / 2;
      box.scrollTop = point.offsetTop - box.clientHeight / 2;
    }
  };
  useLayoutEffect(() => center(), [selected?.id, zoom, showMap, map.columns, map.rows]);
  useLayoutEffect(() => {
    const box = list.current;
    const point = box?.querySelector<HTMLButtonElement>('button[aria-current="step"]');
    if (!box || !point) return;
    const bounds = box.getBoundingClientRect();
    const target = point.getBoundingClientRect();
    if (target.top < bounds.top || target.bottom > bounds.bottom)
      box.scrollTop +=
        target.top - bounds.top - Math.max(0, (box.clientHeight - target.height) / 2);
  }, [selected?.id, query]);
  return (
    <section className="ff-route" aria-label={text('common.nodeMap')} tabIndex={-1}>
      <div className="ff-route-heading">
        <strong>{text(progress.stars === 1 ? 'fish.areaOne' : 'fish.areaStats', progress)}</strong>
        {canEnter && next && next.id !== selected?.id ? (
          <button
            type="button"
            className="nb-btn nb-btn--secondary"
            onClick={() => onChoose(next.id)}
          >
            {text(progress.passed ? 'fish.pickNext' : 'fish.firstStage', {
              name: title(next) || label(next, text),
            })}
          </button>
        ) : null}
      </div>
      <button
        type="button"
        className="nb-btn nb-btn--secondary ff-toggle-map"
        aria-expanded={showMap}
        onClick={() => setShowMap(!showMap)}
      >
        {text(showMap ? 'fish.hideRoute' : 'fish.showRoute')}
      </button>
      <div className={showMap ? 'ff-map-area is-open' : 'ff-map-area'}>
        <div className="fatfish-map-controls">
          <span>
            {text('common.mapZoom')} · {Math.round(zoom * 100)}%
          </span>
          <button type="button" disabled={zoom <= 1} onClick={() => setZoom(zoom - 0.5)}>
            {text('common.zoomOut')}
          </button>
          <button type="button" disabled={zoom >= 3} onClick={() => setZoom(zoom + 0.5)}>
            {text('common.zoomIn')}
          </button>
          {selected ? (
            <button type="button" onClick={center}>
              {text('fish.centerMap')}
            </button>
          ) : null}
        </div>
        <div className="fatfish-map-viewport" ref={view}>
          <div
            className="fatfish-map"
            style={{
              width: 100 * zoom + '%',
              minWidth: map.columns * 4.25 * zoom + 'rem',
              height: map.rows * 4.25 * zoom + 'rem',
            }}
          >
            <svg
              className="fatfish-map__edges"
              viewBox="0 0 100 100"
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              {map.edges.map(({ from, to }) => (
                <line
                  key={from.node.id + ':' + to.node.id}
                  x1={from.x}
                  y1={from.y}
                  x2={to.x}
                  y2={to.y}
                  className={
                    from.node.id === selected?.id || to.node.id === selected?.id
                      ? 'is-related'
                      : undefined
                  }
                />
              ))}
            </svg>
            {map.points.map(({ node, x, y }) => (
              <button
                key={node.id}
                type="button"
                aria-label={title(node) || label(node, text)}
                aria-current={node.id === selected?.id ? 'step' : undefined}
                className={node.id === selected?.id ? 'is-selected' : ''}
                data-state={
                  node.progress.passed
                    ? 'cleared'
                    : node.progress.unlocked || node.eligible
                      ? 'available'
                      : 'locked'
                }
                style={{ left: x + '%', top: y + '%' }}
                title={title(node) || label(node, text)}
                onClick={() => onChoose(node.id)}
              >
                {node.title ? numbers.get(node.id) : '?'}
                {node.progress.best_stars > 0 ? <small>{node.progress.best_stars}★</small> : null}
              </button>
            ))}
          </div>
        </div>
        {map.focused ? <p>{text('fish.focusEdges')}</p> : null}
      </div>
      {nodes.length > 8 ? (
        <div className="ff-route-search">
          <input
            type="search"
            aria-label={text('fish.nodeSearch')}
            placeholder={text('fish.nodeSearch')}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          {search ? (
            <button
              type="button"
              className="nb-btn nb-btn--secondary"
              onClick={() => setSearch('')}
            >
              {text('fish.clearSearch')}
            </button>
          ) : null}
        </div>
      ) : null}
      {query && filtered.length === 0 ? <p role="status">{text('fish.emptySearch')}</p> : null}
      <ol className="fatfish-node-list" ref={list}>
        {filtered.map((item) => (
          <li key={item.id}>
            <button
              type="button"
              onClick={() => onChoose(item.id)}
              aria-current={item.id === selected?.id ? 'step' : undefined}
            >
              <span className="ff-name">
                <b>{item.title ? numbers.get(item.id) : '?'}</b>
                <strong>{label(item, text)}</strong>
              </span>
              <span>
                {item.progress.passed
                  ? text('common.passed') + ' · ' + item.progress.best_stars + '★'
                  : item.progress.unlocked
                    ? text('common.unlocked')
                    : item.eligible
                      ? text('common.eligible')
                      : text('common.locked')}
              </span>
            </button>
          </li>
        ))}
      </ol>
    </section>
  );
}

export function Prerequisite({
  hint,
  summary,
  onChoose,
}: {
  hint: FatFishConditionHint;
  summary: ReturnType<typeof routeSummary>;
  onChoose(id: string): void;
}) {
  const text = useActivityText();
  const threshold = hint.min ?? 0;
  const target = hint.node_id ? summary.visible.get(hint.node_id) : undefined;
  const single = hint.kind === 'passed' || hint.kind === 'stars';
  if (hint.kind === 'hidden' || (single && !target))
    return <span>{text('common.completeAHiddenPrerequisite')}</span>;
  if (hint.kind === 'none') return <span>{text('common.noPrerequisite')}</span>;
  const count =
    hint.kind === 'passed_count'
      ? summary.progress.passed
      : hint.kind === 'total_stars'
        ? summary.progress.stars
        : hint.kind === 'stars'
          ? target?.progress.best_stars
          : undefined;
  const named: Record<string, string> = {
    all: text('common.meetAll'),
    any: text('common.meetAny'),
    passed: text('common.passNode'),
    stars: text(threshold === 1 ? 'fish.oneNeed' : 'fish.starsNeed', { n: threshold }),
    passed_count: text(threshold === 1 ? 'fish.oneClear' : 'fish.clearsNeed', { n: threshold }),
    total_stars: text(threshold === 1 ? 'fish.oneTotal' : 'fish.totalNeed', { n: threshold }),
  };
  return (
    <div className={hint.met ? 'fatfish-condition--met' : undefined}>
      <div className="ff-requirement">
        <span>{named[hint.kind] ?? text('common.locked')}</span>
        {single && target ? (
          <button type="button" onClick={() => onChoose(target.id)}>
            {summary.title(target)}
          </button>
        ) : null}
        {count !== undefined ? (
          <small>{text('fish.statusCount', { now: count, target: threshold })}</small>
        ) : null}
        {hint.met ? <small className="ff-met">✓ {text('fish.met')}</small> : null}
      </div>
      {(hint.kind === 'all' || hint.kind === 'any') && hint.children?.length ? (
        <ul>
          {hint.children.map((child, index) => (
            <li key={index}>
              <Prerequisite hint={child} summary={summary} onChoose={onChoose} />
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
