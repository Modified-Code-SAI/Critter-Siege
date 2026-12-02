import { clamp } from "@critter/shared";

export type BakedSfxId =
  | "explosion_sub"
  | "crater_debris"
  | "kinetic_impact";

/**
 * Pre-renders deterministic noise & sub-bass percussion layers once into reusable AudioBuffers
 * via OfflineAudioContext, reducing multi-node allocations during barrel chains and cluster hits.
 */
export class OfflineSfxBank {
  private readonly buffers = new Map<BakedSfxId, AudioBuffer>();
  private warmingPromise: Promise<void> | null = null;

  public warm(sampleRate = 44_100): Promise<void> {
    if (this.buffers.size === 3) {
      return Promise.resolve();
    }
    if (this.warmingPromise) {
      return this.warmingPromise;
    }
    if (typeof OfflineAudioContext === "undefined") {
      return Promise.resolve();
    }

    this.warmingPromise = Promise.all([
      this.bakeExplosionSub(sampleRate),
      this.bakeCraterDebris(sampleRate),
      this.bakeKineticImpact(sampleRate),
    ])
      .then(([sub, debris, impact]) => {
        this.buffers.set("explosion_sub", sub);
        this.buffers.set("crater_debris", debris);
        this.buffers.set("kinetic_impact", impact);
      })
      .catch(() => {
        // Non-fatal in restricted or mocked test AudioContext environments
      });

    return this.warmingPromise;
  }

  public play(
    ctx: BaseAudioContext,
    destination: AudioNode,
    id: BakedSfxId,
    gainValue = 0.65,
    playbackRate = 1.0,
  ): boolean {
    const buffer = this.buffers.get(id);
    if (!buffer) {
      return false;
    }
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = clamp(playbackRate, 0.5, 2.0);

    const gain = ctx.createGain();
    gain.gain.value = clamp(gainValue, 0, 1.5);

    source.connect(gain);
    gain.connect(destination);
    source.start(ctx.currentTime);
    return true;
  }

  private async bakeExplosionSub(sampleRate: number): Promise<AudioBuffer> {
    const duration = 0.65;
    const offline = new OfflineAudioContext(
      1,
      Math.ceil(sampleRate * duration),
      sampleRate,
    );
    const osc = offline.createOscillator();
    const gain = offline.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(118, 0);
    osc.frequency.exponentialRampToValueAtTime(28, duration);
    gain.gain.setValueAtTime(0.95, 0);
    gain.gain.exponentialRampToValueAtTime(0.001, duration);
    osc.connect(gain);
    gain.connect(offline.destination);
    osc.start(0);
    osc.stop(duration);
    return offline.startRendering();
  }

  private async bakeCraterDebris(sampleRate: number): Promise<AudioBuffer> {
    const duration = 0.48;
    const frames = Math.ceil(sampleRate * duration);
    const offline = new OfflineAudioContext(1, frames, sampleRate);
    const noiseBuf = offline.createBuffer(1, frames, sampleRate);
    const data = noiseBuf.getChannelData(0);
    let seed = 0x9e3779b9;
    for (let i = 0; i < frames; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const white = (seed / 0xffffffff) * 2 - 1;
      const env = Math.pow(1 - i / frames, 2.2);
      data[i] = white * env;
    }
    const src = offline.createBufferSource();
    src.buffer = noiseBuf;
    const filter = offline.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.setValueAtTime(920, 0);
    filter.frequency.exponentialRampToValueAtTime(240, duration);
    filter.Q.value = 1.4;
    src.connect(filter);
    filter.connect(offline.destination);
    src.start(0);
    return offline.startRendering();
  }

  private async bakeKineticImpact(sampleRate: number): Promise<AudioBuffer> {
    const duration = 0.16;
    const offline = new OfflineAudioContext(
      1,
      Math.ceil(sampleRate * duration),
      sampleRate,
    );
    const osc = offline.createOscillator();
    const gain = offline.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(340, 0);
    osc.frequency.exponentialRampToValueAtTime(58, duration);
    gain.gain.setValueAtTime(0.85, 0);
    gain.gain.exponentialRampToValueAtTime(0.001, duration);
    osc.connect(gain);
    gain.connect(offline.destination);
    osc.start(0);
    osc.stop(duration);
    return offline.startRendering();
  }
}
