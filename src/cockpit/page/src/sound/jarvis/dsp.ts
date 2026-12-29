/**
 * A tiny offline studio for the Jarvis sound set: every voice is a Web Audio graph built inside an
 * OfflineAudioContext and rendered once. Nothing is sampled or downloaded; oscillators, FM pairs, filtered noise and a
 * reverb whose impulse is made in code.
 */

/** A small seeded random source (mulberry32), so each variant is repeatable. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const noiseCache = new Map<number, AudioBuffer>();

function noiseBuffer(rate: number): AudioBuffer {
  let b = noiseCache.get(rate);
  if (b) return b;
  b = new AudioBuffer({ length: rate, numberOfChannels: 2, sampleRate: rate });
  const r = rng(91);
  for (let c = 0; c < 2; c++) { const d = b.getChannelData(c); for (let i = 0; i < d.length; i++) d[i] = r() * 2 - 1; }
  noiseCache.set(rate, b);
  return b;
}

/**
 * A reverb made in code from delay lines (Schroeder/Freeverb style): per side, four damped feedback combs in parallel
 * then two all-passes, with slightly different lengths left and right for width. Far cheaper to render than a
 * convolution and with no impulse to prepare. `seconds` is the decay time (RT60), `bright` 0..1 how long highs last.
 */
export function reverb(c: BaseAudioContext, seconds: number, bright: number): { input: AudioNode; output: AudioNode } {
  const input = new GainNode(c), output = new GainNode(c);
  const pre = new DelayNode(c, { delayTime: 0.012, maxDelayTime: 0.05 });
  input.connect(pre);
  const merge = new ChannelMergerNode(c, { numberOfInputs: 2 });
  const mono = new GainNode(c, { channelCount: 1, channelCountMode: 'explicit', gain: 0.5 });
  pre.connect(mono);
  const combs = [0.0297, 0.0371, 0.0411, 0.0437];
  const aps = [0.0051, 0.0037];
  for (const side of [0, 1]) {
    const sum = new GainNode(c, { gain: 0.25 });
    for (const d0 of combs) {
      const d = d0 * (side ? 1.037 : 1) * Math.max(0.6, Math.min(1.6, seconds / 2));
      const S = new GainNode(c);
      const dl = new DelayNode(c, { delayTime: d, maxDelayTime: 0.2 });
      const damp = new BiquadFilterNode(c, { type: 'lowpass', frequency: 2500 + bright * 9000, Q: 0.5 });
      const fb = new GainNode(c, { gain: Math.pow(10, (-3 * d) / seconds) });
      mono.connect(S); S.connect(dl); dl.connect(damp).connect(fb).connect(S);
      dl.connect(sum);
    }
    let x: AudioNode = sum;
    for (const a0 of aps) {
      const D = a0 * (side ? 1.09 : 1), g = 0.6;
      const v = new GainNode(c), dl = new DelayNode(c, { delayTime: D, maxDelayTime: 0.05 }), fb = new GainNode(c, { gain: g });
      const y = new GainNode(c), ng = new GainNode(c, { gain: -g });
      x.connect(v); v.connect(dl); dl.connect(fb).connect(v);
      v.connect(ng).connect(y); dl.connect(y);
      x = y;
    }
    x.connect(merge, 0, side);
  }
  merge.connect(output);
  return { input, output };
}

export interface VoiceOpts {
  gain?: number;
  pan?: number;
  attack?: number;
  /** Decay time constant in seconds (exponential). */
  decay?: number;
  /** How much goes to the small bright room / the long airy hall. */
  room?: number;
  hall?: number;
}

/** One render: a dry bus, a room and a hall send, gentle compression, then the destination. */
export class Studio {
  readonly ctx: OfflineAudioContext;
  readonly dry: GainNode;
  readonly roomIn: GainNode;
  readonly hallIn: GainNode;
  readonly r: () => number;
  /** Pitch multiplier for this variant (a hair off from 1 so repeats are never identical). */
  readonly tune: number;
  /** Time jitter scale in seconds for small things. */
  readonly jit: number;

