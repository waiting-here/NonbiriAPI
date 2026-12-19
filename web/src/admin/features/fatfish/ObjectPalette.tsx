import { releaseCapture, usePointerInterruption } from '@shared/fatfish/usePointerInterruption';
import { useCallback, useId, useRef, useState, type PointerEvent, type RefObject } from 'react';
import { Toggle } from '@shared/components/ui';
import { toolIcon, toolNames } from '@shared/fatfish/art';
import type { Level } from '@shared/fatfish/engine/types';
import { HeadingInput } from './HeadingInput';
import { objectLabels } from './editorState';
import { limits, objectKinds } from './layoutObjects';
import type { LevelCanvasHandle } from './LevelCanvas';
import type { Stamp } from './placement';
import { useFatFishText, toolCopy } from './copy';

const tools = Object.keys(toolNames);
const skins = {
  fish: '',
  solids: 'router-wedge',
  hazards: 'offline-pool',
  bowls: 'rice-goal',
  switches: 'switch-off',
  gates: 'gate-closed',
  directions: 'rice-arrow',
};

export function ObjectPalette({
  canvas,
  level,
  armed,
  pick,
  onPick,
  onArm,
  count,
  heading,
  onCount,
  onHeading,
  disabled,
}: {
  canvas: RefObject<LevelCanvasHandle | null>;
  level: Level;
  armed: boolean;
  pick: Stamp | null;
  onPick(item: Stamp): void;
  onArm(active: boolean): void;
  count: number;
  heading: number;
  onCount(count: number): void;
  onHeading(heading: number): void;
  disabled: boolean;
}) {
  const text = useFatFishText();
  const trayId = useId();
  const [expanded, setExpanded] = useState(false);
  const contact = useRef<{
    id: number;
    source: HTMLButtonElement;
    startX: number;
    startY: number;
    drag: boolean;
    stamp: Stamp;
  } | null>(null);
  const skipClick = useRef(false);
  const interrupt = useCallback(() => {
    const pressed = contact.current;
    if (!pressed) return;
    contact.current = null;
    skipClick.current = true;
    releaseCapture(pressed.source, pressed.id);
    if (pressed.drag) canvas.current?.drop(null, pressed.startX, pressed.startY, true);
  }, [canvas]);
  usePointerInterruption(interrupt);
  const start = (e: PointerEvent<HTMLButtonElement>, stamp: Stamp) => {
    if (!e.isPrimary || e.button !== 0 || contact.current) return;
    skipClick.current = false;
    contact.current = {
      id: e.pointerId,
      source: e.currentTarget,
      startX: e.clientX,
      startY: e.clientY,
      drag: false,
      stamp,
    };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const move = (e: PointerEvent<HTMLButtonElement>) => {
    const held = contact.current;
    if (!held || held.id !== e.pointerId) return;
    if (!held.drag && Math.hypot(held.startX - e.clientX, held.startY - e.clientY) < 6) return;
    held.drag = true;
    canvas.current?.drop(held.stamp, e.clientX, e.clientY, false);
  };
  const stop = (e: PointerEvent<HTMLButtonElement>, cancel = false) => {
    const held = contact.current;
    if (!held || held.id !== e.pointerId) return;
    contact.current = null;
    if (!held.drag) return;
    skipClick.current = true;
    canvas.current?.drop(cancel ? null : held.stamp, e.clientX, e.clientY, true);
  };
  const tile = (item: Stamp) => {
    const { kind, resourceKey } = item;
    const icon = kind === 'tools' ? toolIcon(resourceKey!) : skins[kind];
    const name = resourceKey ? text(toolCopy[resourceKey]) : text(objectLabels[kind]);
    const pressed =
      kind === 'fish' || armed
        ? pick?.kind === kind && pick?.resourceKey === resourceKey
        : undefined;
    return (
      <button
        type="button"
        key={resourceKey ?? kind}
        className="ff-palette-piece"
        data-part={resourceKey ?? kind}
        title={name}
        aria-label={resourceKey ? name : text('add') + ' ' + name}
        disabled={level[kind].length >= limits[kind]}
        aria-pressed={pressed}
        onPointerDown={(event) => start(event, item)}
        onPointerMove={move}
        onPointerUp={(event) => stop(event)}
        onLostPointerCapture={(event) => stop(event, true)}
        onPointerCancel={(event) => stop(event, true)}
        onClick={(event) => {
          if (skipClick.current && event.detail) {
            skipClick.current = false;
            return;
          }
          onPick(item);
        }}
      >
        {icon ? (
          <img alt="" src={'/assets/fatfish/svg/' + icon + '.svg'} draggable={false} />
        ) : (
          <span className="ff-fish-swatch" aria-hidden="true" />
        )}
        <span>{name}</span>
      </button>
    );
  };
  return (
    <aside className="fatfish-palette" inert={disabled} aria-label={text('add')}>
      <div className="ff-palette-heading">
        <h3>{text('draw_place')}</h3>
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={trayId}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded
            ? text('collapse_pieces')
            : text('all_pieces', { count: objectKinds.length + tools.length })}
        </button>
        <Toggle label={text('select_place')} checked={armed} onChange={onArm} />
      </div>
      <div id={trayId} className="ff-tile-tray" data-expanded={expanded || undefined}>
        <div className="fatfish-palette-buttons">{objectKinds.map((kind) => tile({ kind }))}</div>
        <h4>{text('add_movable_pieces')}</h4>
        <div className="fatfish-tool-palette" role="group" aria-label={text('add_movable_pieces')}>
          {tools.map((resourceKey) => tile({ kind: 'tools', resourceKey }))}
        </div>
      </div>
      {pick?.kind === 'fish' ? (
        <div className="ff-shoal">
          <HeadingInput
            extra={
              <label>
                {text('row_size')}
                <select value={count} onChange={(e) => onCount(Number(e.target.value))}>
                  {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </label>
            }
            label={text('new_fish_heading')}
            value={heading}
            onChange={onHeading}
          />
        </div>
      ) : null}
    </aside>
  );
}
