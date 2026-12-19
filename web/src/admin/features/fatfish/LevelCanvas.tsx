import { releaseCapture, usePointerInterruption } from '@shared/fatfish/usePointerInterruption';
import { EditorIcon } from './EditorIcon';
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type Ref,
} from 'react';
import { TransformHandles } from './TransformHandles';
import { transformDrag, type Handle } from './transformItem';
import { Fold, Toggle } from '@shared/components/ui';
import { containsPolygon, translatePolygon } from '@shared/fatfish/engine/geometry';
import { fishFootprint } from '@shared/fatfish/engine/trig_helpers';
import { type Level, type Point, type Polygon } from '@shared/fatfish/engine/types';
import { FatFishCanvas } from '@shared/fatfish/FatFishPlayer';
import { useFatFishText, toolCopy } from './copy';
import { fishCollision, planStamp, type Plan, type Stamp, type DropMark } from './placement';
import { limits } from './layoutObjects';
import { workspacePoint, WORKSPACE_VIEW_BOX } from '@shared/fatfish/workspace';
import {
  type ObjectKind,
  type Selection,
  GRID,
  hitTest,
  moveSelection,
  px,
  snap,
  polygonPath,
} from './draft';
import {
  describeIssue,
  geometryIssues,
  objectLabels,
  selectionCenter,
  selectionBounds,
  editIssue,
} from './editorState';
import {
  insertVertex,
  polygonEdit,
  polygonError,
  removeVertex,
  ringFor,
  selectedPolygon,
  type Vertex,
} from './polygonEdit';

