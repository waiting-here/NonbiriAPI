import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useActivityText } from '@shared/limitedactivities/copy';
import { normalizeLevel } from './engine/canonical';
import type { EngineState, Level, Point } from './engine/types';
import {
  drawableDraft,
  drawFishFloor,
  drawFatFishScene,
  newFishMotion,
  type SceneOptions,
} from './scene';
import { workspacePoint, WORKSPACE_WIDTH, WORKSPACE_HEIGHT } from './workspace';
import { loadFatFishArt, type FatFishArt } from './art';

const width = WORKSPACE_WIDTH / 64;
const height = WORKSPACE_HEIGHT / 64;
export function FatFishCanvas({
  level,
  state,
  preview,
  trails,
  canvasRef,
  selectedTool,
  decorative = false,
  bowlLabel,
  keyboardHelpID,
  onPointerDown,
  onPointerMove,
  onPointerEnd,
  onPointerCancel,
  onKeyDown,
}: {
  level: Level;
  state?: EngineState | null;
  preview?: SceneOptions['preview'];
  trails?: SceneOptions['trails'];
  canvasRef?: React.RefObject<HTMLCanvasElement | null>;
  selectedTool?: number | null;
  decorative?: boolean;
  bowlLabel?: (required: number, capacity: number) => string;
  keyboardHelpID?: string;
  onPointerDown?: (point: Point, event: React.PointerEvent<HTMLCanvasElement>) => boolean | void;
  onPointerMove?: (event: React.PointerEvent<HTMLCanvasElement>) => void;
  onPointerEnd?: (event: React.PointerEvent<HTMLCanvasElement>) => void;
  onPointerCancel?: (event: React.PointerEvent<HTMLCanvasElement>) => void;
  onKeyDown?: (key: string, shift: boolean) => void;
}) {
  const text = useActivityText();
  const fallback = useRef<HTMLCanvasElement>(null);
  const ref = canvasRef ?? fallback;
  const motion = useRef(newFishMotion());
  const [reduced, setReduced] = useState(
    () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false,
  );
  useEffect(() => {
    const query = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const changed = () => setReduced(query?.matches ?? false);
    query?.addEventListener?.('change', changed);
    return () => query?.removeEventListener?.('change', changed);
  }, []);
  useLayoutEffect(() => {
    motion.current = newFishMotion();
  }, [level]);
  // Draft previews remain editable while validation errors are being fixed.
  // A playable level must still pass the canonical protocol validator.
  const normalized = useMemo(
    () => (decorative ? drawableDraft(level) : normalizeLevel(level)),
    [level, decorative],
  );
  const [art, setArt] = useState<FatFishArt | null>(null);
  useEffect(() => {
    let live = true;
    void loadFatFishArt().then((value) => {
      if (live) setArt(value);
    });
    return () => {
      live = false;
    };
  }, []);
  const [pixels, setPixels] = useState({ width, height });
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || typeof ResizeObserver === 'undefined') return;
    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const density = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
      if (rect.width <= 0) return;
      const w = Math.min(2208, Math.round(rect.width * density));
      setPixels((current) =>
        current.width === w ? current : { width: w, height: Math.round((w * height) / width) },
      );
    };
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    resize();
    return () => observer.disconnect();
  }, [ref]);
  // A live board reuses its opaque floor between moves. Preview cards
  // draw once and don't need a second full-size canvas.
  const interactive = Boolean(onPointerDown);
  const floor = useRef<HTMLCanvasElement | null>(null);
  useLayoutEffect(() => {
    if (!interactive || !art) return;
    const surface = document.createElement('canvas');
    surface.width = pixels.width;
    surface.height = pixels.height;
    const ctx = surface.getContext('2d');
    if (!ctx) return;
    const sx = pixels.width / width,
      sy = pixels.height / height;
    ctx.setTransform(sx, 0, 0, sy, 128 * sx, 128 * sy);
    drawFishFloor(ctx, art);
    floor.current = surface;
    return () => {
      floor.current = null;
      surface.width = surface.height = 0;
    };
  }, [interactive, art, pixels]);
  useLayoutEffect(() => {
    const ctx = ref.current?.getContext('2d');
    if (ctx) {
      const sx = pixels.width / width,
        sy = pixels.height / height;
      ctx.setTransform(sx, 0, 0, sy, 128 * sx, 128 * sy);
      drawFatFishScene(ctx, normalized, state, art, selectedTool, bowlLabel, {
        preview,
        trails,
        motion: motion.current,
        floor: floor.current,
        reducedMotion: reduced,
      });
    }
  }, [normalized, state, art, selectedTool, pixels, bowlLabel, preview, reduced, ref, trails]);
  const point = (event: React.PointerEvent<HTMLCanvasElement>): Point => {
    const rect = event.currentTarget.getBoundingClientRect();
    return workspacePoint(event.clientX, event.clientY, rect);
  };
  return (
    <canvas
      ref={ref}
      className="fatfish-canvas"
      width={pixels.width}
      height={pixels.height}
      data-fish-board={onPointerDown ? '' : undefined}
      role={decorative ? 'presentation' : 'img'}
      aria-label={decorative ? undefined : text('fish.field')}
      aria-describedby={onKeyDown ? keyboardHelpID : undefined}
      aria-hidden={decorative || undefined}
      tabIndex={!decorative && onKeyDown ? 0 : undefined}
      style={{
        touchAction: onPointerDown ? 'none' : 'auto',
        pointerEvents: decorative ? 'none' : undefined,
      }}
      onKeyDown={(event) => {
        if (!onKeyDown || event.altKey || event.metaKey || event.ctrlKey) return;
        if (
          [
            'ArrowUp',
            'ArrowDown',
            'ArrowLeft',
            'ArrowRight',
            'Backspace',
            'Delete',
            'Escape',
          ].includes(event.key) ||
          event.key.toLowerCase() === 'n'
        ) {
          event.preventDefault();
          event.stopPropagation();
          onKeyDown?.(event.key, event.shiftKey);
        }
      }}
      onPointerDown={(event) => {
        if (!onPointerDown || !event.isPrimary || event.button !== 0) return;
        if (onPointerDown(point(event), event) !== false) {
          try {
            event.currentTarget.setPointerCapture?.(event.pointerId);
          } catch {
            onPointerCancel?.(event);
          }
        }
      }}
      onPointerMove={(event) => {
        if (event.isPrimary) onPointerMove?.(event);
      }}
      onPointerUp={(event) => onPointerEnd?.(event)}
      onPointerCancel={(event) => onPointerCancel?.(event)}
      onLostPointerCapture={(event) => onPointerCancel?.(event)}
      onContextMenu={(event) => {
        if (onPointerDown) event.preventDefault();
      }}
    />
  );
}
