export const heartThiefStance = {
  angle: (-2.4 * Math.PI) / 180,
  anchor: [421, 1437] as const,
  contentHeight: 1448,
  plateHeight: 1488,
  // Soft cast shadow under the raised boot, in finished plate coordinates.
  // The support foot already has the sharper contact shadow in both renderers.
  cast: { x: 623, y: 1384, rx: 105, ry: 23, color: 'rgba(4, 7, 19, 0.42)' },
};

export function heartThiefGroundPoint(x: number, y: number) {
  const [ax, ay] = heartThiefStance.anchor;
  const cosine = Math.cos(heartThiefStance.angle);
  const sine = Math.sin(heartThiefStance.angle);
  return [ax + (x - ax) * cosine - (y - ay) * sine, ay + (x - ax) * sine + (y - ay) * cosine];
}
