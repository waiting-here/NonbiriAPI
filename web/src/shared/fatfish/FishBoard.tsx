import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useActivityText } from '@shared/limitedactivities/copy';
import { Icon } from '@shared/components/Icon';
import { containsPolygon, pointInRing, translatePolygon } from './engine/geometry';
import { type EngineState, type Level, type Point, type Polygon, type Tool } from './engine/types';
import { toolIcon } from './art';
import { FatFishCanvas } from './FatFishCanvas';
import {
  clampWorkspace,
  toolPosition,
  workspacePoint,
  WORKSPACE_WIDTH,
  WORKSPACE_HEIGHT,
} from './workspace';
import type { SceneOptions } from './scene';

export interface FishControls {
  readonly canPlay: boolean;
  place(toolID: number, x: number, y: number): Promise<void>;
  returnTool(toolID: number): Promise<void>;
}
interface Props {
  level: Level;
  state: EngineState | null;
  controls: FishControls;
  active: boolean;
  onError(error: unknown): void;
  onDragging(dragging: boolean): void;
  children?: React.ReactNode;
  trails?: SceneOptions['trails'];
}
type Placement = { id: number; x: number; y: number };
type Gesture = { pointerID: number; startX: number; startY: number; bounds: DOMRect } & (
  | { kind: 'pan'; from: Point }
  | { kind: 'piece' | 'tap'; id: number; dx: number; dy: number; moved: boolean }
);

const toolLabels = {
  barrier: 'common.spaceKeycap',
  memory: 'common.memoryModule',
  fan: 'common.inferenceCard',
  light: 'common.coolingFins',
  cup: 'common.cachePuck',
} as const;

function edgeDistance(polygon: Polygon, point: Point): number {
  if (polygon.holes.some((hole) => pointInRing(hole, point) >= 0)) return Infinity;
  let distance = Infinity;
  for (const [index, a] of polygon.outer.entries()) {
    const b = polygon.outer[(index + 1) % polygon.outer.length];
    const dx = b.x - a.x,
      dy = b.y - a.y;
    const f =
      dx || dy
        ? Math.max(
            0,
            Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / (dx * dx + dy * dy)),
          )
        : 0;
    distance = Math.min(distance, Math.hypot(a.x + f * dx - point.x, a.y + f * dy - point.y));
  }
  return distance;
}

// An exact hit always beats another piece's enlarged touch target.
function pick(
  tools: Tool[],
  positions: Point[],
  selected: number | null,
  point: Point,
  radius: number,
) {
  let nearest = radius,
    match: number | null = null;
  const indexes = tools
    .map((_, i) => i)
    .reverse()
    .sort((a, b) => Number(tools[b].id === selected) - Number(tools[a].id === selected));
  for (const index of indexes) {
    const tool = tools[index],
      pos = positions[index];
    const shape = translatePolygon(tool.polygon, pos.x, pos.y);
    if (containsPolygon(shape, point)) return index;
    const d = edgeDistance(shape, point);
    if (d < nearest) {
      nearest = d;
      match = index;
    }
  }
  return match;
}
const center: Point = { x: 0, y: 0 };
const distance = (grip: Gesture, x: number, y: number) =>
  Math.hypot(x - grip.startX, y - grip.startY);

