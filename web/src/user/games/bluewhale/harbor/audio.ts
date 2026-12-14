import { ArcadeEffects, type ArcadeCue } from './effects';
import { HarborMusic, type HarborTrack } from './music';

// The previous arcade mix sits at 80% on each fader.
export const defaultVolume = 80;
export type VolumeLevels = { musicVolume: number; effectsVolume: number };
const volumeFade = 0.025;

function setGain(bus: GainNode, target: number, seconds: number) {
  const now = bus.context.currentTime;
  const gain = bus.gain;
  if (seconds === 0 || bus.context.state !== 'running') {
    gain.cancelScheduledValues(0);
    gain.value = target;
    return;
  }
  const current = gain.value;
  gain.cancelScheduledValues(now);
  gain.setValueAtTime(current, now);
  gain.linearRampToValueAtTime(target, now + seconds);
}

export class HarborAudio {
  private ctx?: AudioContext;
  private master?: GainNode;
  private musicBus?: GainNode;
  private effectsBus?: GainNode;
  private score?: HarborMusic;
  private effects?: ArcadeEffects;
  private scene: HarborTrack = 'lobby';
  private quiet = false;
  private audible = false;
  private activated = false;
  private musicVolume = defaultVolume;
  private effectsVolume = defaultVolume;

  dispose() {
    this.audible = false;
    this.activated = false;
    this.score?.dispose();
    if (this.ctx) void this.ctx.close().catch(() => {});
  }

  private get musicGain() {
    return (this.quiet ? 0.23 : 0.39) * this.musicVolume / defaultVolume;
  }

  present(scene: HarborTrack, quiet: boolean, enabled: boolean, { musicVolume, effectsVolume }: VolumeLevels) {
    const audible = enabled && (musicVolume > 0 || effectsVolume > 0);
    const wasMusicAudible = this.audible && this.musicVolume > 0;
    const isMusicAudible = audible && musicVolume > 0;
    const outputChanged = audible !== this.audible;
    const dimChanged = quiet !== this.quiet;
    const musicChanged = musicVolume !== this.musicVolume || dimChanged;
    const effectsChanged = effectsVolume !== this.effectsVolume;
    if (this.scene === scene && !outputChanged && !musicChanged && !effectsChanged) return;
    this.scene = scene;
    this.quiet = quiet;
    this.audible = audible;
    this.musicVolume = musicVolume;
    this.effectsVolume = effectsVolume;
    if (!wasMusicAudible && isMusicAudible) {
      this.score?.retryFailed();
    }
    this.score?.select(musicVolume > 0 ? scene : null, audible);
    if (!this.ctx || !this.master || !this.musicBus || !this.effectsBus) return;
    if (musicChanged) setGain(this.musicBus, this.musicGain, audible ? (dimChanged ? 0.15 : volumeFade) : 0);
    if (effectsChanged) {
      setGain(this.effectsBus, effectsVolume / defaultVolume, audible && this.effects?.playing ? volumeFade : 0);
      if (audible && effectsVolume === 0) this.effects?.reset(volumeFade);
    }
    if (!outputChanged) return;
    this.master.gain.value = audible ? 1 : 0;
    if (!audible) {
      this.effects?.reset();
      void this.ctx.suspend().then(() => {
        if (this.audible && this.activated) this.unlock();
      }).catch(() => {});
    } else if (this.activated) this.unlock();
  }

  unlock(gesture = true) {
    if (!this.audible) return;
    this.activated ||= gesture;
    try {
      if (!this.ctx) {
        const C = window.AudioContext ||
          (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!C) return;
        const ctx = this.ctx = new C();
        this.master = ctx.createGain();
        const limiter = ctx.createDynamicsCompressor();
        limiter.threshold.value = -3;
        limiter.knee.value = 0;
        limiter.ratio.value = 16;
        limiter.attack.value = 0.003;
        limiter.release.value = 0.08;
        this.master.connect(limiter);
        limiter.connect(ctx.destination);
        this.musicBus = ctx.createGain();
        this.musicBus.gain.value = this.musicGain;
        this.musicBus.connect(this.master);
        this.effectsBus = ctx.createGain();
        this.effectsBus.gain.value = this.effectsVolume / defaultVolume;
        this.effectsBus.connect(this.master);
        this.score = new HarborMusic(ctx, this.musicBus);
        this.effects = new ArcadeEffects(ctx, this.effectsBus);
        ctx.onstatechange = () => this.score?.refresh();
        this.score.select(this.musicVolume > 0 ? this.scene : null, this.audible);
      }
      if (this.activated && this.ctx.state !== 'running')
        void this.ctx.resume().then(() => this.score?.refresh()).catch(() => {});
      else if (gesture) this.score?.refresh();
    } catch {
      // The game can also run on devices without a usable audio output.
    }
  }

  cue(id: ArcadeCue) {
    if (!this.audible || !this.effectsVolume || !this.ctx || this.ctx.state === 'closed') return;
    if (this.ctx.state === 'running' || (id === 'choose' && this.activated)) this.effects?.play(id);
  }

  reset() {
    this.effects?.reset();
  }
}
