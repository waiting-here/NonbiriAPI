import { useEffect, useRef } from 'react';
import type { LinkLinkCoordinate, LinkLinkState } from './types';

export interface MatchAnimation {
  readonly key: string;
  readonly before: LinkLinkState;
  readonly pair: readonly [LinkLinkCoordinate, LinkLinkCoordinate];
  readonly path: readonly LinkLinkCoordinate[] | null;
}

export function MatchEffect({
  animation,
  hint = false,
}: {
  readonly animation: MatchAnimation;
  readonly hint?: boolean;
}) {
  const ref = useRef<SVGSVGElement>(null);
  useEffect(() => {
    const svg = ref.current;
    const board = svg?.parentElement;
    if (!svg || !board) return;
    const position = () => {
      // A resize frame can outlive the board until passive effects are cleaned up.
      if (!svg.isConnected || !board.isConnected) return;
      const tile = board.querySelector<HTMLButtonElement>('[aria-rowindex="1"][aria-colindex="1"]');
      if (!tile) return;
      // Vanishing tiles scale and rotate; anchor effects to the unchanged grid layout.
      const tileStyle = getComputedStyle(tile);
      const boardStyle = getComputedStyle(board);
      const width = parseFloat(tileStyle.width);
      const height = parseFloat(tileStyle.height);
      const originX = parseFloat(boardStyle.paddingLeft) + width / 2;
      const originY = parseFloat(boardStyle.paddingTop) + height / 2;
      const pitchX = width + parseFloat(boardStyle.columnGap);
      const pitchY = height + parseFloat(boardStyle.rowGap);
      const bounds = board.getBoundingClientRect();
      if (
        ![width, height, originX, originY, pitchX, pitchY, bounds.width, bounds.height].every(
          Number.isFinite,
        ) ||
        width <= 0 ||
        height <= 0 ||
        bounds.width <= 0 ||
        bounds.height <= 0
      )
        return;
      svg.setAttribute('viewBox', `0 0 ${bounds.width} ${bounds.height}`);
      const sparkStart = -(width * 18) / 68;
      const sparkLength = -(width * 7) / 68;
      svg.querySelectorAll<SVGPathElement>('.linklink-match-sparks path').forEach((spark) => {
        spark.setAttribute('d', `M0 ${sparkStart}v${sparkLength}`);
      });
      const starOuter = (width * 11) / 68;
      const starInner = (width * 3.4) / 68;
      svg.querySelectorAll<SVGPolygonElement>('.linklink-match-star').forEach((star) => {
        star.setAttribute(
          'points',
          `0,${-starOuter} ${starInner},${-starInner} ${starOuter},0 ${starInner},${starInner} 0,${starOuter} ${-starInner},${starInner} ${-starOuter},0 ${-starInner},${-starInner}`,
        );
      });
      const point = (value: LinkLinkCoordinate) =>
        [originX + value.col * pitchX, originY + value.row * pitchY] as const;
      const resolved = animation.path?.map(point) ?? [];
      const pointsAttr = resolved.map((coords) => coords.join(',')).join(' ');
      svg.querySelector('polyline')?.setAttribute('points', pointsAttr);
      const pathData =
        resolved.length > 0
          ? resolved.map(([x, y], idx) => `${idx === 0 ? 'M' : 'L'}${x} ${y}`).join(' ')
          : '';
      svg
        .querySelectorAll<SVGPathElement>('.linklink-match-halo, .linklink-match-core')
        .forEach((layer) => {
          if (pathData) layer.setAttribute('d', pathData);
          else layer.removeAttribute('d');
        });
      const nodeRadius = Math.max(2, (width * 4.5) / 68);
      svg.querySelectorAll<SVGPolygonElement>('.linklink-match-turn').forEach((turn, idx) => {
        const corner = resolved[idx + 1];
        if (!corner) return;
        const [cx, cy] = corner;
        turn.setAttribute(
          'points',
          `${cx},${cy - nodeRadius} ${cx + nodeRadius},${cy} ${cx},${cy + nodeRadius} ${cx - nodeRadius},${cy}`,
        );
      });
      svg.querySelectorAll('.linklink-match-burst').forEach((burst, index) => {
        const [x, y] = point(animation.pair[index]);
        burst.setAttribute('transform', `translate(${x} ${y})`);
      });
    };
    position();
    let frame = 0;
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        position();
        frame = requestAnimationFrame(position);
      });
    };
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    observer?.observe(board);
    if (board.parentElement) observer?.observe(board.parentElement);
    window.addEventListener('resize', schedule);
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener('resize', schedule);
    };
  }, [animation]);
  const turnCount =
    !hint && animation.path && animation.path.length > 2 ? animation.path.length - 2 : 0;
  return (
    <svg
      ref={ref}
      className={`linklink-match-effect${hint ? ' is-hint' : ''}`}
      aria-hidden="true"
      focusable="false"
    >
      {!hint ? (
        <path
          className="linklink-match-halo"
          fill="none"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : null}
      <polyline
        className="linklink-match-beam"
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {!hint ? (
        <path
          className="linklink-match-core"
          fill="none"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : null}
      {turnCount > 0 ? (
        <g className="linklink-match-turns">
          {Array.from({ length: turnCount }, (_, idx) => (
            <polygon key={idx} className="linklink-match-turn" />
          ))}
        </g>
      ) : null}
      {!hint &&
        animation.pair.map((_, index) => (
          <g className="linklink-match-burst" key={index}>
            <circle className="linklink-match-ring" r="12" fill="none" />
            <polygon className="linklink-match-star" />
            <g className="linklink-match-sparks">
              {Array.from({ length: 8 }, (_, spark) => (
                <path key={spark} transform={`rotate(${spark * 45})`} strokeLinecap="round" />
              ))}
            </g>
          </g>
        ))}
    </svg>
  );
}
