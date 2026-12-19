import { fireEvent, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../../test/unit/support';
import { LevelCanvas } from './LevelCanvas';
import { blankLevel, toolPolygon, unit } from './draft';

function pointer(target: Element, type: string, x: number, y: number, id = 1, primary = true) {
  const event = new Event(type, { bubbles: true });
  Object.defineProperties(event, {
    pointerId: { value: id },
    isPrimary: { value: primary },
    pointerType: { value: 'touch' },
    button: { value: 0 },
    clientX: { value: x },
    clientY: { value: y },
  });
  fireEvent(target, event);
}

describe('continuous level workbench', () => {
  it('moves the selected piece displayed above another overlapping piece', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const level = blankLevel(),
      commit = vi.fn(),
      select = vi.fn();
    for (const id of [10, 11])
      level.tools.push({
        id,
        resource_key: 'barrier',
        polygon: toolPolygon('barrier'),
        x: unit(100),
        y: unit(624),
        placed: true,
      });
    await renderWithProviders(
      <LevelCanvas
        level={level}
        selected={{ kind: 'tools', id: 10 }}
        grid={false}
        onSelect={select}
        onCommit={commit}
      />,
      { station: 'admin', role: 'admin' },
    );
    const svg = screen.getByLabelText('Level canvas');
    vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({
      left: -128,
      top: -128,
      width: 736,
      height: 816,
    } as DOMRect);
    Object.assign(svg, { setPointerCapture: vi.fn() });
    pointer(svg, 'pointerdown', 100, 624);
    pointer(svg, 'pointermove', 150, 600);
    pointer(svg, 'pointerup', 150, 600);
    expect(select).toHaveBeenLastCalledWith({ kind: 'tools', id: 10 });
    expect(commit.mock.calls[0][0].tools).toEqual([
      expect.objectContaining({ id: 10, x: unit(150), y: unit(600) }),
      expect.objectContaining({ id: 11, x: unit(100), y: unit(624) }),
    ]);
  });

  it('scopes keyboard nudging, fine movement, history, deletion and cancellation to the map', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const level = blankLevel(),
      commit = vi.fn(),
      select = vi.fn(),
      remove = vi.fn(),
      undo = vi.fn(),
      redo = vi.fn(),
      rotate = vi.fn(),
      duplicate = vi.fn(),
      cancel = vi.fn();
    level.tools.push({
      id: 10,
      resource_key: 'memory',
      polygon: toolPolygon('memory'),
      x: unit(100),
      y: unit(624),
      placed: true,
    });
    await renderWithProviders(
      <>
        <input aria-label="Unrelated field" />
        <LevelCanvas
          level={level}
          selected={{ kind: 'tools', id: 10 }}
          grid
          onSelect={select}
          onCommit={commit}
          onDelete={remove}
          onUndo={undo}
          onRedo={redo}
          onDuplicate={duplicate}
          onRotate={rotate}
          onCancelPlacement={cancel}
        />
      </>,
      { station: 'admin', role: 'admin' },
    );
    const svg = screen.getByLabelText('Level canvas');
    expect(svg).toHaveAttribute('tabindex', '0');
    fireEvent.keyDown(svg, { key: 'ArrowRight' });
    expect(commit.mock.calls[0][0].tools[0].x).toBe(unit(108));
    fireEvent.keyDown(svg, { key: 'ArrowUp', shiftKey: true });
    expect(commit.mock.calls[1][0].tools[0].y).toBe(unit(623));
    fireEvent.keyDown(screen.getByLabelText('Unrelated field'), { key: 'z', ctrlKey: true });
    expect(undo).not.toHaveBeenCalled();
    fireEvent.keyDown(svg, { key: 'z', ctrlKey: true });
    fireEvent.keyDown(svg, { key: 'Z', metaKey: true, shiftKey: true });
    expect(undo).toHaveBeenCalledTimes(1);
    expect(redo).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(svg, { key: 'd', ctrlKey: true });
    fireEvent.keyDown(svg, { key: 'r' });
    expect(duplicate).toHaveBeenCalledOnce();
    expect(rotate).toHaveBeenCalledOnce();
    fireEvent.keyDown(svg, { key: 'Delete' });
    expect(remove).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(svg, { key: 'Escape' });
    expect(select).toHaveBeenLastCalledWith(null);
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('ignores secondary releases and commits the primary drag from the bench into the field', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const level = blankLevel(),
      commit = vi.fn();
    level.tools.push({
      id: 10,
      resource_key: 'barrier',
      polygon: toolPolygon('barrier'),
      x: unit(100),
      y: unit(624),
      placed: false,
    });
    await renderWithProviders(
      <LevelCanvas
        level={level}
        selected={null}
        grid={false}
        onSelect={() => {}}
        onCommit={commit}
      />,
      { station: 'admin', role: 'admin' },
    );
    const svg = screen.getByLabelText('Level canvas');
    vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({
      left: -128,
      top: -128,
      width: 736,
      height: 816,
    } as DOMRect);
    Object.assign(svg, { setPointerCapture: vi.fn() });
    pointer(svg, 'pointerdown', 100, 624);
    pointer(svg, 'pointermove', 200, 400);
    pointer(svg, 'pointerup', 0, 0, 2, false);
    pointer(svg, 'pointercancel', 0, 0, 2, false);
    expect(commit).not.toHaveBeenCalled();
    pointer(svg, 'pointermove', 250, 300);
    pointer(svg, 'pointerup', 250, 300);
    expect(commit).toHaveBeenCalledTimes(1);
    expect(commit.mock.calls[0][0].tools[0]).toMatchObject({
      x: unit(250),
      y: unit(300),
      placed: true,
    });
    expect(level.tools[0]).toMatchObject({ x: unit(100), y: unit(624), placed: false });
  });

  it('discards only the unfinished editor preview when the active pointer is cancelled', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const level = blankLevel(),
      commit = vi.fn();
    level.tools.push({
      id: 10,
      resource_key: 'memory',
      polygon: toolPolygon('memory'),
      x: unit(100),
      y: unit(624),
      placed: false,
    });
    await renderWithProviders(
      <LevelCanvas
        level={level}
        selected={null}
        grid={false}
        onSelect={() => {}}
        onCommit={commit}
      />,
      { station: 'admin', role: 'admin' },
    );
    const svg = screen.getByLabelText('Level canvas');
    vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({
      left: -128,
      top: -128,
      width: 736,
      height: 816,
    } as DOMRect);
    Object.assign(svg, { setPointerCapture: vi.fn() });
    pointer(svg, 'pointerdown', 100, 624);
    pointer(svg, 'pointermove', 200, 300);
    pointer(svg, 'pointercancel', 200, 300);
    pointer(svg, 'pointerup', 200, 300);
    expect(commit).not.toHaveBeenCalled();
    const release = vi.fn();
    Object.assign(svg, { hasPointerCapture: () => true, releasePointerCapture: release });
    pointer(svg, 'pointerdown', 100, 624, 4);
    pointer(svg, 'pointermove', 201, 301, 4);
    fireEvent(window, new Event('resize'));
    expect(release).toHaveBeenCalledWith(4);
    pointer(svg, 'pointerup', 200, 300, 4);
    expect(commit).not.toHaveBeenCalled();
  });
});

