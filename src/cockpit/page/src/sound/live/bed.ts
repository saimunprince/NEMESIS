/**
 * The living sound bed: one small graph of native Web Audio nodes, so every sample is made on the audio thread. The main
 * thread only moves a handful of AudioParams with setTargetAtTime (see ./index.ts), never more than about twenty times
 * a second.
 *
 * All on D and its fifth, as the Jarvis set (src/sound/jarvis), so the bed never clashes with an event sound. To keep the audio
 * thread light, several partials share one oscillator: a custom wave on D1 (36.7 Hz) whose harmonics are the notes
 * (2 = D2, 3 = A2, 4 = D3, 6 = A3, 8 = D4, 12 = A4, 16 = D5), and every pitch and filter moves per 128-sample block.
 * - hum: D2 + A2, left and right a few cents apart (the "width");
 * - density: D3 + A3, brought in by the system load;
 * - air: looped stereo noise through a band-pass, the part you feel more than hear;
 * - shimmer: D4, A4, D5 spread across the field, pulsed by a slow LFO (thinking/working);
 * - drone (built only while in deep focus): two detuned sawtooths on D2 through a resonant low-pass that sweeps slowly.
 * hum + density + air go through one low-pass ("brightness"); everything meets in level -> out -> the shared output.
 */

const D1 = 36.708, D2 = 73.416;

const WAVES = {
  hum: { 2: 0.5, 3: 0.2 },
  density: { 4: 0.6, 6: 0.3 },
  shimL: { 8: 0.05, 12: 0.024, 16: 0.005 },
  shimR: { 8: 0.03, 12: 0.034, 16: 0.012 },
} as const;
const made = new WeakMap<BaseAudioContext, Map<string, PeriodicWave>>();

/** A wave on D1 with these harmonics (number -> amplitude), made once per audio context (its tables cost a little). */
function wave(c: BaseAudioContext, name: keyof typeof WAVES): PeriodicWave {
  let m = made.get(c); if (!m) made.set(c, (m = new Map()));
  let w = m.get(name);
  if (!w) {
    const h: Record<number, number> = WAVES[name], n = Math.max(...Object.keys(h).map(Number)) + 1, re = new Float32Array(n), im = new Float32Array(n);
    for (const [k, v] of Object.entries(h)) im[Number(k)] = v;
    m.set(name, (w = c.createPeriodicWave(re, im, { disableNormalization: true })));
  }
  return w;
}

/** Makes the waves ahead of time (call in idle time), so building the bed later is quick. */
export function warm(c: BaseAudioContext): void { for (const k of Object.keys(WAVES) as (keyof typeof WAVES)[]) wave(c, k); }

export class Bed {
  readonly out: GainNode;
  readonly level: GainNode;
  readonly tone: BiquadFilterNode;
  readonly air: GainNode;
  readonly density: GainNode;
  readonly shimAmp: GainNode;
  readonly shimDepth: GainNode;
  readonly shimLfo: OscillatorNode;
  /** Detune of everything on the left, the right and the middle (pitch -/+ half the width). */
  readonly left: AudioParam[] = [];
  readonly right: AudioParam[] = [];
  readonly middle: AudioParam[] = [];
  drone: Drone | null = null;
  private sources: AudioScheduledSourceNode[] = [];
  private nodes: AudioNode[] = [];

  constructor(private c: BaseAudioContext, dest: AudioNode, noise: AudioBuffer) {
    const g = (v: number) => { const n = c.createGain(); n.gain.value = v; this.nodes.push(n); return n; };
    const merger = () => { const m = c.createChannelMerger(2); this.nodes.push(m); return m; };
    const osc = (w: PeriodicWave, to: AudioNode, input: number, side: AudioParam[]) => {
      const o = c.createOscillator(); o.setPeriodicWave(w); o.frequency.value = D1;
      o.frequency.automationRate = 'k-rate'; o.detune.automationRate = 'k-rate';
      o.connect(to, 0, input); side.push(o.detune); this.sources.push(o); return o;
    };

    this.out = g(0); this.out.connect(dest);
    this.level = g(0); this.level.connect(this.out);
    this.tone = c.createBiquadFilter(); this.tone.type = 'lowpass'; this.tone.frequency.value = 520; this.tone.Q.value = 0.5; this.nodes.push(this.tone);
    this.tone.frequency.automationRate = 'k-rate'; // filter coefficients per block, not per sample
    this.tone.connect(this.level);

    // hum: D2 + A2, left and right a little apart
    const hum = merger(); hum.connect(this.tone);
    const humWave = wave(c, 'hum');
    osc(humWave, hum, 0, this.left); osc(humWave, hum, 1, this.right);
    // density: D3 + A3 in the middle
    this.density = g(0.06); this.density.connect(this.tone);
    osc(wave(c, 'density'), this.density, 0, this.middle);

    // air: stereo noise, band-passed
    const n = c.createBufferSource(); n.buffer = noise; n.loop = true; this.sources.push(n);
    const band = c.createBiquadFilter(); band.type = 'bandpass'; band.frequency.value = 1400; band.Q.value = 0.7; this.nodes.push(band);
    this.air = g(0.08); n.connect(band).connect(this.air).connect(this.tone);

    // shimmer: A5 on the left, F#6 on the right, D6 in both; pulsed by an LFO (base + depth * sine)
    this.shimAmp = g(0); this.shimAmp.connect(this.level);
    const shim = merger(); shim.connect(this.shimAmp);
    osc(wave(c, 'shimL'), shim, 0, this.left);
    osc(wave(c, 'shimR'), shim, 1, this.right);
    this.shimDepth = g(0); this.shimDepth.connect(this.shimAmp.gain);
    this.shimLfo = c.createOscillator(); this.shimLfo.frequency.value = 1.2; this.shimLfo.frequency.automationRate = 'k-rate';
    this.shimLfo.connect(this.shimDepth); this.sources.push(this.shimLfo);

    const t = c.currentTime + 0.01;
    for (const s of this.sources) s.start(t);
  }

