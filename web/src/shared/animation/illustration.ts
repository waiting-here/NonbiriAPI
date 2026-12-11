import type { ArtworkPlayback } from './artwork-playback';
import { userBusy } from './activity';

export type EyelidProfile = {
  bounds: [number, number, number, number];
  rows: [number[], number[]];
};
export const eyelidProfileWidth = 48;

const smooth = (value: number) => {
  const t = Math.max(0, Math.min(1, value));
  return t * t * (3 - 2 * t);
};

type Blink = readonly [start: number, close: number, hold: number, release: number];
const relaxed: Blink = [2.2, 0.13, 0.045, 0.24];
const ordinary: Blink[] = [relaxed, [7.4, 0.13, 0.045, 0.24], [13.1, 0.13, 0.045, 0.24]];
const listening: Blink[] = [relaxed, [6.42, 0.155, 0.1, 0.32], [14.25, 0.11, 0.035, 0.18]];
const curious: Blink[] = [
  relaxed,
  [5.88, 0.105, 0.045, 0.17],
  [6.38, 0.115, 0.025, 0.225],
  [12.35, 0.125, 0.04, 0.23],
];
const reflective: Blink[] = [relaxed, [8.4, 0.18, 0.22, 0.41], [14.8, 0.12, 0.045, 0.24]];
const rhythms: Record<string, Blink[]> = {
  celestial: listening,
  wandering: curious,
  amber: reflective,
  mirrorsea: [relaxed, [5.18, 0.12, 0.035, 0.23], [11.5, 0.145, 0.11, 0.33]],
  tomorrow: [relaxed, [6.1, 0.1, 0.035, 0.18], [6.62, 0.12, 0.05, 0.24], [12, 0.14, 0.06, 0.24]],
  chatgpt: listening,
  deepseek: curious,
  glm: reflective,
  gemini: [relaxed, [8.1, 0.12, 0.04, 0.18], [12.88, 0.14, 0.075, 0.285]],
};

/** Quick closure, hold at the lash line, then open more slowly. */
export function blinkAt(seconds: number, subject = ''): number {
  const cycle = seconds % 17.6;
  const name = subject.slice(subject.lastIndexOf('-') + 1);
  for (const [start, close, hold, release] of rhythms[name] ?? ordinary) {
    const t = cycle - start;
    if (t < 0) break;
    if (t < close) return smooth(t / close);
    if (t < close + hold) return 1;
    if (t < close + hold + release) return 1 - smooth((t - close - hold) / release);
  }
  return 0;
}

/**
 * Keep the fractional frame budget instead of rounding every frame up to a vsync.
 * Ambient backgrounds paint at a quarter rate while the user is typing or scrolling.
 */
export class PaintCadence {
  private next = -Infinity;
  private lastPaint: number | null = null;
  private sampleStart = 0;
  private samples = 0;
  private lateSamples = 0;
  private previousWindowWasSlow = false;
  constructor(
    private readonly interval = 1000 / 60,
    private readonly ambient = false,
    private readonly playback?: ArtworkPlayback,
  ) {}
  reset() {
    this.next = -Infinity;
    this.lastPaint = null;
    this.previousWindowWasSlow = false;
  }
  private samplePaint(now: number, step: number) {
    if (this.lastPaint === null) {
      // Ignore decoding, the first paint and the initial paints after becoming visible.
      this.sampleStart = now + 1500;
      this.samples = 0;
      this.lateSamples = 0;
    } else if (now >= this.sampleStart) {
      this.samples++;
      if (now - this.lastPaint > Math.max(50, step * 1.75)) this.lateSamples++;
      if (now - this.sampleStart >= 1500 && this.samples >= 8) {
        const slow = this.lateSamples * 4 >= this.samples * 3;
        if (slow && this.previousWindowWasSlow) this.playback?.pauseForSlowFrames();
        this.previousWindowWasSlow = slow;
        this.sampleStart = now;
        this.samples = 0;
        this.lateSamples = 0;
      }
    }
    this.lastPaint = now;
  }
  due(now: number): boolean {
    const everyRefresh = this.playback?.highest;
    if (!everyRefresh && now + 0.5 < this.next) return false;
    const step = !everyRefresh && this.ambient && userBusy(now) ? this.interval * 4 : this.interval;
    if (!everyRefresh) {
      if (!Number.isFinite(this.next) || now - this.next > step * 2) this.next = now + step;
      else this.next += step;
    }
    if (this.playback?.adaptToSlowFrames) this.samplePaint(now, step);
    return true;
  }
}

