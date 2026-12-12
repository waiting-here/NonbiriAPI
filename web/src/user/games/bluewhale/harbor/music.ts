const musicUrls = {
  lobby: new URL('./music/harbor-lobby.mp3', import.meta.url).href,
  battle: new URL('./music/harbor-battle.mp3', import.meta.url).href,
  accelerated: new URL('./music/harbor-accelerated.mp3', import.meta.url).href,
  win: new URL('./music/harbor-win.mp3', import.meta.url).href,
  draw: new URL('./music/harbor-draw.mp3', import.meta.url).href,
};

export type HarborTrack = keyof typeof musicUrls;

type NetworkConnection = {
  readonly saveData?: boolean;
  readonly effectiveType?: string;
};

function isConstrainedNetwork(): boolean {
  if (typeof navigator === 'undefined') return false;
  if (navigator.onLine === false) return true;
  const conn = (navigator as Navigator & { readonly connection?: NetworkConnection }).connection;
  if (!conn) return false;
  return (
    conn.saveData === true || conn.effectiveType === 'slow-2g' || conn.effectiveType === '2g'
  );
}

async function readTrack(track: HarborTrack): Promise<ArrayBuffer> {
  const response = await fetch(musicUrls[track]);
  if (!response.ok) throw new Error('Music unavailable: ' + track);
  return response.arrayBuffer();
}

type MusicVoice = {
  source: AudioBufferSourceNode;
  gain: GainNode;
  start: number;
  retiring: boolean;
};

export class HarborMusic {
  private readonly buffers = new Map<HarborTrack, Promise<AudioBuffer>>();
  private readonly failed = new Set<HarborTrack>();
  private readonly voices = new Set<MusicVoice>();
  private readonly onOnline = () => this.retryFailed();
  private target: HarborTrack | null = 'lobby';
  private audible = false;
  private scheduled?: HarborTrack;
  private waiting?: HarborTrack;
  private epoch?: number;
  private disposed = false;
  constructor(
    private ctx: AudioContext,
    private bus: GainNode,
  ) {
    if (typeof window !== 'undefined') {
      window.addEventListener('online', this.onOnline);
    }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', this.onOnline);
    }
    this.select(null, false);
  }

  retryFailed() {
    if (this.disposed || !this.failed.size) return;
    this.failed.clear();
    this.refresh();
  }

  private buffer(track: HarborTrack) {
    let load = this.buffers.get(track);
    if (!load) {
      load = readTrack(track)
        .then((bytes) => this.ctx.decodeAudioData(bytes))
        .then((decoded) => {
          this.failed.delete(track);
          // The looping source holds the finale while it plays. Don't pin another
          // two full stereo buffers for the rest of the session.
          if (track === 'win' || track === 'draw') this.buffers.delete(track);
          return decoded;
        })
        .catch((error) => {
          this.buffers.delete(track);
          this.failed.add(track);
          throw error;
        });
      this.buffers.set(track, load);
    }
    return load;
  }

  select(track: HarborTrack | null, audible: boolean) {
    if (this.scheduled && (track === null || (!this.audible && this.scheduled !== track))) {
      const stop = this.ctx.currentTime + (this.audible && audible ? 0.025 : 0);
      for (const voice of this.voices) {
        voice.retiring = true;
        voice.source.stop(stop);
      }
      this.scheduled = undefined;
    }
    this.target = track;
    this.audible = audible;
    this.refresh();
  }

  refresh() {
    if (this.disposed) return;
    const track = this.target;
    if (
      !track ||
      !this.audible ||
      this.ctx.state !== 'running' ||
      this.scheduled === track ||
      this.waiting === track ||
      this.failed.has(track)
    )
      return;
    this.waiting = track;
    void this.buffer(track)
      .then((buffer) => {
        if (
          this.disposed ||
          !this.audible ||
          this.ctx.state !== 'running' ||
          this.target !== track ||
          this.scheduled === track
        )
          return;
        this.play(buffer);
        this.scheduled = track;
        // Only warm the boss arrangement once the player has set sail on an unconstrained connection.
        if (
          track === 'battle' &&
          !isConstrainedNetwork() &&
          !this.failed.has('accelerated')
        ) {
          void this.buffer('accelerated').catch(() => {});
        }
      })
      .catch(() => {
        // The previous arrangement can continue if a music file is unavailable.
      })
      .finally(() => {
        if (this.waiting === track) this.waiting = undefined;
      });
  }

  private play(buffer: AudioBuffer) {
    const now = this.ctx.currentTime;
    const beat = buffer.duration / 192;
    this.epoch ??= now + 0.025;
    const beatIndex = Math.max(0, Math.ceil((now + 0.025 - this.epoch) / beat));
    const start = this.epoch + beatIndex * beat;
    const end = start + beat;
    // All harbor arrangements share the same 192-beat loop. Source offsets
    // and gain envelopes share the audio clock, including across a loop boundary.
    for (const v of this.voices) {
      if (v.start > now && v.start >= start - 0.00001) {
        v.source.stop();
      } else if (!v.retiring) {
        v.gain.gain.setValueAtTime(1, start);
        v.gain.gain.linearRampToValueAtTime(0, end);
        v.source.stop(end);
        v.retiring = true;
      }
    }
    const source = this.ctx.createBufferSource();
    const gain = this.ctx.createGain();
    const voice = { source, gain, start, retiring: false };
    source.buffer = buffer;
    source.loop = true;
    source.loopEnd = buffer.duration;
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(1, end);
    source.connect(gain);
    gain.connect(this.bus);
    this.voices.add(voice);
    source.onended = () => {
      source.disconnect();
      gain.disconnect();
      this.voices.delete(voice);
    };
    source.start(start, (beatIndex % 192) * beat);
  }
}