it('keeps the pending contour when switching to another window', async () => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  const level = blankLevel();
  const commit = vi.fn();
  await renderWithProviders(
    <LevelCanvas
      level={level}
      selected={{ kind: 'bowls', id: level.bowls[0].id }}
      grid={false}
      onSelect={vi.fn()}
      onCommit={commit}
    />,
    { station: 'admin', role: 'admin' },
  );
  const board = screen.getByLabelText('Level canvas');
  vi.spyOn(board, 'getBoundingClientRect').mockReturnValue({
    left: -128,
    top: -128,
    width: 736,
    height: 816,
  } as DOMRect);
  fireEvent.click(screen.getByRole('button', { name: 'Draw outer contour' }));
  const tap = (x: number, y: number) => {
    pointer(board, 'pointerdown', x, y);
    pointer(board, 'pointerup', x, y);
  };
  tap(310, 180);
  tap(370, 180);
  fireEvent(window, new Event('blur'));
  pointer(board, 'pointerdown', 322, 205, 2);
  pointer(board, 'pointerdown', 329, 220, 3, false);
  pointer(board, 'pointerup', 322, 205, 2);
  pointer(board, 'pointerup', 329, 220, 3, false);
  pointer(board, 'pointerdown', 338, 213, 4);
  pointer(board, 'pointercancel', 338, 213, 4);
  pointer(board, 'pointerdown', 347, 221, 5);
  fireEvent(window, new Event('resize'));
  pointer(board, 'pointerup', 347, 221, 5);
  const finish = screen.getByRole('button', { name: 'Finish contour' });
  expect(finish).toBeDisabled();
  tap(370, 240);
  expect(finish).toBeEnabled();
  fireEvent.click(finish);
  expect(commit).toHaveBeenCalledTimes(1);
  expect(commit.mock.calls[0][0].bowls[0].polygon.outer).toHaveLength(3);
});

