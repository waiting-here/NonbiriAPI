import { useLayoutEffect, useRef, useState } from 'react';
import type { NodeRecord } from './api';

export function useMapStage() {
  const stage = useRef<SVGSVGElement>(null);
  const [width, setWidth] = useState(800);
  useLayoutEffect(() => {
    const element = stage.current;
    if (!element) return;
    const measure = () => {
      const next = element.clientWidth;
      if (next > 0) setWidth(next);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  // Keep the graph coordinates independent of the physical size of its labels and touch targets.
  const compact = width < 640;
  return { stage, compact, unit: 800 / width };
}

type NodePosition = Pick<NodeRecord, 'id' | 'map_x' | 'map_y'>;
export function nodeMarkers(nodes: NodePosition[], zoom: number, unit: number, compact: boolean) {
  return new Map<string, { radius: number; hit: number }>(
    nodes.map((node) => {
      if (!compact) {
        const radius = zoom < 0.65 ? Math.max(4, zoom * 32) : 24;
        return [node.id, { radius, hit: radius }];
      }
      // A wide tap target must not cover the centre of its neighbour on a crowded map.
      let spacing = Infinity;
      for (const other of nodes) {
        if (node.id === other.id) continue;
        const distance = Math.hypot(node.map_x - other.map_x, node.map_y - other.map_y);
        spacing = Math.min(spacing, (distance * zoom) / unit);
      }
      const limit = zoom < 0.65 ? Math.max(4, 24 * zoom) : 19;
      const radius = Math.max(4, Math.min(limit, spacing / 2 - 6));
      const hit = Math.max(radius, Math.min(23, spacing * 0.64));
      return [node.id, { radius, hit }];
    }),
  );
}

export function closestNode<T extends NodePosition>(
  nodes: T[],
  x: number,
  y: number,
  reach: number,
): T | undefined {
  let closest: T | undefined;
  for (const node of nodes) {
    const distance = Math.hypot(node.map_x - x, node.map_y - y);
    if (distance <= reach) {
      closest = node;
      reach = distance;
    }
  }
  return closest;
}
