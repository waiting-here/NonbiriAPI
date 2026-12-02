import { trawlTiming } from './content';

type Wave = 'sine' | 'triangle' | 'pulse' | 'noise';
const tone = (wave: Wave, hz: number, to: number, length: number, gain: number, at = 0) =>
  ({ wave, hz, to, length, gain, at });
const phrase = (notes: number[], spacing: number, gain: number, length = 0.14, at = 0) =>
  notes.map((hz, i) => tone('triangle', hz, hz, length, gain, at + i * spacing));
const reelAt = trawlTiming.duration * trawlTiming.reel;
const sounds = {
  shot: [tone('triangle', 455, 145, 0.078, 0.0275), tone('pulse', 880, 330, 0.025, 0.0105)],
  cannon: [tone('pulse', 190, 56, 0.19, 0.055), tone('noise', 1200, 230, 0.14, 0.067)],
  hit: [tone('noise', 2100, 430, 0.06, 0.0315), tone('triangle', 155, 67, 0.055, 0.026)],
  arc: [tone('pulse', 900, 145, 0.09, 0.038), tone('noise', 3300, 600, 0.075, 0.04, 0.038)],
  dash: [tone('noise', 3300, 300, 0.17, 0.062), tone('triangle', 760, 135, 0.16, 0.042)],
  ready: phrase([587, 880], 0.045, 0.029, 0.09),
  dodge: [tone('sine', 784, 1046, 0.12, 0.048), ...phrase([1175, 1568], 0.065, 0.042, 0.12, 0.055)],
  trawl: [
    tone('noise', 700, 2900, 0.17, 0.068), tone('triangle', 225, 560, 0.16, 0.043),
    tone('pulse', 675, 225, 0.27, 0.042, reelAt),
    ...phrase([740, 554, 370], 0.065, 0.032, 0.075, reelAt + 0.035),
  ],
  guard: [tone('triangle', 690, 480, 0.09, 0.046), tone('sine', 1180, 1060, 0.13, 0.032)],
  hurt: [tone('pulse', 184, 53, 0.26, 0.0355), tone('noise', 1800, 190, 0.19, 0.039)],
  pickup: [tone('sine', 910, 1250, 0.102, 0.030), tone('triangle', 1550, 1690, 0.052, 0.011)],
  lunch: [...phrase([392, 494, 659], 0.077, 0.056, 0.19), tone('sine', 196, 392, 0.22, 0.037)],
  horseshoe: [tone('triangle', 180, 1080, 0.25, 0.053), tone('pulse', 270, 1350, 0.17, 0.025, 0.05)],
  ticket: [...phrase([880, 1175, 880, 1568], 0.062, 0.049), tone('sine', 2093, 2093, 0.2, 0.024, 0.186)],
  fuel: [tone('pulse', 135, 340, 0.13, 0.042), tone('pulse', 195, 710, 0.22, 0.047, 0.105)],
  contract: [...phrase([392, 523, 659, 784], 0.064, 0.057, 0.18), tone('sine', 262, 392, 0.25, 0.043)],
  choose: phrase([523, 784], 0.063, 0.075),
  level: [...phrase([523, 659, 784, 1046], 0.068, 0.059, 0.2), tone('sine', 262, 523, 0.25, 0.044)],
  think: [...phrase([392, 523, 659, 784, 1046], 0.044, 0.053), tone('pulse', 196, 392, 0.27, 0.039)],
  alarm: [tone('pulse', 349, 415, 0.12, 0.052), tone('pulse', 349, 415, 0.16, 0.053, 0.17)],
  boss: [tone('pulse', 196, 262, 0.22, 0.059), tone('pulse', 196, 392, 0.3, 0.061, 0.25),
    tone('triangle', 98, 65, 0.55, 0.078)],
  phase: [tone('pulse', 466, 622, 0.13, 0.056), tone('pulse', 622, 831, 0.18, 0.058, 0.15)],
  boom: [tone('noise', 2200, 100, 0.36, 0.094), tone('sine', 132, 34, 0.44, 0.076)],
  win: [...phrase([392, 494, 587, 784, 988, 1175], 0.09, 0.066, 0.23),
    ...phrase([196, 247, 294, 392], 0.15, 0.052, 0.27)],
  lose: [...phrase([392, 330, 277, 196], 0.138, 0.061, 0.24), tone('sine', 131, 65, 0.42, 0.057, 0.28)],
};
export type ArcadeCue = keyof typeof sounds;