  constructor(seconds: number, rate: number, seed: number, tune = 1, hallSeconds = 2.6) {
    this.ctx = new OfflineAudioContext({ numberOfChannels: 2, length: Math.ceil(seconds * rate), sampleRate: rate });
    this.r = rng(seed);
    this.tune = tune;
    this.jit = seed === 0 ? 0 : 0.004;
    const c = this.ctx;
    const comp = new DynamicsCompressorNode(c, { threshold: -20, knee: 14, ratio: 3, attack: 0.003, release: 0.14 });
    comp.connect(c.destination);
    this.dry = new GainNode(c);
    this.dry.connect(comp);
    this.roomIn = new GainNode(c);
    const room = reverb(c, 0.5, 0.95);
    const roomOut = new GainNode(c, { gain: 0.5 });
    this.roomIn.connect(room.input); room.output.connect(roomOut).connect(comp);
    this.hallIn = new GainNode(c);
    const hallHp = new BiquadFilterNode(c, { type: 'highpass', frequency: 220 });
    const hall = reverb(c, hallSeconds, 0.7);
    const hallOut = new GainNode(c, { gain: 0.6 });
    this.hallIn.connect(hallHp).connect(hall.input); hall.output.connect(hallOut).connect(comp);
  }

  /** A little random in [-1, 1]. */
  rand(): number { return this.r() * 2 - 1; }

  /** Routes a source node through gain envelope and panner into dry and sends; returns the envelope gain node. */
  private out(src: AudioNode, at: number, o: VoiceOpts, hold = 0): GainNode {
    const c = this.ctx;
    const g = new GainNode(c, { gain: 0 });
    const peak = o.gain ?? 0.3, a = Math.max(0.0015, o.attack ?? 0.002), d = o.decay ?? 0.1;
    g.gain.setValueAtTime(0, Math.max(0, at));
    g.gain.linearRampToValueAtTime(peak, at + a);
    if (hold > 0) g.gain.setValueAtTime(peak, at + a + hold);
    g.gain.setTargetAtTime(0, at + a + hold, d);
    const p = new StereoPannerNode(c, { pan: Math.max(-1, Math.min(1, o.pan ?? 0)) });
    src.connect(g).connect(p);
    p.connect(this.dry);
    if (o.room) p.connect(new GainNode(c, { gain: o.room })).connect(this.roomIn);
    if (o.hall) p.connect(new GainNode(c, { gain: o.hall })).connect(this.hallIn);
    return g;
  }

  private endOf(at: number, o: VoiceOpts, hold = 0): number { return at + (o.attack ?? 0.002) + hold + (o.decay ?? 0.1) * 7 + 0.02; }

  /** A tone: two slightly detuned oscillators (sine or triangle), optional glide. */
  tone(at: number, freq: number, o: VoiceOpts & { type?: OscillatorType; detune?: number; glide?: number; glideTime?: number; hold?: number } = {}): void {
    const c = this.ctx, f = freq * this.tune, dt = o.detune ?? 4;
    const mix = new GainNode(c, { gain: 0.5 });
    const end = this.endOf(at, o, o.hold);
    for (const s of [-1, 1]) {
      const osc = new OscillatorNode(c, { type: o.type ?? 'sine', frequency: f, detune: s * dt });
      if (o.glide) osc.frequency.setTargetAtTime(f * o.glide, at, o.glideTime ?? 0.1);
      osc.connect(mix);
      osc.start(Math.max(0, at)); osc.stop(end);
    }
    this.out(mix, at, o, o.hold);
  }

  /**
   * Glass: an FM pair with an inharmonic ratio (metallic, bell-like) whose brightness falls faster than its level, plus
   * a quiet upper partial at 2.76x, the ratio of a struck glass.
   */
  glass(at: number, freq: number, o: VoiceOpts & { ratio?: number; index?: number; partial?: number } = {}): void {
    const c = this.ctx, f = freq * this.tune * (1 + this.rand() * 0.002);
    const at2 = at + this.rand() * this.jit;
    const d = o.decay ?? 0.08, end = this.endOf(at2, o);
    const car = new OscillatorNode(c, { frequency: f });
    const mod = new OscillatorNode(c, { frequency: f * (o.ratio ?? 3.5) });
    const idx = new GainNode(c, { gain: 0 });
    const I = (o.index ?? 1.6) * f;
    idx.gain.setValueAtTime(I, Math.max(0, at2));
    idx.gain.setTargetAtTime(I * 0.05, at2, d * 0.35);
    mod.connect(idx).connect(car.frequency);
    const p2 = new OscillatorNode(c, { frequency: f * 2.76 });
    const p2g = new GainNode(c, { gain: 0 });
    p2g.gain.setValueAtTime(o.partial ?? 0.35, Math.max(0, at2));
    p2g.gain.setTargetAtTime(0, at2, d * 0.5);
    const sum = new GainNode(c);
    car.connect(sum); p2.connect(p2g).connect(sum);
    for (const n of [car, mod, p2]) { n.start(Math.max(0, at2)); n.stop(end); }
    this.out(sum, at2, o);
  }

