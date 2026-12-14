import { lidStrip } from './eyelids';
import { expressionAt } from './expression';
import { nightRooms } from './lighting';
import { bindMesh, fabric } from './mesh';
import { identity, moved, turn, tau, ramp, beat, type Pose, type Turn } from './performance';
import type { LunarTheme } from '../special-scenes';
import type { Device } from './device';
import { actorVertex, actorFragment } from './shader';
import type { Layer } from './assets';
import type { Layout } from './layout';
import type { Joint, LunarRig, Point, LunarLayer } from './types';

function joint(name: Joint | undefined, pose: Pose): Turn {
  if (name === 'head') return pose.head;
  if (name === 'otherHand') return pose.otherHand;
  if (name === 'hand') return pose.hand;
  if (name === 'companion') return turn([0, 0], 0, ...pose.companion);
  return identity;
}
export function propPoint(rig: LunarRig, pose: Pose, p: Point = rig.prop) {
  const ornament =
    (pose.theme === 'after-midnight' || pose.theme === 'hush-bell') &&
    rig.layers?.find((layer) => layer.name === 'pendant');
  if (ornament && p === rig.prop) return attachedPoint(p, ornament, rig, pose);
  const lamp = rig.layers?.find((layer) => layer.name === 'lantern');
  const transform = lamp ? localTurn(lamp, pose, rig) : joint(rig.propParent, pose);
  return moved(moved(p, transform), pose.hull);
}

export function attachedPoint(point: Point, layer: LunarLayer, rig: LunarRig, pose: Pose): Point {
  const [x, y] = moved(point, localTurn(layer, pose, rig));
  const [dx, dy] = drift(point, layer, rig.actor[1] / 1536, pose);
  const [sx, sy] = layer.parent === 'body' ? pose.shoulder : [0, 0];
  const result: Point = [x + dx + sx, y + dy + sy];
  return layer.space === 'scene' || layer.parent === 'companion'
    ? result
    : moved(result, pose.hull);
}
function drift(point: Point, layer: LunarLayer, unit: number, pose: Pose): Point {
  if (!layer.cloth) return [0, 0];
  const [mx, my, delay, hz] = fabric(...point, layer.cloth, unit);
  const start = ramp(0, 1.05, pose.time);
  return [
    mx * (Math.sin(pose.time * hz - delay) * 0.63 + 0.31 * pose.wind) * start,
    my * (Math.sin(pose.time * hz - delay + 0.41) * 0.63 + 0.31 * pose.wind) * start,
  ];
}

function compose(first: Turn, second: Turn): Turn {
  const [a, b, c, d] = first;
  const [e, f, g, h] = second;
  return [
    a + e + a * e - b * f,
    b + f + a * f + b * e,
    c + g + c * e - d * f,
    d + h + d * e + c * f,
  ];
}

// The painted body of a companion moves as a unit. Its tail, mane or fins
// move on a separate field, with the shoulders left attached to the body.
export function localTurn(
  layer: LunarLayer,
  pose: Pose,
  rig: LunarRig,
  parents?: Map<string, { layer: LunarLayer; rotation: Turn }>,
): Turn {
  const unit = rig.actor[1] / 1536;
  let parent = layer.attachedTo ? parents?.get(layer.attachedTo) : undefined;
  if (layer.attachedTo && !parent) {
    // Hiding the star lamp in the viewer must not move its lamb. Keep
    // sampling the parent even when it has no texture in this pass.
    const support = rig.layers?.find((item) => item.name === layer.attachedTo);
    if (support) parent = { layer: support, rotation: localTurn(support, pose, rig) };
  }
  const { time, t, nudge } = pose;
  if (layer.name === 'sheep' && pose.theme === 'ink-spring') {
    // The ink sheep leaps up from the stick of ink and lands on the finger.
    // Its nose, not its bounding-box centre, meets the ink mark.
    const [x, y] = moved(rig.prop, pose.head);
    const leap = beat(t, 0.08, 1.81, 2.09, 4.38);
    const arc = leap * (1 - leap);
    const nose: Point = [205, 533];
    const k = 1 - 0.68 * leap;
    const a = turn(
      nose,
      -0.73 * arc + 0.04 * Math.sin(time * 1.93),
      (x - nose[0] - 24) * leap - 155 * arc,
      (y - nose[1] - 28) * leap - 242 * arc + pose.companion[1] * (1 - leap),
    );
    return compose([k - 1, 0, (1 - k) * nose[0], (1 - k) * nose[1]], a);
  }
  if (layer.parent === 'companion') {
    const [x, y, w, h] = layer.rect;
    const roll = layer.name === 'whale' ? 0.16 * nudge : -0.16 * nudge;
    return turn(
      [x + w * 0.5, y + h * 0.5],
      roll + 0.037 * Math.sin(time * 1.85),
      ...pose.companion,
    );
  }
  if (layer.name === 'boat') {
    const [x, y, w, h] = layer.rect;
    return turn(
      [x + w * 0.5, y + h * 0.85],
      0.026 * Math.sin(time * 1.73),
      39 * Math.sin(time * 0.22),
      1.72 * Math.sin(time * 1.48),
    );
  }
  const base = parent?.rotation ?? joint(layer.parent, pose);
  const bob = layer.bob;
  if (!bob) return base;
  const start = ramp(0, 1.05, pose.time);
  const phase = (pose.time * tau) / (bob.period ?? 5.86) - (bob.delay ?? 0);
  const reaction = 0.66 * Math.sin(phase) + 0.27 * pose.wind + 0.07 * Math.sin(phase * 2.62);
  let theta = ((bob.degrees * tau) / 360) * reaction * start;
  if (layer.name === 'pendant' && pose.theme === 'hush-bell') {
    const dt = Math.max(0, t - 0.08);
    // The bell swings ahead of the raised wrist, then falls quiet.
    theta = 0.36 * theta + 0.29 * Math.sin(dt * 6.2) * Math.exp(-dt * 1.44);
  }
  if (pose.theme === 'first-spring' && layer.parent === 'head' && pose.gesture) {
    // The chain cancels part of the head tilt under gravity. The short
    // links settle first and the long red fringe trails the bell.
    theta = pose.gesture.hang + theta * 0.67;
  }
  if (layer.name === 'lantern') {
    const dt = Math.max(0, t - 0.68);
    theta += 0.113 * Math.sin(dt * 3.62) * Math.exp(-dt * 0.74);
  }
  const [dx, dy] = parent ? drift(bob.pivot, parent.layer, unit, pose) : [0, 0];
  return compose(turn(bob.pivot, theta, dx, dy), base);
}

