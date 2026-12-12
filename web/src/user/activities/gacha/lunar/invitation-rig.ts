import { ramp } from './performance';

export type Invitation = 'bell-call' | 'first-spring';

// The face is painted at a three-quarter angle on both cards. A shallow
// curved surface gives the nose/cheeks more parallax than the ears, while
// the star pin and other rigid ornaments stay on the skull. The extra
// four channels are only attached to these two characters' meshes.
export function invitationWeights(v: Float32Array, i: number, theme: Invitation) {
  const x = v[i],
    y = v[i + 1];
  if (y > 904) return;
  const bell = theme === 'bell-call';

  // The bell, bracelet and entire exposed forearm form a single piece.
  // Carry the stitched rim on the same transform, blending out across
  // the outer folds to the elbow. The fabric behind the hand stays put.
  if (bell && x < 433 && y > 411) {
    const cuff = (1 - ramp(54, 155, Math.hypot(x - 351, y - 579))) * (1 - ramp(386, 433, x));
    for (let k = 2; k <= 9; k++) v[i + k] *= 1 - cuff;
    v[i + 7] += cuff;
  }
  if (!bell && y > 270) {
    // The near elbow is in front of her hair. Stop its pull at the edge
    // of the sleeve. The far elbow is behind the bodice.
    const sleeve = ramp(-52, 39, x - 505 + 0.64 * (y - 386));
    // Carry the star stone outside the hand polygon on the same
    // wrist. Release the grip gradually into the longer silk folds.
    const cuff =
      ramp(425, 538, y) * (1 - ramp(687, 820, y)) * ramp(213, 329, x) * (1 - ramp(529, 615, x));
    v[i + 6] *= sleeve * (1 - cuff);
    v[i + 7] = cuff + sleeve * (1 - cuff) * v[i + 7];
    const back = ramp(726, 793, x) * ramp(426, 515, y);
    const pinch = ramp(739, 828, x) * ramp(451, 528, y) * (1 - ramp(622, 904, y));
    v[i + 8] *= back * (1 - pinch);
    v[i + 9] = pinch + back * (1 - pinch) * v[i + 9];
  }
  if (y > 467) return;

  const fringe = bell ? x - 484 : 503 - x;
  const hair = ramp(18, 172, fringe);
  const free = hair * (1 - ramp(286, 461, y));
  const base = bell ? 253 + 0.13 * (x - 367) : 222 + 0.15 * (x - 525);
  const collar = 1 - ramp(base, base + 55, y);
  const scalp = (1 - ramp(38, 286, fringe)) * (1 - ramp(108, 204, -fringe - 98));
  let head = Math.max(collar * scalp, free * (1 - hair * 0.87));
  const dx = x - (bell ? 392 : 556),
    dy = y - (bell ? 197 : 161);
  const lateral = (dx * 0.895 - dy * 0.446) / 100;
  const vertical = (dx * 0.446 + dy * 0.895) / 104;
  v[i + 14] = (1 - ramp(0.27, 1.08, lateral * lateral + vertical * vertical)) * head;
  v[i + 17] = free;

  // The outer braid and pendant on Gemini's right are suspended in
  // open air. The old shoulder weights caught the end of this chain.
  if (!bell && x > 577) {
    const edge = 231 + 0.62 * Math.min(87, x - 582);
    const ornament = ramp(577, 611, x) * (1 - ramp(edge, edge + 46, y)) * (1 - ramp(744, 827, x));
    head = Math.max(head, ornament);
    const swing = ornament * ramp(119, 186, y);
    v[i + 15] = (x - 646) * swing;
    v[i + 16] = (y - 132) * swing;
  }
  if (bell && x > 485) {
    // The green ties lag a little behind the flower at the temple.
    const tie =
      ramp(485, 552, x) * (1 - ramp(210, 263, y)) * ramp(127, 190, y) * (1 - ramp(603, 690, x));
    v[i + 15] = (x - 501) * tie;
    v[i + 16] = (y - 141) * tie;
  }

  const spare = Math.max(0, 1 - v[i + 6] - v[i + 7] - v[i + 8] - v[i + 9]);
  const before = v[i + 2],
    after = head * spare;
  v[i + 2] = after;
  v[i + 3] = Math.max(0, Math.min(spare - after, v[i + 3] + before - after)) * (1 - 0.88 * free);
}