export function FishBoard({
  level,
  state,
  controls,
  active,
  onError,
  onDragging,
  children,
  trails,
}: Props) {
  const text = useActivityText();
  const keyboardID = useId();
  const canvas = useRef<HTMLCanvasElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const pending = useRef<Placement | null>(null);
  const scheduled = useRef<number | null>(null);
  const last = useRef<Placement | null>(null);
  const [selection, setSelection] = useState<number | null>(null);
  const [placing, setPlacing] = useState(false);
  const [preview, setPreview] = useState<Placement | null>(null);
  const [zoomed, setZoomed] = useState(false);
  const [pan, setPan] = useState<Point>(center);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const tools = level.tools;
  const positions = tools.map((tool, index) =>
    toolPosition(
      tool,
      index,
      state?.tools.find((other) => other.id === tool.id),
    ),
  );
  const selected = tools.findIndex((t) => t.id === selection);
  const canPlay = active && controls.canPlay;
  const ready = selected >= 0 && canPlay;
  const discardPending = useCallback(() => {
    if (scheduled.current !== null) cancelAnimationFrame(scheduled.current);
    scheduled.current = null;
    pending.current = null;
  }, []);
  const cancelGesture = useCallback(() => {
    discardPending();
    const held = gesture.current;
    gesture.current = null;
    // A resize can put the pointer outside the window and lose pointerup.
    // Release it now so the board cannot intercept the next tool click.
    const board = canvas.current;
    if (held && board?.hasPointerCapture?.(held.pointerID)) {
      board.releasePointerCapture(held.pointerID);
    }
    last.current = null;
    setPreview(null);
    setPlacing(false);
    onDragging(false);
  }, [discardPending, onDragging]);
  useEffect(() => {
    const hide = () => {
      if (document.visibilityState === 'hidden') cancelGesture();
    };
    window.addEventListener('blur', cancelGesture);
    window.addEventListener('pagehide', cancelGesture);
    document.addEventListener('visibilitychange', hide);
    return () => {
      window.removeEventListener('blur', cancelGesture);
      window.removeEventListener('pagehide', cancelGesture);
      document.removeEventListener('visibilitychange', hide);
      discardPending();
      gesture.current = null;
    };
  }, [cancelGesture, discardPending]);
  useLayoutEffect(() => {
    if (canPlay) return cancelGesture;
  }, [canPlay, cancelGesture]);
  useLayoutEffect(() => {
    const node = viewport.current;
    if (!node || typeof ResizeObserver === 'undefined') return;
    let lastWidth = node.clientWidth,
      lastHeight = node.clientHeight;
    const measure = () => {
      const w = node.clientWidth,
        h = node.clientHeight;
      if (gesture.current && (w !== lastWidth || h !== lastHeight)) cancelGesture();
      lastWidth = w;
      lastHeight = h;
      if (!w || !h) return;
      setSize((current) => (current.w === w && current.h === h ? current : { w, h }));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    measure();
    return () => observer.disconnect();
  }, [cancelGesture]);
  const fit = Math.min(size.w / WORKSPACE_WIDTH, size.h / WORKSPACE_HEIGHT);
  const scale = fit * (zoomed ? 1.55 : 1);
  const constrain = (p: Point) => {
    const mx = Math.max(0, (scale * WORKSPACE_WIDTH - size.w) / 2),
      my = Math.max(0, (scale * WORKSPACE_HEIGHT - size.h) / 2);
    return { x: Math.max(-mx, Math.min(mx, p.x)), y: Math.max(-my, Math.min(my, p.y)) };
  };
  const offset = constrain(pan);
  const centerOn = (p: Point | undefined) => {
    if (!p) return center;
    return { x: (240 * 64 - p.x) * fit * 1.55, y: (280 * 64 - p.y) * fit * 1.55 };
  };
  const toggleZoom = () => {
    cancelGesture();
    setPan(!zoomed && selected >= 0 ? centerOn(positions[selected]) : center);
    setZoomed(!zoomed);
  };
  const select = (id: number | null) => {
    cancelGesture();
    setSelection(id);
    if (zoomed && id !== null) setPan(centerOn(positions[tools.findIndex((t) => t.id === id)]));
  };
  const previewActive =
    preview &&
    canPlay &&
    preview.id === selection &&
    !state?.tools.some(
      (t) => t.id === preview.id && t.placed && t.x === preview.x && t.y === preview.y,
    );
  const inFlight = useRef<Placement | null>(null);
  const send = (p: Placement) => {
    const prior = last.current;
    if (prior && p.id === prior.id && p.x === prior.x && p.y === prior.y) return;
    last.current = p;
    inFlight.current = p;
    void controls
      .place(p.id, p.x, p.y)
      .catch((error: unknown) => {
        if (last.current === p) {
          last.current = null;
          setPreview(null);
        }
        onError(error);
      })
      .finally(() => {
        if (inFlight.current === p) inFlight.current = null;
      });
  };
  const dispatch = (final: boolean) => {
    const p = pending.current;
    if (!p || !controls.canPlay) {
      discardPending();
      return;
    }
    // Paint the latest movement once per frame, even if the prior input
    // is still being saved. A release bypasses both waits.
    setPreview(p);
    if (!final && gesture.current?.kind === 'tap') {
      discardPending();
      return;
    }
    if (!final && inFlight.current) {
      scheduled.current = requestAnimationFrame(() => dispatch(false));
      return;
    }
    discardPending();
    send(p);
  };
  const takeBack = () => {
    if (selection === null || !canPlay) return;
    cancelGesture();
    void controls.returnTool(selection).catch(onError);
  };
  const begin = (point: Point, event: React.PointerEvent<HTMLCanvasElement>) => {
    if (gesture.current) return false;
    const box = event.currentTarget.getBoundingClientRect();
    const start = {
      pointerID: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      bounds: box,
    };
    const radius =
      ((event.pointerType === 'touch' ? 15 : 5) * WORKSPACE_WIDTH) / Math.max(1, box.width);
    const index = pick(tools, positions, selection, point, radius);
    if (placing && ready) {
      gesture.current = { ...start, kind: 'tap', id: selection!, dx: 0, dy: 0, moved: false };
    } else if (index !== null && canPlay) {
      const p = positions[index],
        id = tools[index].id;
      gesture.current = {
        ...start,
        kind: 'piece',
        id,
        dx: p.x - point.x,
        dy: p.y - point.y,
        moved: false,
      };
      setSelection(id);
    } else {
      if (zoomed) {
        gesture.current = { ...start, kind: 'pan', from: offset };
        return true;
      }
      if (index === null) select(null);
      return false;
    }
    last.current = null;
    setPreview(null);
    onDragging(true);
    event.currentTarget.focus({ preventScroll: true });
    return true;
  };
  const move = (event: React.PointerEvent<HTMLCanvasElement>, end = false) => {
    const moving = gesture.current;
    if (moving?.pointerID !== event.pointerId) return;
    const x = event.clientX,
      y = event.clientY;
    if (moving.kind === 'pan') {
      setPan(
        constrain({ x: moving.from.x + x - moving.startX, y: moving.from.y + y - moving.startY }),
      );
      return;
    }
    if (!canPlay) return;
    if (distance(moving, x, y) > 4) moving.moved = true;
    if (!moving.moved && moving.kind !== 'tap') return;
    // The pointer may be released in a new layout before ResizeObserver runs.
    const box = event.currentTarget.getBoundingClientRect();
    if (
      box.width !== moving.bounds.width ||
      box.height !== moving.bounds.height ||
      box.left !== moving.bounds.left ||
      box.top !== moving.bounds.top
    ) {
      cancelGesture();
      return;
    }
    const point = workspacePoint(x, y, box);
    const position = clampWorkspace({ x: point.x + moving.dx, y: point.y + moving.dy });
    pending.current = { id: moving.id, ...position };
    if (end) dispatch(true);
    else if (scheduled.current === null)
      scheduled.current = requestAnimationFrame(() => dispatch(false));
  };
  const release = (event: React.PointerEvent<HTMLCanvasElement>, cancelled = false) => {
    if (gesture.current?.pointerID !== event.pointerId) return;
    if (cancelled) {
      cancelGesture();
      return;
    }
    move(event, true);
    gesture.current = null;
    onDragging(false);
    setPlacing(false);
  };
  const key = (name: string, shift: boolean) => {
    if (name === 'Escape') {
      select(null);
      return;
    }
    if (!canPlay || gesture.current) return;
    if (name.toLowerCase() === 'n') {
      if (tools.length) select(tools[(selected + 1) % tools.length].id);
      return;
    }
    if (!ready) return;
    if (name === 'Backspace' || name === 'Delete') {
      takeBack();
      return;
    }
    const p = last.current?.id === selection ? last.current : positions[selected];
    const step = (shift ? 2 : 10) * 64;
    const x = p.x + (name === 'ArrowLeft' ? -step : name === 'ArrowRight' ? step : 0);
    const y = p.y + (name === 'ArrowUp' ? -step : name === 'ArrowDown' ? step : 0);
    const placed = { id: selection!, ...clampWorkspace({ x, y }) };
    setPreview(placed);
    send(placed);
    if (zoomed) setPan(centerOn(placed));
  };
  return (
    <>
      <div
        className="fatfish-player__viewport"
        data-zoomed={zoomed}
        data-placing={placing}
        ref={viewport}
      >
        <div
          className="fatfish-player__board"
          style={
            scale > 0
              ? {
                  width: scale * WORKSPACE_WIDTH,
                  height: scale * WORKSPACE_HEIGHT,
                  left: 'calc(50% + ' + offset.x + 'px)',
                  top: 'calc(50% + ' + offset.y + 'px)',
                }
              : undefined
          }
        >
          <FatFishCanvas
            canvasRef={canvas}
            level={level}
            state={state}
            selectedTool={selection}
            preview={previewActive ? preview : null}
            trails={trails}
            keyboardHelpID={keyboardID}
            onPointerDown={begin}
            onPointerMove={(event) => move(event)}
            onPointerEnd={(event) => release(event)}
            onPointerCancel={(event) => release(event, true)}
            onKeyDown={key}
          />
        </div>
        {children}
      </div>
      {tools.length > 0 ? (
        <div
          className="ff-kit"
          role="group"
          aria-label={text('common.chooseAPieceOrDragItDirectly')}
        >
          {tools.map((tool, index) => {
            const key = toolLabels[tool.resource_key as keyof typeof toolLabels];
            const icon = toolIcon(tool.resource_key);
            return (
              <button
                key={tool.id}
                type="button"
                className="ff-kit-piece"
                data-piece-id={tool.id}
                aria-pressed={tool.id === selection}
                onClick={() => {
                  select(tool.id === selection ? null : tool.id);
                  canvas.current?.focus({ preventScroll: true });
                }}
              >
                {icon ? (
                  <img src={'/assets/fatfish/svg/' + icon + '.svg'} alt="" draggable={false} />
                ) : (
                  <span />
                )}
                <span>{key ? text(key) : text('common.piece')}</span>
                <small>{index + 1}</small>
              </button>
            );
          })}
          <p>{text('fish.toolHint')}</p>
        </div>
      ) : null}
      <div className="fatfish-player__equipment">
        {tools.length > 0 && (
          <>
            <label className="fatfish-player__selection">
              <span className="ff-sr">{text('common.chooseAPieceOrDragItDirectly')}</span>
              <select
                value={selected >= 0 ? selection! : ''}
                onChange={(event) =>
                  select(event.target.value === '' ? null : Number(event.target.value))
                }
              >
                <option value="">{text('common.noneSelected')}</option>
                {tools.map((tool, index) => {
                  const name = toolLabels[tool.resource_key as keyof typeof toolLabels];
                  return (
                    <option key={tool.id} value={tool.id}>
                      {index + 1}. {name ? text(name) : text('common.piece')}
                    </option>
                  );
                })}
              </select>
            </label>
            <button
              type="button"
              aria-pressed={placing}
              disabled={!ready}
              onClick={() => {
                setPlacing(!placing);
                canvas.current?.focus({ preventScroll: true });
              }}
            >
              {text('fish.moveByTap')}
            </button>
            <button type="button" disabled={!ready} onClick={takeBack}>
              {text('common.returnTool')}
            </button>
          </>
        )}
        <button
          type="button"
          className="ff-zoom"
          aria-label={text(zoomed ? 'common.fitScreen' : 'common.enlargeField')}
          title={text(zoomed ? 'common.fitScreen' : 'common.enlargeField')}
          aria-pressed={zoomed}
          onClick={toggleZoom}
        >
          <Icon name="viewfinder" />
          <span>{text(zoomed ? 'common.fitScreen' : 'common.enlargeField')}</span>
        </button>
        <span id={keyboardID} className="ff-sr">
          {text('common.keyboardFocusTheFieldPressNTo')}
        </span>
        {placing || zoomed ? (
          <span className="ff-aim-note">{text(placing ? 'fish.placing' : 'fish.zoomHelp')}</span>
        ) : null}
      </div>
    </>
  );
}
