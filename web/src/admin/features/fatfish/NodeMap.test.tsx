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
