import { act, fireEvent } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../../test/unit/support';
import { NodeMap } from './NodeMap';

it('does not begin a map drag after a dirty node selection is refused', async () => {
  const onSelect = vi.fn(() => false);
  const onMove = vi.fn();
  const view = await renderWithProviders(
    <NodeMap
      nodes={[
        {
          id: 'ffn_one',
          period_id: 'ffp_one',
          title: 'First node',
          description: '',
          map_x: 200,
          map_y: 200,
          order: 0,
          revision: '1',
          version_id: 'ffv_one',
          hidden: false,
        },
      ]}
      selectedID={null}
      onSelect={onSelect}
      onMove={onMove}
      onConnect={vi.fn()}
      onRemove={vi.fn()}
    />,
    { station: 'admin', role: 'admin' },
  );
  const stage = view.container.querySelector('svg');
  const node = stage?.querySelector('g');
  expect(stage).not.toBeNull();
  expect(node).not.toBeNull();
  fireEvent.pointerDown(node!, { pointerId: 1, clientX: 100, clientY: 100 });
  fireEvent.pointerMove(stage!, { pointerId: 1, clientX: 200, clientY: 200 });
  fireEvent.pointerUp(stage!, { pointerId: 1 });
  expect(onSelect).toHaveBeenCalledWith('ffn_one');
  expect(onMove).not.toHaveBeenCalled();
});

it('does not revive a released pointer when asynchronous selection is confirmed later', async () => {
  let confirm: (value: boolean) => void = () => {};
  const onMove = vi.fn();
  const view = await renderWithProviders(
    <NodeMap
      nodes={[
        {
          id: 'ffn_one',
          period_id: 'ffp_one',
          title: 'First node',
          description: '',
          map_x: 200,
          map_y: 200,
          order: 0,
          revision: '1',
          version_id: 'ffv_one',
          hidden: false,
        },
      ]}
      selectedID={null}
      onSelect={() =>
        new Promise((resolve) => {
          confirm = resolve;
        })
      }
      onMove={onMove}
      onConnect={vi.fn()}
      onRemove={vi.fn()}
    />,
    { station: 'admin', role: 'admin' },
  );
  const stage = view.container.querySelector('svg')!;
  fireEvent.pointerDown(stage.querySelector('g')!, { pointerId: 1, clientX: 100, clientY: 100 });
  fireEvent.pointerUp(stage, { pointerId: 1 });
  await act(async () => confirm(true));
  fireEvent.pointerMove(stage, { pointerId: 1, clientX: 200, clientY: 200 });
  fireEvent.pointerUp(stage, { pointerId: 1 });
  expect(onMove).not.toHaveBeenCalled();
});

it('uses release coordinates, ignores other pointers and cancels a lost drag', async () => {
  const onMove = vi.fn();
  const view = await renderWithProviders(
    <NodeMap
      nodes={[
        {
          id: 'one',
          period_id: 'season',
          title: 'First',
          description: '',
          map_x: 200,
          map_y: 200,
          order: 0,
          revision: '1',
          version_id: 'v',
          hidden: false,
        },
      ]}
      selectedID="one"
      onSelect={() => true}
      onMove={onMove}
      onConnect={vi.fn()}
      onRemove={vi.fn()}
    />,
    { station: 'admin', role: 'admin' },
  );
  const stage = view.container.querySelector('svg')!,
    node = stage.querySelector('g')!;
  const down = async () => {
    await act(async () => {
      fireEvent.pointerDown(node, { pointerId: 3, clientX: 200, clientY: 200 });
    });
  };
  await down();
  fireEvent.pointerMove(stage, { pointerId: 3, clientX: 210, clientY: 230 });
  fireEvent.pointerUp(stage, { pointerId: 4, clientX: 500, clientY: 300 });
  fireEvent.pointerCancel(stage, { pointerId: 4 });
  expect(onMove).not.toHaveBeenCalled();
  fireEvent.pointerUp(stage, { pointerId: 3, clientX: 225, clientY: 217 });
  expect(onMove).toHaveBeenCalledWith('one', 224, 216);
  await down();
  fireEvent.pointerMove(stage, { pointerId: 3, clientX: 500, clientY: 500 });
  fireEvent.lostPointerCapture(stage, { pointerId: 3 });
  fireEvent.pointerUp(stage, { pointerId: 3, clientX: 501, clientY: 500 });
  const release = vi.fn();
  Object.assign(stage, { hasPointerCapture: () => true, releasePointerCapture: release });
  await down();
  fireEvent.pointerMove(stage, { pointerId: 3, clientX: 500, clientY: 500 });
  fireEvent(window, new Event('resize'));
  expect(release).toHaveBeenCalledWith(3);
  fireEvent.pointerUp(stage, { pointerId: 3, clientX: 510, clientY: 500 });
  expect(onMove).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(view.getByRole('button', { name: /First/ }), {
    key: 'ArrowRight',
    shiftKey: true,
  });
  expect(onMove).toHaveBeenLastCalledWith('one', 240, 200);
});