  /** Band-passed (or other) noise with a cut-off sweep and a pan sweep: whooshes, air, clicks. */
  noise(at: number, len: number, o: VoiceOpts & { type?: BiquadFilterType; from: number; to?: number; q?: number; panTo?: number; curve?: 'exp' | 'lin' }): void {
    const c = this.ctx;
    const src = new AudioBufferSourceNode(c, { buffer: noiseBuffer(c.sampleRate), loop: true });
    const f = new BiquadFilterNode(c, { type: o.type ?? 'bandpass', frequency: o.from, Q: o.q ?? 0.9 });
    if (o.to != null) {
      f.frequency.setValueAtTime(o.from, Math.max(0, at));
      if (o.curve === 'lin') f.frequency.linearRampToValueAtTime(o.to, at + len);
      else f.frequency.exponentialRampToValueAtTime(o.to, at + len);
    }
    src.connect(f);
    const hold = Math.max(0, len - (o.attack ?? 0.002));
    const g = this.out(f, at, { ...o, decay: o.decay ?? 0.04 }, hold);
    if (o.panTo != null) {
      // re-route through a moving panner instead of the fixed one
      g.disconnect();
      const pan = new StereoPannerNode(c, { pan: o.pan ?? 0 });
      pan.pan.setValueAtTime(o.pan ?? 0, Math.max(0, at));
      pan.pan.linearRampToValueAtTime(Math.max(-1, Math.min(1, o.panTo)), at + len);
      g.connect(pan);
      pan.connect(this.dry);
      if (o.room) pan.connect(new GainNode(c, { gain: o.room })).connect(this.roomIn);
      if (o.hall) pan.connect(new GainNode(c, { gain: o.hall })).connect(this.hallIn);
    }
    src.start(Math.max(0, at), this.r() * 0.9);
    src.stop(this.endOf(at, { ...o, decay: o.decay ?? 0.04 }, hold));
  }

  /**
   * A drone or pad: per side, a pair of detuned oscillators through a resonant low-pass whose cut-off is automated;
   * the two sides drift apart in pitch as `widen` grows (a widening stereo image).
   */
  drone(at: number, len: number, freq: number, o: { gain: number; type?: OscillatorType; cut: [number, number]; q?: number; widen?: [number, number]; attack?: number; release?: number; room?: number; hall?: number; width?: number; glide?: number }): void {
    const c = this.ctx, f = freq * this.tune;
    const w = o.width ?? 0.8;
    for (const side of [-1, 1]) {
      const lp = new BiquadFilterNode(c, { type: 'lowpass', frequency: o.cut[0], Q: o.q ?? 4 });
      lp.frequency.setValueAtTime(o.cut[0], at);
      lp.frequency.exponentialRampToValueAtTime(o.cut[1], at + len);
      const g = new GainNode(c, { gain: 0 });
      const a = o.attack ?? len * 0.3, rel = o.release ?? len * 0.3;
      g.gain.setValueAtTime(0, at);
      g.gain.linearRampToValueAtTime(o.gain, at + a);
      g.gain.setValueAtTime(o.gain, at + len - rel);
      g.gain.linearRampToValueAtTime(0, at + len);
      for (const k of [0, 1]) {
        const osc = new OscillatorNode(c, { type: o.type ?? 'triangle', frequency: f * (k ? 1.5 : 1) });
        const [w0, w1] = o.widen ?? [3, 3];
        osc.detune.setValueAtTime(side * w0, at);
        osc.detune.linearRampToValueAtTime(side * w1, at + len);
        if (o.glide) osc.frequency.exponentialRampToValueAtTime(f * (k ? 1.5 : 1) * o.glide, at + len);
        const kg = new GainNode(c, { gain: k ? 0.35 : 1 });
        osc.connect(kg).connect(lp);
        osc.start(at); osc.stop(at + len + 0.01);
      }
      const p = new StereoPannerNode(c, { pan: side * w });
      lp.connect(g).connect(p);
      p.connect(this.dry);
      if (o.room) p.connect(new GainNode(c, { gain: o.room })).connect(this.roomIn);
      if (o.hall) p.connect(new GainNode(c, { gain: o.hall })).connect(this.hallIn);
    }
  }

