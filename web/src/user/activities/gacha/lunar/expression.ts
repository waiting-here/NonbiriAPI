import { beat, type Pose } from './performance';

// Depth of the open mouth and bow of its closed seam, in mouth widths.
// Paint starts in the original pose. Each breath between smiles belongs to
// the gesture rather than running an independent talking loop.
export function expressionAt({ theme, time, period, reach, look }: Pose) {
  const t = time % period;
  switch (theme) {
    case 'bell-call':
      // Look down at the bell, then laugh as she holds it out.
      return {
        depth: 0.6,
        bow: 0.094 + 0.019 * reach,
        closure:
          beat(t, 0.96, 1.61, 2.17, 2.94) +
          0.42 * beat(t, 3.47, 3.79, 3.85, 4.12) +
          beat(t, 5.07, 6.19, 9.14, 10.58),
      };
    case 'first-spring':
      // Hold her breath at the ascent. Smile again as the sparks open.
      return {
        depth: 0.45,
        bow: 0.082 - 0.018 * look,
        closure:
          0.52 * beat(t, 0.32, 1.09, 1.33, 1.98) +
          beat(t, 2.52, 3.31, 4.12, 5.14) +
          beat(t, 6.83, 8.44, 12.72, 14.34),
      };
    case 'star-river':
      // Notice the splash, brighten through the wink, then catch her breath.
      return {
        depth: 0.64,
        bow: 0.101 + 0.014 * look,
        closure:
          beat(t, 0.63, 1.29, 1.91, 2.68) +
          0.53 * beat(t, 3.94, 4.31, 4.4, 4.77) +
          beat(t, 5.57, 6.86, 11.48, 13.03),
      };
    case 'hush-bell':
      // Shush first, suppress a smile, then let it through.
      return {
        depth: 0.335,
        bow: 0.095 - 0.035 * reach,
        closure:
          beat(t, 0.39, 1.38, 2.58, 3.67) +
          0.64 * beat(t, 4.18, 4.64, 4.82, 5.32) +
          beat(t, 6.09, 7.26, 10.74, 12.23),
      };
    case 'ink-spring':
      // Pause over the mark on her finger, then smile at the ink sheep.
      return {
        depth: 0.22,
        bow: 0.065 + 0.018 * look,
        closure: beat(t, 1.44, 2.05, 2.7, 3.56) + beat(t, 6.54, 7.98, 11.19, 12.76),
      };
    default:
      return undefined;
  }
}