const stages = [200, 384, 424].map((x, i) => ({
  id: 'node-' + i,
  title: 'Level ' + (i + 1),
  period_id: 'period',
  description: '',
  map_x: x,
  map_y: 200,
  order: i,
  revision: '1',
  version_id: 'v',
  hidden: false,
}));

async function mapForTouch() {
  const onSelect = vi.fn(() => true);
  const onMove = vi.fn();
  const onConnect = vi.fn();
  const view = await renderWithProviders(
    <NodeMap
      nodes={stages}
      selectedID={null}
      onSelect={onSelect}
      onMove={onMove}
      onConnect={onConnect}
      onRemove={vi.fn()}
    />,
    { station: 'admin', role: 'admin' },
  );
  const stage = view.getByLabelText('Draggable node layout');
  const items = stage.querySelectorAll(':scope > g');
  const pointer = (x: number, y = 200) => ({
    pointerType: 'touch',
    isPrimary: true,
    pointerId: 1,
    clientX: x,
    clientY: y,
  });
  const tap = (index: number) => {
    const x = stages[index].map_x;
    fireEvent.pointerDown(items[index], pointer(x));
    fireEvent.pointerUp(stage, pointer(x + 5));
  };
  return { view, stage, items, pointer, tap, onSelect, onMove, onConnect };
}

it('allows small touch motion and defers a link until the target tap finishes', async () => {
  const { view, stage, items, pointer, tap, onSelect, onMove, onConnect } = await mapForTouch();
  await act(async () => {
    fireEvent.pointerDown(items[0], pointer(200));
  });
  fireEvent.pointerUp(stage, pointer(205));
  expect(onMove).not.toHaveBeenCalled();
  await view.user.click(view.getByRole('button', { name: 'Link stages' }));
  tap(0);
  expect(view.getByText(/Choose a target.*Level 1/)).toBeVisible();
  fireEvent.pointerDown(items[1], pointer(384));
  fireEvent.pointerCancel(stage, pointer(384));
  fireEvent.pointerUp(stage, pointer(384));
  expect(onConnect).not.toHaveBeenCalled();
  tap(0);
  expect(onConnect).not.toHaveBeenCalled();
  await view.user.click(view.getByRole('button', { name: 'Link stages' }));
  tap(0);
  tap(1);
  expect(onConnect).toHaveBeenCalledExactlyOnceWith('node-0', 'node-1');
  expect(onSelect).toHaveBeenCalledTimes(1);
  expect(onMove).not.toHaveBeenCalled();
});

it('chooses the closest node when more than one target is within drop range', async () => {
  const { view, stage, items, pointer, onConnect, onSelect, onMove } = await mapForTouch();
  await view.user.click(view.getByRole('button', { name: 'Link stages' }));
  fireEvent.pointerDown(items[0], pointer(200));
  fireEvent.pointerUp(stage, pointer(412));
  expect(onConnect).toHaveBeenCalledExactlyOnceWith('node-0', 'node-2');
  expect(onSelect).not.toHaveBeenCalled();
  expect(onMove).not.toHaveBeenCalled();
});

it('preserves node coordinates when touch targets grow and keeps the list usable for links', async () => {
  vi.stubGlobal('ResizeObserver', undefined);
  try {
    const { view, stage, items, tap, onConnect } = await mapForTouch();
    const box = stage.getAttribute('viewBox');
    Object.defineProperty(stage, 'clientWidth', { value: 320 });
    fireEvent(window, new Event('resize'));
    expect(stage.getAttribute('viewBox')).toBe(box);
    expect(items[0].getAttribute('transform')).toContain('scale(2.5)');
    expect(Number(items[0].querySelector('circle')?.getAttribute('r'))).toBeGreaterThanOrEqual(22);
    expect(items[0].querySelector('g')).toBeNull();
    const link = view.getByRole('button', { name: 'Link stages' });
    await view.user.click(link);
    tap(0);
    fireEvent.keyDown(link, { key: 'Escape' });
    expect(link).toHaveAttribute('aria-pressed', 'false');
    await view.user.click(link);
    await view.user.click(view.getByRole('button', { name: /1\. Level 1/ }));
    tap(2);
    expect(onConnect).toHaveBeenCalledExactlyOnceWith('node-0', 'node-2');
  } finally {
    vi.unstubAllGlobals();
  }
});