  /** An 808: a sine that falls hard onto its note, driven until it growls, so small speakers carry it too. */
  bass(at: number, freq: number, o: VoiceOpts & { drive?: number; cut?: number } = {}): void {
    const c = this.ctx, f = freq * this.tune, d = o.decay ?? 0.25, end = this.endOf(at, o);
    const osc = new OscillatorNode(c, { frequency: f * 3.2 });
    osc.frequency.setValueAtTime(f * 3.2, Math.max(0, at)); osc.frequency.setTargetAtTime(f, at, 0.018);
    const k = o.drive ?? 5, curve = new Float32Array(257);
    for (let i = 0; i < 257; i++) curve[i] = Math.tanh(k * (i / 128 - 1) + 0.25) - Math.tanh(0.25); // a little uneven: even harmonics, warmer
    const fold = new WaveShaperNode(c, { curve, oversample: '2x' });
    const lp = new BiquadFilterNode(c, { type: 'lowpass', frequency: o.cut ?? 1400, Q: 0.6 });
    lp.frequency.setValueAtTime(o.cut ?? 1400, Math.max(0, at)); lp.frequency.setTargetAtTime(f * 4, at + 0.01, d * 0.8);
    const hp = new BiquadFilterNode(c, { type: 'highpass', frequency: 28 }); // the uneven curve leaves a standing offset
    osc.connect(fold).connect(hp).connect(lp); osc.start(Math.max(0, at)); osc.stop(end);
    this.out(lp, at, o);
  }

  /** A pitched-down cowbell: two square waves a rough fifth apart through a narrow band. */
  bell(at: number, freq: number, o: VoiceOpts = {}): void {
    const c = this.ctx, f = freq * this.tune, end = this.endOf(at, o), mix = new GainNode(c, { gain: 0.5 });
    const band = new BiquadFilterNode(c, { type: 'bandpass', frequency: f * 1.9, Q: 1.3 });
    for (const r of [1, 1.481]) { const osc = new OscillatorNode(c, { type: 'square', frequency: f * r }); osc.connect(mix); osc.start(Math.max(0, at)); osc.stop(end); }
    mix.connect(band); this.out(band, at, o);
  }

  /** A soft sub swell or thump (sine with a falling pitch). */
  sub(at: number, freq: number, o: VoiceOpts & { drop?: number; hold?: number } = {}): void {
    const c = this.ctx;
    const osc = new OscillatorNode(c, { frequency: freq });
    if (o.drop) osc.frequency.exponentialRampToValueAtTime(freq * o.drop, at + (o.attack ?? 0.01) + (o.hold ?? 0) + (o.decay ?? 0.2) * 2);
    osc.start(Math.max(0, at)); osc.stop(this.endOf(at, o, o.hold));
    this.out(osc, at, o, o.hold);
  }

  /**
   * Renders, then scales so the loudest sample sits at `peak` (never above the -6 dBFS ceiling). The sample loops run
   * in slices with a yield between them, so no single task holds the main thread long enough to cost a frame.
   */
  async render(peak: number): Promise<AudioBuffer> {
    const b = await this.ctx.startRendering();
    const SLICE = 32768, yieldNow = () => new Promise<void>((r) => setTimeout(r, 0));
    const ch = [b.getChannelData(0), b.getChannelData(1)];
    let m = 0;
    for (let o = 0; o < b.length; o += SLICE) {
      const e = Math.min(b.length, o + SLICE);
      for (const d of ch) for (let i = o; i < e; i++) { const v = d[i] < 0 ? -d[i] : d[i]; if (v > m) m = v; }
      await yieldNow();
    }
    const k = m > 0 ? Math.min(0.5, peak) / m : 1;
    const fade = Math.min(b.length, Math.floor(b.sampleRate * 0.004)), fadeAt = b.length - fade;
    for (let o = 0; o < b.length; o += SLICE) {
      const e = Math.min(b.length, o + SLICE);
      for (const d of ch) for (let i = o; i < e; i++) d[i] *= i >= fadeAt ? (k * (b.length - 1 - i)) / fade : k; // 4 ms fade-out: no click at the end
      await yieldNow();
    }
    return b;
  }
}
