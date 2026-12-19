import { historyReducer } from './history';
import { materialize, planStamp } from './placement';
import { describe, it, expect } from 'vitest';
import {
  blankLevel,
  cloneLevel,
  localValidation,
  moveSelection,
  rect,
  shapeAt,
  unit,
} from './draft';
import { nearestPlacement, selectionBounds } from './editorState';
import { duplicate, addObject, withFish, removeObject } from './layoutObjects';
import { transformDrag, transformItem, rotationSide } from './transformItem';
import { Engine } from '@shared/fatfish/engine/engine';

const middle = { x: unit(240), y: unit(280) };
describe('draft layout', () => {
  it('gives a new untouched board a reachable, visible goal', () => {
    const engine = new Engine(blankLevel(), new Uint8Array(32));
    while (!engine.terminal && engine.tick < 900) engine.step();
    expect(engine.result()).toMatchObject({ stars: 3, passed: true });
  });
  it.each([true, false])(
    'spaces long pieces with an unrelated invalid capacity = %s',
    (invalid) => {
      let draft = blankLevel();
      if (invalid) draft.bowls[0].capacity = 2;
      const centers = [];
      for (let i = 0; i < 6; i++) {
        const { level, selection } = addObject(draft, 'tools', 'memory');
        draft = nearestPlacement(level, selection, middle);
        const current = selectionBounds(draft, selection);
        for (const other of centers)
          expect(
            Math.abs(current.x - other.x) >= current.width ||
              Math.abs(current.y - other.y) >= current.height,
          ).toBe(true);
        centers.push(current);
      }
      expect(!!localValidation(draft)).toBe(invalid);
    },
  );
  it('adds a shoal in one change and preserves a deliberate cap or a second bowl', () => {
    const start = blankLevel();
    const points = [
      { x: unit(30), y: unit(200) },
      { x: unit(48), y: unit(200) },
    ];
    const shoal = withFish(start, points, 2048);
    expect(shoal.level.fish.map((f) => f.heading).slice(-2)).toEqual([2048, 2048]);
    expect(shoal.level.bowls[0].capacity).toBe(3);
    expect(start.bowls[0].capacity).toBe(1);
    const fewer = removeObject(shoal.level, shoal.selected!);
    expect(fewer.bowls[0].capacity).toBe(2);
    expect(localValidation(fewer)).toBeNull();
    fewer.bowls[0].capacity = 1;
    expect(withFish(fewer, points, 0).level.bowls[0].capacity).toBe(1);
    const split = addObject(shoal.level, 'bowls').level;
    expect(withFish(split, points, 0).level.bowls.map((b) => b.capacity)).toEqual([3, 3]);
  });
  it('duplicates a linked gate without aliasing its switches or geometry', () => {
    const connected = addObject(blankLevel(), 'switches');
    const gate = addObject(connected.level, 'gates');
    gate.level.gates[0].switch_ids = [connected.selection.id];
    const copy = duplicate(gate.level, gate.selection)!;
    expect(copy.level.gates[1].switch_ids).toEqual([connected.selection.id]);
    expect(copy.level.gates[1].id).not.toBe(gate.selection.id);
    copy.level.gates[1].switch_ids.length = 0;
    expect(copy.level.gates[0]).toEqual(gate.level.gates[0]);
  });
  it('keeps the rotation handle off a close neighbour and inside the workbench', () => {
    const next = addObject(blankLevel(), 'gates');
    const pair = addObject(next.level, 'switches');
    const close = moveSelection(pair.level, pair.selection, 0, unit(48), false);
    expect(rotationSide(close, pair.selection, 1)).toEqual({ x: -1, y: 0 });
    const free = moveSelection(close, pair.selection, unit(95), 0, false);
    expect(rotationSide(free, pair.selection, 1)).toEqual({ x: 0, y: -1 });
    const edge = addObject(blankLevel(), 'tools', 'memory');
    edge.level.tools[0].y = unit(-100);
    expect(rotationSide(edge.level, edge.selection, 1).y).not.toBe(-1);
  });

  it('moves slanted contours as a unit and rotates holes around the correct center', () => {
    const { level, selection } = addObject(blankLevel(), 'tools', 'memory');
    level.tools[0].polygon.holes = [rect(unit(6), unit(-12), unit(6), unit(16)).outer];
    const snapshot = cloneLevel(level);
    const moved = moveSelection(level, selection, unit(13), unit(6), true);
    expect(moved.tools[0].polygon).toEqual(level.tools[0].polygon);
    const turned = transformItem(level, selection, { turn: 1024 });
    const before = shapeAt(level, selection)!,
      after = shapeAt(turned, selection)!;
    for (const [i, point] of before.holes[0].entries()) {
      expect(after.holes[0][i]).toEqual({
        x: middle.x - (point.y - middle.y),
        y: middle.y + (point.x - middle.x),
      });
    }
    expect(level).toEqual(snapshot);
    expect(localValidation(turned)).toBeNull();
  });
  it('resizes about the opposite corner and rotates direction arrows with their zones', () => {
    const { level, selection } = addObject(blankLevel(), 'directions');
    const changed = transformDrag(
      level,
      selection,
      'resize',
      middle,
      { x: middle.x + unit(15), y: middle.y + unit(8) },
      true,
      false,
    );
    expect(selectionBounds(changed, selection)).toEqual({
      x: unit(248),
      y: unit(284),
      width: unit(64),
      height: unit(48),
    });
    const turned = transformDrag(
      level,
      selection,
      'rotate',
      { x: middle.x, y: 0 },
      { x: unit(400), y: middle.y },
      true,
      false,
    );
    expect(turned.directions[0].heading).toBe(1024);
    expect(selectionBounds(turned, selection)).toMatchObject({ width: unit(40), height: unit(48) });
    expect(localValidation(turned)).toBeNull();
  });
});