it('does not delete the object when vertex mode has no selected vertex', async () => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  const remove = vi.fn(),
    level = blankLevel();
  const view = await renderWithProviders(
    <LevelCanvas
      level={level}
      selected={{ kind: 'bowls', id: 2 }}
      grid
      onSelect={() => {}}
      onCommit={() => {}}
      onDelete={remove}
    />,
    { station: 'admin', role: 'admin' },
  );
  await view.user.click(screen.getByRole('button', { name: 'Edit vertices' }));
  fireEvent.keyDown(screen.getByLabelText('Level canvas'), { key: 'Delete' });
  expect(remove).not.toHaveBeenCalled();
  expect(screen.getByRole('status')).toHaveTextContent('Select a vertex first');
});

it('cancels pinched, interrupted and out-of-bounds placements, then accepts the next tap', async () => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  const place = vi.fn();
  await renderWithProviders(
    <LevelCanvas
      level={blankLevel()}
      grid={false}
      selected={null}
      onSelect={vi.fn()}
      onCommit={vi.fn()}
      onPlace={place}
      pick={{ kind: 'fish' }}
      fishCount={2}
    />,
    { station: 'admin', role: 'admin' },
  );
  const svg = screen.getByLabelText('Level canvas');
  vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({
    left: -128,
    top: -128,
    width: 736,
    height: 816,
  } as DOMRect);
  Object.assign(svg, { setPointerCapture: vi.fn() });
  pointer(svg, 'pointerdown', 130, 160);
  pointer(svg, 'pointerdown', 210, 160, 2, false);
  pointer(svg, 'pointermove', 230, 160, 2, false);
  pointer(svg, 'pointerup', 130, 160);
  pointer(svg, 'pointerup', 230, 160, 2, false);
  pointer(svg, 'pointerdown', 160, 160, 3);
  pointer(svg, 'lostpointercapture', 160, 160, 3);
  pointer(svg, 'pointerup', 160, 160, 3);
  pointer(svg, 'pointerdown', 160, 160, 4);
  pointer(svg, 'pointerup', 777, 160, 4);
  expect(place).not.toHaveBeenCalled();
  pointer(svg, 'pointerdown', 160, 160, 5);
  pointer(svg, 'pointerup', 160, 160, 5);
  expect(place).toHaveBeenCalledTimes(1);
  expect(place.mock.calls[0][0].fish).toHaveLength(2);
});
it('commits a corner drag once without translating the opposite corner', async () => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  const commit = vi.fn(),
    level = blankLevel();
  await renderWithProviders(
    <LevelCanvas
      level={level}
      grid={false}
      selected={{ kind: 'bowls', id: 2 }}
      onSelect={vi.fn()}
      onCommit={commit}
    />,
    { station: 'admin', role: 'admin' },
  );
  const svg = screen.getByLabelText('Level canvas');
  vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({
    left: -128,
    top: -128,
    width: 736,
    height: 816,
  } as DOMRect);
  Object.assign(svg, { setPointerCapture: vi.fn() });
  pointer(svg.querySelector('[data-transform="resize"]')!, 'pointerdown', 450, 241);
  pointer(svg, 'pointermove', 454, 245);
  pointer(svg, 'pointermove', 462, 257);
  pointer(svg, 'pointerup', 462, 257);
  expect(commit).toHaveBeenCalledTimes(1);
  const box = commit.mock.calls[0][0].bowls[0].polygon.outer,
    original = level.bowls[0].polygon.outer;
  expect(box[0]).toEqual(original[0]);
  expect(box[2]).toEqual({ x: original[2].x + unit(12), y: original[2].y + unit(16) });
});