  /** The deep-focus drone, built when first needed. */
  deep(): Drone { return (this.drone ??= new Drone(this.c, this.level)); }
  dropDeep(): void { this.drone?.dispose(); this.drone = null; }

  /** Stops every source and lets the graph go. */
  dispose(): void {
    this.dropDeep();
    for (const s of this.sources) { try { s.stop(); } catch { /* not started */ } s.disconnect(); }
    for (const n of this.nodes) n.disconnect();
    this.sources = []; this.nodes = [];
  }
}

/** Two detuned sawtooths on D2 through a resonant low-pass whose cut-off an LFO moves slowly. */
export class Drone {
  readonly amp: GainNode;
  readonly tone: BiquadFilterNode;
  readonly lfoDepth: GainNode;
  readonly left: AudioParam;
  readonly right: AudioParam;
  private sources: AudioScheduledSourceNode[] = [];
  private nodes: AudioNode[] = [];

  constructor(c: BaseAudioContext, dest: AudioNode) {
    this.amp = c.createGain(); this.amp.gain.value = 0; this.amp.connect(dest);
    this.tone = c.createBiquadFilter(); this.tone.type = 'lowpass'; this.tone.frequency.value = 240; this.tone.Q.value = 6;
    this.tone.frequency.automationRate = 'k-rate'; this.tone.connect(this.amp);
    const m = c.createChannelMerger(2); m.connect(this.tone);
    const saw = (input: number) => {
      const o = c.createOscillator(); o.type = 'sawtooth'; o.frequency.value = D2; o.frequency.automationRate = 'k-rate'; o.detune.automationRate = 'k-rate';
      const a = c.createGain(); a.gain.value = 0.09; o.connect(a).connect(m, 0, input); this.sources.push(o); this.nodes.push(a); return o.detune;
    };
    this.left = saw(0); this.right = saw(1);
    const lfo = c.createOscillator(); lfo.frequency.value = 0.07; lfo.frequency.automationRate = 'k-rate'; this.sources.push(lfo);
    this.lfoDepth = c.createGain(); this.lfoDepth.gain.value = 0; lfo.connect(this.lfoDepth).connect(this.tone.frequency);
    this.nodes.push(this.amp, this.tone, m, this.lfoDepth);
    const t = c.currentTime + 0.01;
    for (const s of this.sources) s.start(t);
  }

  dispose(): void {
    for (const s of this.sources) { try { s.stop(); } catch { /* not started */ } s.disconnect(); }
    for (const n of this.nodes) n.disconnect();
    this.sources = []; this.nodes = [];
  }
}

/** Two seconds of soft stereo noise (pinkish: a one-pole low-pass over white), made once. */
export function makeNoise(c: BaseAudioContext): AudioBuffer {
  const len = Math.floor(c.sampleRate * 2), b = c.createBuffer(2, len, c.sampleRate);
  const f = Math.floor(c.sampleRate * 0.05), gen = new Float32Array(len + f);
  for (let ch = 0; ch < 2; ch++) {
    let y = 0, seed = (0x9e3779b9 ^ (ch * 0x85ebca6b)) | 0;
    for (let i = 0; i < len + f; i++) {
      seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
      y += 0.18 * (((seed >>> 0) / 4294967296) * 2 - 1 - y);
      gen[i] = y * 2.2;
    }
    // the first 50 ms fade in from what would follow the last sample, so the loop point never clicks
    const d = b.getChannelData(ch);
    for (let i = 0; i < len; i++) d[i] = i < f ? gen[i] * (i / f) + gen[len + i] * (1 - i / f) : gen[i];
  }
  return b;
}
