import { useFatFishText } from './copy';
import { px } from './draft';
import type { Bounds } from './editorState';

// Handles sit away from the selected face so even a thin piece can still
// be dragged. The visible marks stay small, with a larger touch target.
export function TransformHandles({
  box,
  canResize,
  ratio,
}: {
  box: Bounds;
  canResize: boolean;
  ratio: number;
}) {
  const text = useFatFishText();
  const w = px(box.width),
    h = px(box.height),
    x = px(box.x),
    y = px(box.y);
  const top = y - h / 2,
    left = x - w / 2;
  const r = Math.max(0.55, Math.min(2.8, ratio));
  const handle = (right: boolean) => {
    const margin = (right ? 14 : 32) * r;
    const cx = Math.min(607 - 10 * r, Math.max(-127 + 10 * r, x + (right ? w / 2 + margin : 0)));
    const cy = Math.min(
      687 - 10 * r,
      Math.max(-127 + 10 * r, right ? top + h + margin : top - margin),
    );
    const name = right ? 'resize' : 'rotate';
    return (
      <g
        data-transform={name}
        transform={`translate(${cx} ${cy})`}
        style={{ cursor: right ? 'nwse-resize' : 'grab' }}
      >
        <title>{text(right ? 'resize_hint' : 'rotate_hint')}</title>
        <line
          x1={0}
          y1={0}
          x2={(right ? left + w : x) - cx}
          y2={(right ? top + h : top) - cy}
          stroke="#116675"
          strokeWidth={1.4 * r}
          pointerEvents="none"
        />
        <g transform={`scale(${r})`}>
          <circle r={16} fill="transparent" pointerEvents="all" />
          {right ? (
            <rect
              x={-8}
              y={-8}
              width={16}
              height={16}
              rx={3}
              fill="#fff"
              stroke="#126374"
              strokeWidth={1.8}
            />
          ) : (
            <circle r={9} fill="#126374" stroke="#fff" strokeWidth={1.8} />
          )}
          <path
            d={right ? 'M-4 4L4 -4 M-1 -4H4V1 M-4 -1V4H1' : 'M3 -3A4 4 0 1 0 4 1 M4 -6V-2H0'}
            fill="none"
            stroke={right ? '#126374' : '#fff'}
            strokeWidth={1.6}
            strokeLinecap="round"
            strokeLinejoin="round"
            pointerEvents="none"
          />
        </g>
      </g>
    );
  };
  return (
    <g className="ff-handles">
      <rect
        x={left}
        y={top}
        width={w}
        height={h}
        stroke="#0c6170"
        strokeWidth={1.6 * r}
        strokeDasharray={4 * r + ' ' + 3 * r}
        fill="none"
        pointerEvents="none"
      />
      {handle(false)}
      {canResize && handle(true)}
    </g>
  );
}
