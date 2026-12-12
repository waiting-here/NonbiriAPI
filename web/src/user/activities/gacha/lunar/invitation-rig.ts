import { ramp } from './performance';

export type Invitation = 'bell-call' | 'first-spring';

// Head and jaw move together all the way down to the collar. A separate
// lever for the hanging ornaments must never extend into the face.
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
  const hair = ramp(bell ? 47 : 28, 185, fringe);
  const free = hair * (1 - ramp(286, 461, y));
  // Follow the lower outline of the painted jaw, including the adjacent
  // mesh row. Interpolate only through the neck and the folds of the cape.
  const base = bell ? 251 + 0.22 * (x - 310) : 238 - 0.0007 * Math.min(178, Math.abs(x - 555)) ** 2;
  const collar = 1 - ramp(base, base + (bell ? 68 : 54), y);
  const scalp = (1 - ramp(58, 286, fringe)) * (1 - ramp(108, 204, -fringe - 98));
  let head = Math.max(collar * scalp, free * (1 - hair * 0.87));
  v[i + 16] = free;

  // The chains and bow are fastened to the skull. Each pendant is
  // cut at its own hinge so the gems never stretch with the collar.
  if (!bell && x > 594) {
    const edge = 247 + ramp(611, 670, x) * 32;
    const braid = ramp(594, 618, x) * (1 - ramp(edge, edge + 79, y)) * (1 - ramp(744, 827, x));
    head = Math.max(head, braid);
  }
  if (!bell && y > 224 && x < 522) {
    const earring =
      (1 - ramp(9, 24, Math.abs(x - 496))) * ramp(224, 242, y) * (1 - ramp(271, 308, y));
    head = Math.max(head, earring);
    v[i + 14] = (x - 497) * earring;
    v[i + 15] = (y - 223) * earring;
  }
  if (bell && x > 485) {
    // The green ties lag a little behind the flower at the temple.
    const tie =
      ramp(485, 552, x) * (1 - ramp(210, 263, y)) * ramp(127, 190, y) * (1 - ramp(603, 690, x));
    v[i + 14] = (x - 501) * tie;
    v[i + 15] = (y - 141) * tie;
  }

  const spare = Math.max(0, 1 - v[i + 6] - v[i + 7] - v[i + 8] - v[i + 9]);
  const before = v[i + 2],
    after = head * spare;
  v[i + 2] = after;
  v[i + 3] = Math.max(0, Math.min(spare - after, v[i + 3] + before - after)) * (1 - 0.88 * free);
}