export const eyelidShader = `
// Each eye follows its painted contour. Only the lash ribbon is remapped;
// iris, highlights and all surrounding skin retain their original coordinates.
vec4 eyelid(vec2 p,vec4 box,float row,vec4 original) {
  if(blink<=0.) return original;
  vec2 q=(p-box.xy)/box.zw;
  if(q.x<=0. || q.x>=1. || q.y<=0. || q.y>=1.) return original;
  float sampleX=(q.x*${eyelidProfileWidth - 1}.0+.5)/${eyelidProfileWidth}.0;
  vec4 opened=texture2D(lids,vec2(sampleX,row));
  vec3 shut=texture2D(lids,vec2(sampleX,row+.25)).rgb;
  float edge=.012;
  float coverage=smoothstep(opened.r,opened.r+edge,q.y)
    *(1.-smoothstep(opened.g-edge,opened.g,q.y))
    *smoothstep(0.,.035,q.x)*(1.-smoothstep(.965,1.,q.x));
  coverage*=shut.z*smoothstep(0.,.075,blink);
  if(coverage<=0.) return original;
  float upper=mix(opened.b,shut.x,blink);
  float lower=mix(opened.a,shut.y,blink);
  float bottom=mix(opened.g,shut.y,blink*blink);
  float aperture=smoothstep(lower-edge,lower+edge,q.y)
    *(1.-smoothstep(bottom-edge,bottom,q.y))*(1.-smoothstep(.98,1.,blink));
  vec4 resting=texture2D(closed,p);
  // The final lash is drawn by the moving ribbon below. Keep it out of the
  // fixed skin fill, otherwise two lash lines appear during partial closure.
  vec2 skinAbove=vec2(p.x,box.y+max(0.,shut.x-.055)*box.w);
  vec2 skinBelow=vec2(p.x,box.y+min(1.,shut.y+.055)*box.w);
  float finalRibbon=smoothstep(shut.x-.025,shut.x,q.y)
    *(1.-smoothstep(shut.y,shut.y+.025,q.y));
  vec4 lidSkin=mix(texture2D(closed,skinAbove),texture2D(closed,skinBelow),
    clamp((q.y-shut.x)/max(.005,shut.y-shut.x),0.,1.));
  resting=mix(resting,lidSkin,finalRibbon);
  // Fill the authored eye opening at fixed coordinates; colour similarity
  // cannot distinguish an iris highlight from skin at full closure.
  vec4 color=mix(original,resting,1.-aperture);
  float ribbon=smoothstep(upper-edge,upper+edge,q.y)
    *(1.-smoothstep(lower-edge,lower+edge,q.y));
  float along=clamp((q.y-upper)/max(.005,lower-upper),0.,1.);
  vec2 fromOpen=vec2(p.x,box.y+mix(opened.b,opened.a,along)*box.w);
  vec2 fromClosed=vec2(p.x,box.y+mix(shut.x,shut.y,along)*box.w);
  vec4 lash=mix(texture2D(art,fromOpen),texture2D(closed,fromClosed),blink);
  color=mix(color,lash,ribbon);
  color=mix(color,texture2D(closed,p),smoothstep(.96,1.,blink));
  return mix(original,color,coverage);
}

`;