describe('placement preview and history', () => {
  it('previews the actual shoal positions and undoes the whole row, including the capacity', () => {
    const board = blankLevel();
    const row = planStamp(board, { stamp: { kind: 'fish' }, point: middle }, true, 1024, 3);
    expect(row.issue).toBeUndefined();
    expect(row.fish).toEqual([272, 240, 208].map((x) => ({ x: unit(x), y: unit(280) })));
    const next = materialize(board, row, 1024)!;
    expect(next.level.fish.slice(1)).toEqual(
      row.fish.map((p, i) => ({ ...p, heading: 1024, id: 3 + i })),
    );
    expect(next.level.bowls[0].capacity).toBe(4);
    const last = historyReducer(
      { past: [], present: board, future: [] },
      { type: 'commit', value: next.level },
    );
    const back = historyReducer(last, { type: 'undo' });
    expect(back.present).toEqual(board);
    expect(back.past).toHaveLength(0);
    expect(historyReducer(back, { type: 'redo' }).present).toEqual(next.level);
  });
  it('never writes a partial blocked row, a blocked single or a fixed object outside', () => {
    const board = blankLevel();
    for (const [point, n, issue] of [
      [{ x: unit(260), y: unit(12) }, 3, 'blocked_row'],
      [{ x: unit(385), y: unit(190) }, 1, 'placement_collision'],
    ] as const) {
      const row = planStamp(board, { stamp: { kind: 'fish' }, point }, false, 0, n);
      expect(row.issue).toBe(issue);
      expect(materialize(board, row, 0)).toBeNull();
    }
    const wall = planStamp(
      board,
      { stamp: { kind: 'solids' }, point: { x: unit(-24), y: unit(271) } },
      true,
      0,
      1,
    );
    expect(wall.issue).toBe('placement_outside');
    expect(materialize(board, wall, 0)).toBeNull();
    expect(board).toEqual(blankLevel());
  });
  it('allows a movable tool on the bench and matches the displayed corners', () => {
    const board = blankLevel();
    const layout = planStamp(
      board,
      { stamp: { kind: 'tools', resourceKey: 'memory' }, point: { x: unit(237), y: unit(624) } },
      true,
      0,
      1,
    );
    expect(layout.issue).toBeUndefined();
    const next = materialize(board, layout, 0)!;
    expect(next.level.tools[0]).toMatchObject({
      x: unit(240),
      y: unit(624),
      placed: true,
      resource_key: 'memory',
    });
    expect(shapeAt(next.level, next.selection)).toEqual(layout.shape);
  });
});