const colors: Record<ObjectKind, string> = {
  fish: '#227bb2',
  tools: '#c47715',
  solids: '#64748b',
  hazards: '#c33954',
  bowls: '#258665',
  switches: '#a454c8',
  gates: '#5659a8',
  directions: '#1c9bb0',
};
const shapeKinds: Exclude<ObjectKind, 'fish'>[] = [
  'solids',
  'hazards',
  'bowls',
  'gates',
  'switches',
  'directions',
  'tools',
];
type Mode = 'move' | 'vertices' | 'outer' | 'hole';
function fishBody(fish: Point): Polygon {
  return { outer: fishFootprint(fish.x, fish.y), holes: [] };
}
const fishPath = polygonPath(fishBody({ x: 0, y: 0 }));
export interface LevelCanvasHandle {
  cancelGesture(): void;
  center(): Point;
  locate(selection: Selection): void;
  drop(stamp: Stamp | null, clientX: number, clientY: number, commit: boolean): void;
  focus(): void;
}
interface Props {
  ref?: Ref<LevelCanvasHandle>;
  level: Level;
  selected: Selection | null;
  grid: boolean;
  onSelect(selection: Selection | null): void;
  onCommit(level: Level): void;
  pick?: Stamp | null;
  fishCount?: number;
  onPlace?(plan: Plan): void;
  fishHeading?: number;
  onPendingChange?(pending: boolean): void;
  onDelete?(): void;
  onDuplicate?(): void;
  onRotate?(): void;
  onUndo?(): void;
  onRedo?(): void;
  onCancelPlacement?(): void;
  canUndo?: boolean;
  canRedo?: boolean;
  onGridChange?(enabled: boolean): void;
}
export function LevelCanvas({
  ref,
  level,
  selected,
  grid,
  onSelect,
  onCommit,
  pick,
  fishCount = 1,
  onPlace,
  fishHeading = 0,
  onDelete,
  onDuplicate,
  onRotate,
  onUndo,
  onRedo,
  onCancelPlacement,
  onPendingChange,
  canUndo,
  canRedo,
  onGridChange,
}: Props) {
  const text = useFatFishText();
  const bowlLabel = useCallback(
    (required: number, capacity: number) => text('bowl_capacity', { required, capacity }),
    [text],
  );
  const svg = useRef<SVGSVGElement>(null),
    viewport = useRef<HTMLDivElement>(null);
  const pan = useRef<{ pointer: number; x: number; y: number; left: number; top: number } | null>(
    null,
  );
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ distance: number; zoom: number; origin: Point | null } | null>(null);
  const space = useRef(false),
    frame = useRef<number | null>(null),
    zoomRef = useRef(1);
  const [zoom, setZoom] = useState(1);
  const drag = useRef<{
    pointer: number;
    selection: Selection;
    start: Point;
    level: Level;
    vertex?: Vertex;
    handle?: Handle;
    moved?: boolean;
    moveHole?: boolean;
  } | null>(null);
  const pending = useRef<Level | null>(null);
  const [mode, setMode] = useState<Mode>('move');
  const [moveHole, setMoveHole] = useState(false),
    [labels, setLabels] = useState(false);
  const [ratio, setRatio] = useState(1);
  useEffect(() => {
    const element = svg.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width > 0) setRatio(736 / entry.contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const [drawing, setDrawing] = useState<Point[]>([]),
    [vertex, setVertex] = useState<Vertex | null>(null);
  const [geometryError, setGeometryError] = useState<string | null>(null),
    [hint, setHint] = useState('');
  const [preview, setPreview] = useState<Level | null>(null);
  const tap = useRef<number | null>(null);
  const [draggingPiece, setDraggingPiece] = useState<DropMark | null>(null);
  const [hover, setHover] = useState<Selection | null>(null),
    [cursor, setCursor] = useState<Point | null>(null);
  const issues = useMemo(() => geometryIssues(level), [level]);
  const shown = preview ?? level;
  const cancelGesture = useCallback(() => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
    drag.current = null;
    tap.current = null;
    setDraggingPiece(null);
    pan.current = null;
    pending.current = null;
    setPreview(null);
    setDrawing([]);
    setVertex(null);
    setMoveHole(false);
    setGeometryError(null);
    setHint('');
  }, []);
  // Read coordinates from the rendered board. The board can be centered in
  // either axis, and several wheel/pinch events can share a paint.
  const anchor = useRef<{ point: Point; client: Point } | null>(null);
  const atClient = useCallback((client: Point) => {
    const rect = svg.current?.getBoundingClientRect();
    if (!rect?.width || !rect.height) return null;
    return { x: (client.x - rect.left) / rect.width, y: (client.y - rect.top) / rect.height };
  }, []);
  const align = useCallback(() => {
    const box = viewport.current,
      rect = svg.current?.getBoundingClientRect(),
      item = anchor.current;
    if (!box || !rect || !item) return;
    box.scrollLeft += rect.left + item.point.x * rect.width - item.client.x;
    box.scrollTop += rect.top + item.point.y * rect.height - item.client.y;
    anchor.current = null;
  }, []);
  useLayoutEffect(() => {
    align();
  }, [align, zoom]);
  const scale = useCallback(
    (value: number, client?: Point, origin?: Point | null) => {
      const box = viewport.current;
      if (!box) return;
      const rect = box.getBoundingClientRect();
      const target = client ?? {
        x: rect.left + box.clientWidth / 2,
        y: rect.top + box.clientHeight / 2,
      };
      const point = origin ?? atClient(target);
      const next = Math.max(1, Math.min(4, value));
      if (point) anchor.current = { point, client: target };
      if (next === zoomRef.current) {
        align();
        return;
      }
      zoomRef.current = next;
      setZoom(next);
    },
    [align, atClient],
  );
  const place = useCallback(
    (mark: DropMark) => {
      const proposal = planStamp(level, mark, grid, fishHeading, fishCount);
      if (proposal.issue) {
        setHint(text(proposal.issue));
        return;
      }
      onPlace?.(proposal);
      setHint('');
    },
    [level, grid, fishHeading, fishCount, onPlace, text],
  );
  useImperativeHandle(
    ref,
    () => ({
      cancelGesture,
      focus: () => {
        setMode('move');
        svg.current?.focus({ preventScroll: true });
        viewport.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
      },
      drop: (stamp, x, y, commit) => {
        const field = svg.current?.getBoundingClientRect();
        const box = viewport.current?.getBoundingClientRect();
        if (
          !stamp ||
          !field ||
          !box ||
          [box, field].some((b) => x < b.left || x > b.right || y < b.top || y > b.bottom)
        ) {
          setDraggingPiece(null);
          return;
        }
        const mark = { stamp, point: workspacePoint(x, y, field) };
        setDraggingPiece(commit ? null : mark);
        if (commit) place(mark);
      },
      center: () => {
        const box = viewport.current?.getBoundingClientRect(),
          map = svg.current?.getBoundingClientRect();
        if (!box || !map || zoomRef.current === 1) return { x: 240 * 64, y: 280 * 64 };
        const center = workspacePoint(box.left + box.width / 2, box.top + box.height / 2, map);
        const step = grid ? GRID : 64;
        return { x: Math.round(center.x / step) * step, y: Math.round(center.y / step) * step };
      },
      locate: (selection) => {
        const box = viewport.current,
          map = svg.current?.getBoundingClientRect();
        if (!box || !map) return;
        const center = selectionCenter(level, selection),
          bounds = box.getBoundingClientRect();
        box.scrollLeft +=
          ((center.x / 64 + 128) / 736) * map.width + map.left - bounds.left - bounds.width / 2;
        box.scrollTop +=
          ((center.y / 64 + 128) / 816) * map.height + map.top - bounds.top - bounds.height / 2;
        box.scrollIntoView({ block: 'nearest' });
        svg.current?.focus({ preventScroll: true });
      },
    }),
    [level, cancelGesture, place, grid],
  );
  const cancelMovement = useCallback(() => {
    if (drag.current) cancelGesture();
    pan.current = null;
    tap.current = null;
  }, [cancelGesture]);
  const interrupt = useCallback(() => {
    // Discard an in-flight manipulation, but preserve a contour being drawn
    // across multiple taps, including when consulting another window.
    cancelMovement();
    space.current = false;
    pinch.current = null;
    for (const id of pointers.current.keys()) releaseCapture(svg.current, id);
    pointers.current.clear();
  }, [cancelMovement]);
  usePointerInterruption(interrupt);
  useEffect(() => {
    const keyUp = (event: globalThis.KeyboardEvent) => {
      if (event.code === 'Space') space.current = false;
    };
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      scale(zoomRef.current * Math.exp(-event.deltaY * 0.002), {
        x: event.clientX,
        y: event.clientY,
      });
    };
    const box = viewport.current;
    box?.addEventListener('wheel', wheel, { passive: false });
    window.addEventListener('keyup', keyUp);
    return () => {
      box?.removeEventListener('wheel', wheel);
      window.removeEventListener('keyup', keyUp);
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    };
  }, [scale]);
  // A shortcut or save can follow pointerup before the next paint.
  // Publish just the transition, never every frame of a resize.
  const hasPendingEdit = !!preview || drawing.length > 0;
  useLayoutEffect(() => {
    onPendingChange?.(hasPendingEdit);
  }, [hasPendingEdit, onPendingChange]);
  const point = (event: PointerEvent<SVGElement>): Point => {
    const rect = svg.current?.getBoundingClientRect();
    return rect ? workspacePoint(event.clientX, event.clientY, rect) : { x: 0, y: 0 };
  };
  const beginPan = (event: PointerEvent<SVGSVGElement>) => {
    if (!viewport.current) return;
    pan.current = {
      pointer: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      left: viewport.current.scrollLeft,
      top: viewport.current.scrollTop,
    };
  };
  const capture = (event: PointerEvent<SVGSVGElement>) => {
    if (event.button !== 0) {
      event.stopPropagation();
      return;
    }
    // The primary pointer may have started outside the board.
    if (!event.isPrimary && !pointers.current.size) {
      event.stopPropagation();
      return;
    }
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    event.currentTarget.setPointerCapture?.(event.pointerId);
    if (pointers.current.size < 2) return;
    event.stopPropagation();
    if (pointers.current.size === 2) {
      cancelMovement();
      const [a, b] = [...pointers.current.values()];
      pinch.current = {
        distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
        zoom: zoomRef.current,
        origin: atClient({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }),
      };
    }
  };
  const drawingContour =
    (mode === 'outer' || mode === 'hole') && selected && selected.kind !== 'fish';
  const addVertex = (p: Point) => {
    if (!drawingContour || drawing.length >= (mode === 'outer' ? 128 : 64)) return;
    const tool =
      selected.kind === 'tools' ? shown.tools.find((item) => item.id === selected.id) : null;
    setDrawing([
      ...drawing,
      { x: snap(p.x - (tool?.x ?? 0), grid), y: snap(p.y - (tool?.y ?? 0), grid) },
    ]);
  };
  const down = (event: PointerEvent<SVGSVGElement>) => {
    if (!event.isPrimary || drag.current || pan.current) return;
    event.currentTarget.focus({ preventScroll: true });
    if (space.current) {
      beginPan(event);
      return;
    }
    const start = point(event);
    setCursor(start);
    // Wait for a release so the first finger of a pinch does not add a vertex.
    if (pick || drawingContour) {
      tap.current = event.pointerId;
      return;
    }
    const handle = (event.target as Element)
      .closest('[data-transform]')
      ?.getAttribute('data-transform');
    if (selected && (handle === 'resize' || handle === 'rotate')) {
      drag.current = { pointer: event.pointerId, selection: selected, start, level: shown, handle };
      return;
    }
    const selectedTool =
      selected?.kind === 'tools' ? shown.tools.find((tool) => tool.id === selected.id) : null;
    const hit =
      selectedTool &&
      containsPolygon(translatePolygon(selectedTool.polygon, selectedTool.x, selectedTool.y), start)
        ? selected
        : hitTest(shown, start);
    const changed = hit?.kind !== selected?.kind || hit?.id !== selected?.id;
    if (changed) cancelGesture();
    onSelect(hit);
    if (!hit) {
      if (event.pointerType === 'touch') beginPan(event);
      return;
    }
    drag.current = {
      pointer: event.pointerId,
      selection: hit,
      start,
      level: changed ? level : shown,
    };
  };
  const move = (event: PointerEvent<SVGSVGElement>) => {
    const now = point(event);
    setCursor(now);
    if (pointers.current.has(event.pointerId))
      pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pinch.current && pointers.current.size >= 2) {
      const [a, b] = [...pointers.current.values()];
      scale(
        (pinch.current.zoom * Math.hypot(a.x - b.x, a.y - b.y)) / pinch.current.distance,
        {
          x: (a.x + b.x) / 2,
          y: (a.y + b.y) / 2,
        },
        pinch.current.origin,
      );
      return;
    }
    const moving = pan.current;
    if (moving?.pointer === event.pointerId && viewport.current) {
      viewport.current.scrollLeft = moving.left + moving.x - event.clientX;
      viewport.current.scrollTop = moving.top + moving.y - event.clientY;
      return;
    }
    const active = drag.current;
    if (!active || active.pointer !== event.pointerId) {
      setHover(hitTest(shown, now));
      return;
    }
    const dx = snap(now.x - active.start.x, grid),
      dy = snap(now.y - active.start.y, grid);
    if (
      !active.moved &&
      Math.hypot(now.x - active.start.x, now.y - active.start.y) < 2 * 64 * ratio
    )
      return;
    active.moved = true;
    pending.current = active.handle
      ? transformDrag(
          active.level,
          active.selection,
          active.handle,
          active.start,
          now,
          grid,
          event.shiftKey,
        )
      : active.vertex
        ? polygonEdit(active.level, active.selection, (polygon) => {
            const ring = ringFor(polygon, active.vertex!);
            if (active.moveHole) {
              for (const value of ring) {
                value.x += dx;
                value.y += dy;
              }
              return;
            }
            ring[active.vertex!.index] = {
              x: ring[active.vertex!.index].x + dx,
              y: ring[active.vertex!.index].y + dy,
            };
          })
        : moveSelection(active.level, active.selection, dx, dy, false);
    if (frame.current === null)
      frame.current = requestAnimationFrame(() => {
        frame.current = null;
        if (!pending.current || !drag.current) return;
        setPreview(pending.current);
        setGeometryError(
          drag.current.selection.kind === 'fish'
            ? null
            : polygonError(pending.current, drag.current.selection),
        );
      });
  };
  const end = (event: PointerEvent<SVGSVGElement>, cancelled = false) => {
    pointers.current.delete(event.pointerId);
    if (pinch.current) {
      if (pointers.current.size < 2) pinch.current = null;
      return;
    }
    if (tap.current === event.pointerId) {
      tap.current = null;
      const rect = svg.current?.getBoundingClientRect();
      if (
        !cancelled &&
        rect &&
        event.clientX >= rect.left &&
        event.clientY >= rect.top &&
        event.clientX <= rect.left + rect.width &&
        event.clientY <= rect.top + rect.height
      ) {
        const position = point(event);
        if (pick) place({ stamp: pick, point: position });
        else addVertex(position);
      }
      if (event.pointerType === 'touch') setCursor(null);
      return;
    }
    if (drag.current?.pointer !== event.pointerId && pan.current?.pointer !== event.pointerId)
      return;
    if (!cancelled && drag.current?.pointer === event.pointerId) move(event);
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
    pan.current = null;
    if (!cancelled && pending.current) {
      const problem = drag.current
        ? editIssue(level, pending.current, drag.current.selection)
        : null;
      setGeometryError(problem);
      if (!problem) {
        onCommit(pending.current);
        setPreview(null);
        pending.current = null;
      } else setPreview(pending.current);
    } else {
      pending.current = null;
      setPreview(null);
      setGeometryError(null);
    }
    drag.current = null;
  };
  const keyDown = (event: KeyboardEvent<SVGSVGElement>) => {
    if (event.target !== event.currentTarget || event.altKey) return;
    if (event.code === 'Space') {
      event.preventDefault();
      space.current = true;
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      cancelGesture();
      if (event.shiftKey) onRedo?.();
      else onUndo?.();
      return;
    }
    if (
      (event.ctrlKey || event.metaKey) &&
      event.key.toLowerCase() === 'd' &&
      selected &&
      onDuplicate
    ) {
      event.preventDefault();
      if (!preview && !drawing.length) onDuplicate();
      return;
    }
    if (event.ctrlKey || event.metaKey) return;
    if (
      event.key.toLowerCase() === 'r' &&
      selected &&
      mode === 'move' &&
      !preview &&
      !drawing.length &&
      onRotate
    ) {
      event.preventDefault();
      onRotate();
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      cancelGesture();
      setMode('move');
      onSelect(null);
      onCancelPlacement?.();
      return;
    }
    if (!selected) return;
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      if (mode === 'vertices') {
        if (!vertex) {
          setHint(text('select_vertex'));
          return;
        }
        try {
          const next = removeVertex(shown, selected, vertex),
            problem = editIssue(level, next, selected);
          setGeometryError(problem);
          if (problem) {
            pending.current = next;
            setPreview(next);
          } else {
            onCommit(next);
            cancelGesture();
          }
        } catch (error) {
          setGeometryError(String(error));
        }
      } else {
        cancelGesture();
        onDelete?.();
      }
      return;
    }
    if (preview || drawing.length || pick) return;
    const step = (event.shiftKey ? 1 : grid ? 8 : 5) * 64;
    const movement: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const delta = movement[event.key];
    if (!delta) return;
    event.preventDefault();
    cancelGesture();
    onCommit(moveSelection(level, selected, delta[0], delta[1], false));
  };
  const polygon = selectedPolygon(shown, selected);
  const center =
    selected?.kind === 'tools' ? shown.tools.find((item) => item.id === selected.id) : null;
  const finishContour = () => {
    if (!selected || !polygon || drawing.length < 3) return;
    const next = polygonEdit(shown, selected, (value) => {
      if (mode === 'outer') value.outer = drawing;
      else value.holes.push(drawing);
    });
    const problem = editIssue(level, next, selected);
    setGeometryError(problem);
    if (problem) return;
    onCommit(next);
    cancelGesture();
    setMode('vertices');
  };
  const linkedGates = shown.gates.filter((gate) =>
    selected?.kind === 'gates'
      ? selected.id === gate.id
      : selected?.kind === 'switches' && gate.switch_ids.includes(selected.id),
  );
  const target = draggingPiece ?? (pick && cursor ? { stamp: pick, point: cursor } : null);
  const ghostPlan = target ? planStamp(shown, target, grid, fishHeading, fishCount) : null;
  const ghostInvalid = !!ghostPlan?.issue;
  const name = (value: Selection) => text(objectLabels[value.kind]) + ' ' + value.id;
  return (
    <div className="fatfish-editor-workspace">
      <div className="fatfish-canvas-toolbar">
        <div className="ff-tools-start">
          <button
            type="button"
            disabled={!canUndo}
            onClick={onUndo}
            title={text('undo')}
            aria-label={text('undo')}
          >
            <EditorIcon name="undo" />
            <span>{text('undo')}</span>
          </button>
          <button
            type="button"
            disabled={!canRedo}
            onClick={onRedo}
            title={text('redo')}
            aria-label={text('redo')}
          >
            <EditorIcon name="redo" />
            <span>{text('redo')}</span>
          </button>
        </div>
        <div className="ff-tools-toggles">
          <Toggle
            label={
              <>
                <span className="ff-a11y">{text('snap_to_8_pixel_grid')}</span>
                <span aria-hidden="true" title={text('snap_to_8_pixel_grid')}>
                  <EditorIcon name="grid" />
                  <span>{text('snap_short')}</span>
                </span>
              </>
            }
            checked={grid}
            onChange={(checked) => onGridChange?.(checked)}
          />
          <Toggle
            label={
              <>
                <span className="ff-a11y">{text('show_labels')}</span>
                <span aria-hidden="true" title={text('show_labels')}>
                  <EditorIcon name="digits" />
                  <span>{text('labels_short')}</span>
                </span>
              </>
            }
            checked={labels}
            onChange={setLabels}
          />
        </div>
        <div className="fatfish-zoom">
          <button
            type="button"
            aria-label={text('zoom_out')}
            title={text('zoom_out')}
            disabled={zoom <= 1}
            onClick={() => scale(zoom / 1.25)}
          >
            −
          </button>
          <button
            type="button"
            aria-label={text('fit_screen')}
            title={text('fit_screen')}
            onClick={() => scale(1)}
          >
            <EditorIcon name="fit" />
            <span>{Math.round(zoom * 100)}%</span>
          </button>
          <button
            type="button"
            aria-label={text('zoom_in')}
            title={text('zoom_in')}
            disabled={zoom >= 4}
            onClick={() => scale(zoom * 1.25)}
          >
            +
          </button>
        </div>
      </div>
      <div className="fatfish-canvas-wrap">
        <div className="fatfish-player__viewport fatfish-editor-viewport" ref={viewport}>
          <div
            className="fatfish-level-stage"
            style={{ width: `calc(min(100cqw, 100cqh * 736 / 816) * ${zoom})` }}
          >
            <span className="fatfish-workbench-label">{text('workbench')}</span>
            <FatFishCanvas
              level={shown}
              selectedTool={selected?.kind === 'tools' ? selected.id : null}
              decorative
              bowlLabel={bowlLabel}
            />
            <svg
              ref={svg}
              role="img"
              aria-label={text('canvas_label')}
              className="fatfish-level-map"
              tabIndex={0}
              data-mode={pick ? 'place' : mode}
              viewBox={WORKSPACE_VIEW_BOX}
              onKeyDown={keyDown}
              onPointerDownCapture={capture}
              onPointerDown={down}
              onPointerMove={move}
              onPointerLeave={() => {
                if (!drag.current) {
                  setHover(null);
                  setCursor(null);
                }
              }}
              onPointerUp={end}
              onPointerCancel={(event) => end(event, true)}
              onLostPointerCapture={(event) => end(event, true)}
              onContextMenu={(event) => event.preventDefault()}
            >
              <defs>
                <pattern
                  id="fatfish-grid"
                  width={GRID / 64}
                  height={GRID / 64}
                  patternUnits="userSpaceOnUse"
                >
                  <path
                    d={'M ' + GRID / 64 + ' 0 L 0 0 0 ' + GRID / 64}
                    fill="none"
                    stroke="#476b7938"
                    strokeWidth="0.4"
                  />
                </pattern>
              </defs>
              {grid && (
                <rect x="-128" y="-128" width="736" height="816" fill="url(#fatfish-grid)" />
              )}
              {linkedGates.flatMap((gate) =>
                gate.switch_ids.map((id) => {
                  const from = selectionCenter(shown, { kind: 'gates', id: gate.id }),
                    to = selectionCenter(shown, { kind: 'switches', id });
                  return (
                    <line
                      key={gate.id + ':' + id}
                      className="fatfish-control-link"
                      x1={px(from.x)}
                      y1={px(from.y)}
                      x2={px(to.x)}
                      y2={px(to.y)}
                      stroke="#7554a5"
                      strokeWidth="2"
                      strokeDasharray="6 5"
                      pointerEvents="none"
                    />
                  );
                }),
              )}
              {shapeKinds.flatMap((kind) =>
                shown[kind].map((item) => {
                  const poly =
                    kind === 'tools'
                      ? (() => {
                          const tool = shown.tools.find((candidate) => candidate.id === item.id)!;
                          return translatePolygon(tool.polygon, tool.x, tool.y);
                        })()
                      : item.polygon;
                  const active = selected?.kind === kind && selected.id === item.id,
                    over = hover?.kind === kind && hover.id === item.id;
                  const invalid =
                    (active && !!geometryError) ||
                    issues.some(
                      (issue) => issue.selection?.kind === kind && issue.selection.id === item.id,
                    );
                  const linked =
                    kind === 'gates' && linkedGates.some((gate) => gate.id === item.id);
                  const x = Math.min(...poly.outer.map((p) => px(p.x))),
                    y = Math.min(...poly.outer.map((p) => px(p.y)));
                  return (
                    <g key={kind + '-' + item.id} data-invalid={invalid || undefined}>
                      <path
                        d={polygonPath(poly)}
                        fillRule="evenodd"
                        fill={invalid ? '#cf263d' : colors[kind]}
                        fillOpacity={active || invalid || linked ? 0.16 : 0}
                        stroke={
                          invalid
                            ? '#cf263d'
                            : active || over || linked
                              ? colors[kind]
                              : 'transparent'
                        }
                        strokeWidth={active || invalid ? 3 : 1.5}
                      />
                      {labels && (
                        <g
                          className="fatfish-object-label"
                          pointerEvents="none"
                          transform={'translate(' + x + ' ' + (y - 5) + ')'}
                        >
                          <text>#{item.id}</text>
                        </g>
                      )}
                    </g>
                  );
                }),
              )}
              {polygon &&
                mode === 'vertices' &&
                [polygon.outer, ...polygon.holes].flatMap((ring, ringIndex) =>
                  ring.map((value, index) => {
                    const address = { hole: ringIndex === 0 ? null : ringIndex - 1, index },
                      next = ring[(index + 1) % ring.length];
                    return (
                      <line
                        key={ringIndex + ':' + index}
                        className="fatfish-geometry-mode"
                        x1={px(value.x + (center?.x ?? 0))}
                        y1={px(value.y + (center?.y ?? 0))}
                        x2={px(next.x + (center?.x ?? 0))}
                        y2={px(next.y + (center?.y ?? 0))}
                        stroke="transparent"
                        strokeWidth={12}
                        onPointerDown={(event) => {
                          event.stopPropagation();
                          const at = point(event);
                          try {
                            const changed = insertVertex(shown, selected!, address, {
                              x: at.x - (center?.x ?? 0),
                              y: at.y - (center?.y ?? 0),
                            });
                            const problem = editIssue(level, changed, selected!);
                            setVertex({ ...address, index: index + 1 });
                            setGeometryError(problem);
                            if (problem) {
                              pending.current = changed;
                              setPreview(changed);
                            } else {
                              onCommit(changed);
                              pending.current = null;
                              setPreview(null);
                            }
                          } catch (error) {
                            setGeometryError(String(error));
                          }
                        }}
                      />
                    );
                  }),
                )}
              {polygon &&
                mode === 'vertices' &&
                [polygon.outer, ...polygon.holes].flatMap((ring, ringIndex) =>
                  ring.map((value, index) => {
                    const address = { hole: ringIndex === 0 ? null : ringIndex - 1, index };
                    return (
                      <circle
                        key={ringIndex + ':' + index}
                        className="fatfish-geometry-mode"
                        cx={px(value.x + (center?.x ?? 0))}
                        cy={px(value.y + (center?.y ?? 0))}
                        r={5}
                        fill={
                          vertex?.hole === address.hole && vertex.index === index
                            ? '#fba928'
                            : '#fff'
                        }
                        stroke="#145f85"
                        aria-label={text('vertex') + ' ' + (ringIndex + 1) + ':' + (index + 1)}
                        onPointerDown={(event) => {
                          event.stopPropagation();
                          svg.current?.focus({ preventScroll: true });
                          setVertex(address);
                          drag.current = {
                            pointer: event.pointerId,
                            selection: selected!,
                            start: point(event),
                            level: shown,
                            vertex: address,
                            moveHole: moveHole && address.hole !== null,
                          };
                        }}
                      />
                    );
                  }),
                )}
              {!!drawing.length && (
                <polyline
                  points={drawing
                    .map(
                      (value) =>
                        px(value.x + (center?.x ?? 0)) + ',' + px(value.y + (center?.y ?? 0)),
                    )
                    .join(' ')}
                  fill="none"
                  stroke={geometryError ? '#cf263d' : '#db5d34'}
                  strokeWidth={2}
                />
              )}
              {shown.fish.map((fish) => (
                <g key={fish.id} transform={'translate(' + px(fish.x) + ' ' + px(fish.y) + ')'}>
                  <path
                    d={fishPath}
                    fill={fishCollision(shown, fish) ? '#d2223b88' : '#227bb216'}
                    stroke={
                      selected?.kind === 'fish' && selected.id === fish.id
                        ? '#122d44'
                        : fishCollision(shown, fish)
                          ? '#d2223b'
                          : '#24577788'
                    }
                    strokeWidth={2}
                  />
                  <path
                    d="M 0 0 L 16 0 M 12 -4 L 16 0 L 12 4"
                    transform={'rotate(' + (fish.heading * 360) / 4096 + ')'}
                    stroke="white"
                    fill="none"
                    strokeWidth={2}
                  />
                  {labels && (
                    <text className="fatfish-object-label" y="-18">
                      {fish.id}
                    </text>
                  )}
                </g>
              ))}
              {selected &&
              mode === 'move' &&
              !pick &&
              shown[selected.kind].some((item) => item.id === selected.id) ? (
                <TransformHandles
                  box={selectionBounds(shown, selected)}
                  level={level}
                  selection={selected}
                  ratio={ratio}
                  canResize={selected.kind !== 'fish'}
                />
              ) : null}
              {ghostPlan?.shape ? (
                <path
                  className="fatfish-placement-ghost"
                  pointerEvents="none"
                  d={polygonPath(ghostPlan.shape)}
                  fill={ghostInvalid ? '#de483a5e' : '#1a917b5e'}
                  stroke={ghostInvalid ? '#b21635' : '#096555'}
                  strokeWidth={2}
                  strokeDasharray="6 3"
                  data-invalid={ghostInvalid}
                />
              ) : null}
              {ghostPlan?.fish.map((ghost, i) => (
                <g
                  key={i}
                  className="fatfish-placement-ghost"
                  data-invalid={ghostInvalid}
                  pointerEvents="none"
                  transform={'translate(' + px(ghost.x) + ' ' + px(ghost.y) + ')'}
                >
                  <path
                    d={fishPath}
                    fill={ghostInvalid ? '#e1495577' : '#397fbc88'}
                    stroke={ghostInvalid ? '#b21635' : '#174f81'}
                    strokeWidth={2}
                  />
                  <path
                    d="M -6 0 L 20 0 M 14 -5 L 20 0 L 14 5"
                    transform={'rotate(' + (fishHeading * 360) / 4096 + ')'}
                    fill="none"
                    stroke="white"
                    strokeWidth={2}
                  />
                </g>
              ))}
              {cursor && (geometryError || ghostInvalid || (hover && !pick)) && (
                <text
                  className={
                    'fatfish-cursor-hint' + (geometryError || ghostInvalid ? ' is-error' : '')
                  }
                  pointerEvents="none"
                  x={Math.max(-115, Math.min(360, px(cursor.x) + 12))}
                  y={Math.max(-110, px(cursor.y) - 20)}
                >
                  {geometryError
                    ? describeIssue(geometryError, text)
                    : ghostInvalid
                      ? text(ghostPlan?.issue ?? 'placement_collision')
                      : hover
                        ? name(hover)
                        : ''}
                </text>
              )}
            </svg>
          </div>
        </div>
      </div>
      <div className="ff-map-controls">
        {pick && (
          <div className="fatfish-placement-notice" role="status">
            {pick.kind === 'fish'
              ? text('place_row_caption', {
                  count: Math.min(fishCount, limits.fish - level.fish.length),
                })
              : text('select_location', {
                  name: pick.resourceKey
                    ? text(toolCopy[pick.resourceKey])
                    : text(objectLabels[pick.kind]),
                })}{' '}
            <button type="button" onClick={onCancelPlacement}>
              {text('stop_placement')}
            </button>
          </div>
        )}

        {polygon && !pick ? (
          <div className="fatfish-modes" role="group" aria-label={text('editor_modes')}>
            {(
              [
                ['move', 'move_object'],
                ['vertices', 'edit_vertices'],
                ['outer', 'draw_outer_contour'],
                ['hole', 'draw_hole'],
              ] as const
            ).map(([value, key]) => (
              <button
                type="button"
                key={value}
                className={value === 'move' ? '' : 'fatfish-geometry-mode'}
                aria-pressed={mode === value}
                disabled={
                  value !== 'move' && (!polygon || (value === 'hole' && polygon.holes.length >= 8))
                }
                title={!polygon && value !== 'move' ? text('select_shape') : undefined}
                onClick={() => {
                  cancelGesture();
                  onCancelPlacement?.();
                  setMode(value);
                }}
              >
                {text(key)}
              </button>
            ))}
          </div>
        ) : null}
        {!polygon && !pick ? (
          <p className="muted">
            {selected?.kind === 'fish' ? text('rotate_hint') : text('tap_add')}
          </p>
        ) : null}
        {polygon && !pick && mode === 'vertices' && (
          <div className="fatfish-geometry-mode">
            <Toggle label={text('move_selected_hole')} checked={moveHole} onChange={setMoveHole} />
          </div>
        )}
        {polygon && !pick && (mode === 'outer' || mode === 'hole') && (
          <div className="fatfish-actions fatfish-geometry-mode">
            <button type="button" disabled={drawing.length < 3} onClick={finishContour}>
              {text('finish_contour')}
            </button>
            <button
              type="button"
              onClick={() => {
                cancelGesture();
                setMode('vertices');
              }}
            >
              {text('cancel_contour')}
            </button>
          </div>
        )}
      </div>
      {hint && <p role="status">{hint}</p>}
      {geometryError && (
        <div className="fatfish-error" role="alert">
          <p>{describeIssue(geometryError, text)}</p>
          <button type="button" onClick={cancelGesture}>
            {text('discard_preview')}
          </button>
          <Fold plain title={text('technical_details')}>
            {geometryError}
          </Fold>
        </div>
      )}
    </div>
  );
}