export const colorOf = (hex = '#ffcf80') =>
  [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);

function lanternProjection(gpu: Device, plate: HTMLImageElement, rig: LunarRig) {
  const sample = document.createElement('canvas');
  sample.width = 112;
  sample.height = 72;
  const ctx = sample.getContext('2d');
  if (!ctx) return;
  const sx = plate.naturalWidth / rig.plate[0],
    sy = plate.naturalHeight / rig.plate[1];
  ctx.filter = 'blur(1.8px)';
  ctx.drawImage(
    plate,
    (rig.event[0] - 117) * sx,
    (rig.event[1] - 54) * sy,
    238 * sx,
    154 * sy,
    0,
    0,
    sample.width,
    sample.height,
  );
  return gpu.texture(sample);
}

export function makeActor(
  gpu: Device,
  rig: LunarRig,
  layers: Layer[],
  images: Map<string, HTMLImageElement>,
  dark: boolean,
  theme: LunarTheme,
  illuminate: boolean,
) {
  const { gl } = gpu;
  const invitation = theme === 'bell-call' || theme === 'first-spring' ? theme : undefined;
  const shader = gpu.program(
    invitation
      ? `#define INVITATION
${actorVertex}`
      : actorVertex,
    theme === 'palm-seal'
      ? `#define SPECTACLES
${actorFragment}`
      : actorFragment,
  );
  const attributes: [string, number][] = [
    ['point', 2],
    ['joints', 4],
    ['arms', 4],
    ['breeze', 4],
  ];
  if (invitation) attributes.push(['follow', 3]);
  const at = shader.at;
  shader.use();
  const unit = rig.actor[1] / 1536;
  const closed = images.get('closed');
  const patch = closed && gpu.texture(closed);
  const plate = images.get('scene');
  const lit = illuminate && images.has('hero');
  const grounded = lit && !!plate;
  const room = grounded && dark && nightRooms[theme];
  if (room) {
    gl.uniform4f(at('stage'), ...rig.bounds);
    gl.uniform3fv(at('sky'), colorOf(room.shade));
    gl.uniform3fv(at('key'), colorOf(room.side));
    gl.uniform3fv(at('bounce'), colorOf(room.bounce));
  }
  const lamp =
    grounded && theme === 'after-midnight' && plate && lanternProjection(gpu, plate, rig);
  const pieces = layers
    .filter((x) => !x.effect && !['scene', 'closed'].includes(x.name))
    .map((layer) => ({
      layer,
      mesh: gpu.mesh(bindMesh(rig, layer, invitation)),
      texture: gpu.texture(images.get(layer.name)!),
    }));
  const [red, green, blue] = colorOf(rig.tint);
  const profiles = gpu.texture(lidStrip(rig.lids));
  gl.uniform1i(at('eyelids'), 3);
  gl.uniform4f(at('extent'), ...rig.lids[0][0], ...rig.lids[1][0]);
  gl.uniform4f(at('mouth'), ...rig.mouth[0], ...rig.mouth[1]);
  gl.uniform4f(at('patch'), ...(rig.closed ?? ([0, 0, 0, 0] as const)));
  gl.uniform1i(at('projection'), lamp ? 2 : 0);
  gl.uniform1i(at('art'), 0);
  gl.uniform1i(at('closed'), closed ? 1 : 0);
  const eyes = rig.eyes.map(([left, top, right, bottom, stroke, iris], i) => {
    const name = i ? 'right' : 'left';
    gl.uniform4f(at(name + 'Box'), ...left, ...right);
    return {
      at: at(name + 'Iris'),
      x: iris?.[0] ?? (top[0] + bottom[0]) / 2,
      y: iris?.[1] ?? (top[1] + bottom[1]) / 2,
      stroke,
    };
  });
  const anchors = new Map<string, { layer: Layer; rotation: Turn }>();

  return (layout: Layout, pose: Pose) => {
    const { width, height } = layout;
    shader.use();
    profiles(3);
    patch?.(1);
    if (lamp) {
      lamp(2);
      const [x, y] = rig.shoulders[0];
      const a = beat(pose.t, 1.82, 3.06, 4.08, 6.73);
      gl.uniform4f(
        at('beam'),
        x - 91 + 57 * pose.tilt,
        Math.max(rig.neck[1] + 48, y) + 11 * pose.breath,
        218,
        139,
      );
      gl.uniform1f(at('lanternLight'), a * (dark ? 0.92 : 0.78));
    }
    anchors.clear();
    gl.uniform4f(at('head'), ...pose.head);
    gl.uniform4f(at('grip'), ...pose.hand);
    gl.uniform4f(at('otherGrip'), ...pose.otherHand);
    gl.uniform2f(at('elbow'), ...pose.elbow);
    gl.uniform2f(at('otherElbow'), ...pose.otherElbow);
    gl.uniform4f(at('shoulder'), ...pose.body);
    if (pose.gesture) {
      const { hang, hair } = pose.gesture;
      // A pendant adds its own rotation to the head transform.
      const [c, s] = compose(turn([0, 0], hang), pose.head);
      gl.uniform2f(at('swing'), c - pose.head[0], s - pose.head[1]);
      gl.uniform2f(at('hairDrag'), ...hair);
    }
    gl.uniform4f(
      at('chest'),
      pose.breath * 3.3 * unit,
      pose.time,
      pose.wind,
      ramp(0, 1.05, pose.time),
    );
    for (const [i, eye] of eyes.entries())
      gl.uniform4f(eye.at, eye.x, eye.y, eye.stroke, patch ? pose.blink[i] : 0);
    const lips = expressionAt(pose);
    if (lips) {
      const sourcePixel = (rig.actor[0] * width) / (gl.drawingBufferWidth * layout.actor.width);
      gl.uniform4f(at('expression'), lips.depth, lips.closure, sourcePixel * 0.68, lips.bow);
    }
    const lightPos = propPoint(rig, pose, rig.glow);
    const edge = !grounded
      ? 0
      : dark
        ? 0.91 + 0.081 * Math.sin(pose.time * 2.5)
        : 0.18 * pose.reach;
    for (const { layer, mesh, texture } of pieces) {
      const scene = layer.space === 'scene';
      const body = layer.name === 'hero';
      const shadow = layer.name === 'shadow';
      const box = scene ? layout.scene : layout.actor;
      const size = scene ? rig.plate : rig.actor;
      const rotation = localTurn(layer, pose, rig, anchors);
      anchors.set(layer.name, { layer, rotation });
      gl.uniform4f(at('local'), ...rotation);
      const frameX = (box.left * 2) / width - 1,
        frameY = 1 - (box.top * 2) / height;
      const sx = (box.width * 2) / (size[0] * width),
        sy = (-box.height * 2) / (size[1] * height);
      gl.uniform4f(
        at('hull'),
        ...(scene || shadow || layer.parent === 'companion' ? identity : pose.hull),
      );
      gl.uniform4f(at('swimming'), ...(layer.name === 'whale' ? layer.rect : identity));
      gl.uniform2f(
        at('water'),
        grounded && (body || layer.name === 'prow-bell') ? (rig.waterline ?? 0) : 0,
        pose.time,
      );
      gl.uniform4f(at('rect'), ...layer.rect);
      gl.uniform4f(at('look'), ...pose.glance, lit ? pose.reach : 0, body ? pose.smile : -1);
      gl.uniform4f(at('tint'), red, green, blue, scene || shadow ? 0 : edge);
      texture();
      shader.bind(mesh.vbo, attributes);
      if (lit && layer.shadow) {
        const [dx, dy] = layer.shadow;
        gl.uniform4f(at('frame'), frameX + sx * dx, frameY + sy * dy, sx, sy);
        gl.uniform4f(at('light'), 0, 0, 0, dark ? -0.3 : -0.21);
        mesh.draw();
      }
      gl.uniform4f(at('frame'), frameX, frameY, sx, sy);
      gl.uniform4f(
        at('light'),
        ...lightPos,
        156 * unit,
        !lit || scene || shadow
          ? 0
          : layer.luminous
            ? 0.34 * pose.reach
            : 0.2 * pose.reach + 0.08 * pose.look,
      );
      mesh.draw();
    }
  };
}
