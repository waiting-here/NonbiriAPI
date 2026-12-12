import type { LunarTheme } from '../special-scenes';
import type { Device } from './device';
import type { Layout } from './layout';
import { beat, type Pose } from './performance';
import type { LunarRig } from './types';
import { colorOf } from './actor';

const vertex = `
attribute vec2 point;
uniform vec4 crop;
varying vec2 uv;
void main(){
  uv=crop.xy+point*crop.zw;
  gl_Position=vec4(point*vec2(2.,-2.)+vec2(-1.,1.),0.,1.);
}
`;

const fragment = `
precision highp float;
varying vec2 uv;
uniform sampler2D scene,river;
uniform vec2 size,centre;
uniform vec2 lamps[8];
uniform vec3 tint;
uniform float seconds,accent,night,reach;
uniform bool hasWater, illuminate;
float lamp(vec2 p,float radius) {
  vec2 q=p/radius;
  return 1./(1.+dot(q,q)*2.7);
}
void main(){
  if(!illuminate){gl_FragColor=texture2D(scene,uv);return;}
  vec2 p=uv*size;
  vec2 q=uv;
  float ripple=0.;
  if(hasWater) {
    float bank=texture2D(river,uv).a;
    if(bank>0.){
      float t=seconds;
      float s=sin(p.x*.029+p.y*.071-t*1.4);
      float swell=sin(p.x*.008-p.y*.391+t*1.86+sin(p.y*.093+t*.8)+.64*s);
      float eddy=sin(p.x*.033+p.y*.218+t*1.36+1.25*s);
      float lift=swell*.68+eddy*.32;
      q+=bank*vec2(1.38*eddy+1.77*s,2.3*lift)/size;
      ripple=pow(max(0.,lift),5.)*bank;
    }
  }
  vec3 color=texture2D(scene,q).rgb;
  float warm=lamp(p-centre,size.y*.137)*accent;
  for(int i=0;i<8;i++){
    float phase=float(i)*1.74;
    float pulse=.5+.32*sin(seconds*(1.53+.18*float(i))+phase)+.18*sin(seconds*4.67-phase);
    float flare=lamp(p-lamps[i],size.y*reach*(.071+.021*night));
    warm+=flare*(.025+.145*pulse+night*(.13+.084*pulse));
  }
  color+=tint*warm*(1.-color);
  color+=(1.-color)*ripple*vec3(.23,.24,.27);
  gl_FragColor=vec4(color,1.);
}
`;

/** Keep banks, mullions and railings rigid even when the water is moving. */
function waterMask(rig: LunarRig) {
  const mask = document.createElement('canvas');
  mask.width = Math.min(1024, rig.plate[0]);
  mask.height = Math.round((mask.width * rig.plate[1]) / rig.plate[0]);
  const ctx = mask.getContext('2d');
  if (!ctx) throw new Error('renderer-unavailable');
  ctx.scale(mask.width / rig.plate[0], mask.height / rig.plate[1]);
  ctx.beginPath();
  for (const point of rig.water!) ctx.lineTo(...point);
  ctx.closePath();
  ctx.fill();
  return mask;
}

export function makeScenery(
  gpu: Device,
  rig: LunarRig,
  image: HTMLImageElement,
  dark: boolean,
  illuminate: boolean,
  theme: LunarTheme,
) {
  const { gl } = gpu;
  const shader = gpu.program(vertex, fragment);
  const quad = gpu.mesh({
    vertices: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
    indices: new Uint16Array([0, 1, 2, 0, 2, 3]),
  });
  const plate = gpu.texture(image);
  const river = illuminate && rig.water?.length ? gpu.texture(waterMask(rig)) : undefined;
  shader.use();
  gl.uniform1i(shader.at('scene'), 0);
  gl.uniform1i(shader.at('illuminate'), illuminate ? 1 : 0);
  gl.uniform1i(shader.at('river'), river ? 1 : 0);
  gl.uniform1i(shader.at('hasWater'), river ? 1 : 0);
  gl.uniform1f(shader.at('night'), dark ? 1 : 0);
  gl.uniform1f(shader.at('reach'), theme === 'spring-tide' || theme === 'star-embrace' ? 0.45 : 1);
  gl.uniform2f(shader.at('size'), ...rig.plate);
  gl.uniform2f(shader.at('centre'), ...rig.event);
  gl.uniform3fv(shader.at('tint'), colorOf(theme === 'spring-tide' ? '#ffad54' : rig.tint));
  const lamps = new Float32Array(16).fill(-1e5);
  for (const [i, p] of rig.lights?.slice(0, 8).entries() ?? []) lamps.set(p, i * 2);
  gl.uniform2fv(shader.at('lamps[0]'), lamps);

  return ({ scene, width, height }: Layout, pose: Pose) => {
    shader.use();
    plate();
    river?.(1);
    shader.bind(quad.vbo, [['point', 2]]);
    gl.uniform4f(
      shader.at('crop'),
      -scene.left / scene.width,
      -scene.top / scene.height,
      width / scene.width,
      height / scene.height,
    );
    gl.uniform1f(shader.at('seconds'), pose.time);
    let accent = 0.047 + 0.12 * pose.reach + (dark ? 0.046 : 0);
    if (pose.theme === 'first-spring') accent = 0.16 * beat(pose.t, 3, 3.31, 3.7, 4.93);
    if (pose.theme === 'ink-spring') accent = 0.016 + 0.068 * pose.look;
    if (pose.theme === 'star-embrace') accent = 0;
    if (pose.theme === 'spring-tide') accent = 0.11 * beat(pose.t, 0.96, 1.76, 2.81, 4.64);
    if (pose.theme === 'after-midnight')
      accent = 0.16 + 0.18 * pose.smile + 0.083 * Math.sin(pose.time * 3.71);
    gl.uniform1f(shader.at('accent'), accent);
    quad.draw();
  };
}