// Render once per cue. A full volley or a cascade of chips plays from the same short PCM buffers.
function render(ctx: AudioContext, cue: ArcadeCue) {
  const layers = sounds[cue];
  const rate = 24000;
  const length = Math.ceil(Math.max(...layers.map(n => n.at + n.length)) * rate);
  const buffer = ctx.createBuffer(1, length, rate);
  const pcm = buffer.getChannelData(0);
  for (const n of layers) {
    const start = Math.round(n.at * rate);
    const count = Math.min(Math.round(n.length * rate), length - start);
    const attack = Math.min(Math.round(0.006 * rate), Math.floor(count / 4));
    const sweep = (n.to / n.hz) ** (1 / count);
    const decay = 0.004 ** (1 / (count - attack));
    let phase = 0, hz = n.hz, envelope = 1, seed = 1729, noise = 0;
    for (let i = 0; i < count; i++) {
      phase = (phase + hz / rate) % 1;
      let wave: number;
      switch (n.wave) {
        case 'pulse':
          wave = Math.tanh(2.8 * Math.sin(phase * Math.PI * 2));
          break;
        case 'triangle':
          wave = 1 - 4 * Math.abs(phase - 0.5);
          break;
        case 'noise':
          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
          noise += (seed / 2147483648 - 1 - noise) * Math.min(0.96, hz * 5 / rate);
          wave = noise;
          break;
        default:
          wave = Math.sin(phase * Math.PI * 2);
      }
      pcm[start + i] += wave * n.gain * (i < attack ? i / attack : envelope);
      if (i >= attack) envelope *= decay;
      hz *= sweep;
    }
  }
  return buffer;
}

const ordinary = new Set<ArcadeCue>(['shot', 'hit', 'pickup', 'arc', 'ready']);
const important = new Set<ArcadeCue>(['hurt', 'alarm', 'boss', 'phase', 'level', 'think', 'win', 'lose']);
const chipPitches = [1, 1.1225, 1.26, 1.4983, 1.6818];
const shotPitches = [1, 1.045, 0.955];

export class ArcadeEffects {
  private buffers = new Map<ArcadeCue, AudioBuffer>();
  private voices = new Map<AudioBufferSourceNode, { priority: number; gain: GainNode }>();
  private last = new Map<ArcadeCue, number>();
  private chips = 0;
  private shots = 0;
  constructor(private ctx: AudioContext, private bus: GainNode) {}

  get playing() {
    return this.voices.size > 0;
  }

  play(cue: ArcadeCue) {
    const now = this.ctx.currentTime;
    const last = this.last.get(cue) ?? -10;
    const spacing = cue === 'guard' ? 0.32 : cue === 'pickup' ? 0.14 : cue === 'hit' ? 0.12 : 0.09;
    if (now - last < spacing) return;
    const priority = important.has(cue) ? 2 : ordinary.has(cue) ? 0 : 1;
    if (this.voices.size >= 7) {
      const oldest = [...this.voices].find(([, v]) => v.priority < priority);
      if (!oldest) return;
      oldest[1].gain.gain.setTargetAtTime(0, now, 0.002);
      oldest[0].stop(now + 0.012);
      this.voices.delete(oldest[0]);
    }
    this.last.set(cue, now);
    let buffer = this.buffers.get(cue);
    if (!buffer) {
      buffer = render(this.ctx, cue);
      this.buffers.set(cue, buffer);
    }
    const voice = this.ctx.createBufferSource();
    const gain = this.ctx.createGain();
    voice.buffer = buffer;
    if (cue === 'pickup') {
      this.chips = now - last < 0.7 ? Math.min(this.chips + 1, chipPitches.length - 1) : 0;
      voice.playbackRate.value = chipPitches[this.chips];
    } else if (cue === 'shot' || cue === 'hit') {
      voice.playbackRate.value = shotPitches[this.shots++ % shotPitches.length];
    }
    voice.connect(gain);
    gain.connect(this.bus);
    this.voices.set(voice, { priority, gain });
    voice.onended = () => {
      this.voices.delete(voice);
      voice.disconnect();
      gain.disconnect();
    };
    voice.start();
  }

  reset(release = 0) {
    const stop = this.ctx.currentTime + release;
    for (const source of this.voices.keys()) source.stop(stop);
    this.voices.clear();
    this.last.clear();
    this.chips = this.shots = 0;
  }
}
