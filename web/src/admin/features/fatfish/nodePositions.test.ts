import { expect, it } from 'vitest';
import {
  centerFrame,
  crowded,
  fitNodes,
  home,
  insideFrame,
  moveNode,
  nextPosition,
  orderedLayout,
  positioned,
  zoomFrame,
} from './nodePositions';

it('uses server order rather than the device locale for stages sharing a sort order', () => {
  const points = ['b', 'a', 'Z', '_', '-'].map((id) => ({ id, order: 10, map_x: 100, map_y: 100 }));
  expect(orderedLayout(points).map((point) => point.node_id)).toEqual(['-', 'Z', '_', 'a', 'b']);
});
it('places new nodes in free grid slots and keeps the full 128-node map in view', () => {
  const nodes: { id: string; order: number; map_x: number; map_y: number }[] = [];
  for (let order = 0; order < 128; order++) {
    const point = nextPosition(nodes);
    expect(
      nodes.some(
        (n) => Math.abs(point.map_x - n.map_x) < 108 && Math.abs(point.map_y - n.map_y) < 80,
      ),
    ).toBe(false);
    nodes.push({ id: 'n' + order, order, ...point });
  }
  expect(nodes[0]).toMatchObject({ map_x: 96, map_y: 80 });
  expect(nodes[4].map_x).toBe(nodes[5].map_x);
  const sorted = orderedLayout([...nodes].reverse());
  expect(sorted.map((item) => item.node_id)).toEqual(nodes.map((item) => item.id));
  expect(new Set(sorted.map((p) => p.map_x + ',' + p.map_y)).size).toBe(128);
  for (const points of [nodes, sorted]) {
    const bounds = fitNodes(points);
    expect(points.every((point) => insideFrame(bounds, point))).toBe(true);
  }
});

it('respects separate layout positions, exact input, extreme points and anchored zoom', () => {
  const nodes = [
    { id: 'a', map_x: 160, map_y: 200, order: 0 },
    { id: 'b', map_x: -1_000_000, map_y: -1_000_000, order: 1 },
  ];
  const actual = positioned(nodes, {
    nodes: [{ node_id: 'a', map_x: 1_000_000, map_y: 1_000_000 }],
  });
  expect(actual[0].map_x).toBe(1_000_000);
  expect(actual[1]).toEqual(nodes[1]);
  expect(nodes[0].map_x).toBe(160);
  const fit = fitNodes(actual);
  expect(actual.every((node) => insideFrame(fit, node))).toBe(true);
  const zoom = zoomFrame(fit, 1.25, actual);
  expect(zoom.x + 400 / zoom.zoom).toBeCloseTo(0);
  const center = centerFrame(home, actual[1]);
  expect(center.x).toBe(-1_000_400);
  expect(moveNode(-17)).toBe(-16);
  expect(moveNode(1_000_200)).toBe(1_000_000);
  expect(crowded([nodes[0]], { map_x: 145, map_y: 210 })).toBe(true);
  expect(insideFrame(home, nodes[0])).toBe(true);
});
