// The frame-time meter: a hidden overlay (Ctrl+Alt+F, or ?fps in the address) and the numbers the benchmark reads.
// Recording costs two clock reads a frame and writes into fixed rings, so it can stay on all the time; the overlay itself is a
// small DOM block refreshed twice a second, never drawn into the cockpit's own picture.
import { S } from '../strings';

const N = 1024;

export interface PerfStats {
  frames: number; fps: number; p50: number; p95: number; p99: number; max: number; long: number;
  work50: number; work95: number; work99: number; gpu50: number; gpu95: number; scene50: number; post50: number; draws: number; heapMB: number; scale: number; changes: number; mode: string;
}

export class PerfMeter {
  /** Frame-to-frame time, ms, of frames drawn back to back (a frame after a sleep is not counted as a gap). */
  private gap = new Float32Array(N);
  /** JavaScript time spent producing each frame, ms. */
  private work = new Float32Array(N); private planned = new Uint8Array(N);
  /** GPU time of the scene and of the lens, ms, while the engine is timing (0 when the computer can't say). */
  private gs = new Float32Array(N); private gp = new Float32Array(N); private gn = 0; private gi = 0;
  /** Asks the engine for GPU times; set by whoever wants them (the overlay, the benchmark). */
  onTiming: ((on: boolean) => void) | null = null; private timingFor = 0;
  private n = 0; private i = 0; private t0 = 0; private lastEnd = 0; private since = 0; private count = 0;
  private sorted = new Float32Array(N);
  /** Draw calls of the last frame. */
  draws = 0;
  /** What the loop is doing: full, half (only slow living motion), asleep, hidden. */
  mode = 'full';
  /** The render scale the quality steps chose (1 = full). */
  scale = 1;
  /** How many times the quality steps changed the scale since the last reset. */
  changes = 0;
  /** performance.now() when the first frame was drawn (startup measurements). */
  firstAt = 0;
  private el: HTMLDivElement | null = null; private timer = 0;

  begin() { this.t0 = performance.now(); }
  /** `joined` is false for the first frame after a sleep, whose gap is the sleep, not a frame. */
  /** `planned` marks a frame that came after a display frame let go on purpose (half rate), so its long gap is not a long frame. */
  end(gapMs: number, joined: boolean, draws: number, planned = false) {
    const now = performance.now(); this.draws = draws; this.lastEnd = now; this.count++; if (!this.firstAt) this.firstAt = now;
    this.work[this.i] = now - this.t0; this.gap[this.i] = joined ? gapMs : -1; this.planned[this.i] = planned ? 1 : 0; this.i = (this.i + 1) % N; if (this.n < N) this.n++;
  }

  gpu(scene: number, post: number) { if (scene <= 0 && post <= 0) return; this.gs[this.gi] = scene; this.gp[this.gi] = post; this.gi = (this.gi + 1) % N; if (this.gn < N) this.gn++; }
  /** GPU timing on or off; the overlay and the benchmark each hold it on. */
  timing(on: boolean) { this.timingFor = Math.max(0, this.timingFor + (on ? 1 : -1)); this.onTiming?.(this.timingFor > 0); }

  reset() { this.changes = 0; this.n = 0; this.i = 0; this.count = 0; this.gn = 0; this.gi = 0; this.since = performance.now(); }

  private pick(src: Float32Array, skipNeg: boolean): number {
    let m = 0; for (let k = 0; k < this.n; k++) { const v = src[k]; if (!skipNeg || v >= 0) this.sorted[m++] = v; }
    const s = this.sorted.subarray(0, m); s.sort(); return m;
  }
  private at(m: number, q: number) { return m === 0 ? 0 : this.sorted[Math.min(m - 1, Math.floor(m * q))]; }

  stats(): PerfStats {
    const m = this.pick(this.gap, true);
    const p50 = this.at(m, .5), p95 = this.at(m, .95), p99 = this.at(m, .99), max = m ? this.sorted[m - 1] : 0;
    // A long frame missed at least one refresh: half again as long as the usual frame.
    let long = 0; { const usual = this.at(m, .1); for (let k = 0; k < this.n; k++) { const v = this.gap[k]; if (v >= 0 && !this.planned[k] && v > usual * 1.5 + .5) long++; } }
    let sum = 0; for (let k = 0; k < m; k++) sum += this.sorted[k];
    const fps = m ? 1000 / (sum / m) : 0;
    const w = this.pick(this.work, false);
    let g = 0; const tot = new Float32Array(this.gn); for (let k = 0; k < this.gn; k++) tot[k] = this.gs[k] + this.gp[k]; tot.sort();
    const gq = (q: number) => this.gn ? tot[Math.min(this.gn - 1, Math.floor(this.gn * q))] : 0;
    const med = (a: Float32Array) => { const c = a.slice(0, this.gn).sort(); return this.gn ? c[this.gn >> 1] : 0; }; g = gq(.5);
    const mem = (performance as any).memory; const heapMB = mem ? mem.usedJSHeapSize / 1048576 : 0;
    return { frames: m, fps, p50, p95, p99, max, long, work50: this.at(w, .5), work95: this.at(w, .95), work99: this.at(w, .99), gpu50: g, gpu95: gq(.95), scene50: med(this.gs), post50: med(this.gp), draws: this.draws, heapMB, scale: this.scale, changes: this.changes, mode: this.mode };
  }

  get shown() { return this.el !== null; }
  toggle(on = !this.shown) {
    if (on === this.shown) return;
    if (!on) { this.el?.remove(); this.el = null; clearInterval(this.timer); this.timing(false); return; }
    this.timing(true);
    const el = document.createElement('div'); el.className = 'perf-meter';
    el.style.cssText = 'position:fixed;left:8px;top:8px;z-index:20;pointer-events:none;font:11px/1.35 ui-monospace,Consolas,monospace;color:#cfe6ff;background:rgba(2,6,16,.78);border:1px solid rgba(70,150,255,.35);padding:6px 8px;white-space:pre;border-radius:3px';
    document.body.appendChild(el); this.el = el; this.paint(); this.timer = window.setInterval(() => this.paint(), 500);
  }
  private paint() {
    if (!this.el) return; const s = this.stats(); const L = S.perf; const f = (v: number) => v.toFixed(1).padStart(5);
    const idle = performance.now() - this.lastEnd > 600;
    this.el.textContent =
      `${L.fps}  ${idle ? '   --' : f(s.fps)}   ${idle ? L.mode[this.mode === 'hidden' ? 'hidden' : 'asleep'] : L.mode[this.mode as keyof typeof L.mode] ?? this.mode}\n` +
      `${L.frame}  p50 ${f(s.p50)}  p95 ${f(s.p95)}  p99 ${f(s.p99)}\n` +
      `${L.work}  p50 ${f(s.work50)}  p95 ${f(s.work95)}  p99 ${f(s.work99)}\n` +
      `${L.gpu}  p50 ${s.gpu50 ? f(s.gpu50) : '   --'}  p95 ${s.gpu95 ? f(s.gpu95) : '   --'}  ${L.lens} ${s.post50 ? s.post50.toFixed(1) : '--'}\n` +
      `${L.long} ${String(s.long).padStart(4)}   ${L.draws} ${String(s.draws).padStart(4)}   ${L.scale} ${s.scale.toFixed(2)}\n` +
      `${L.heap} ${s.heapMB ? s.heapMB.toFixed(1) + ' MB' : '--'}   ${L.frames} ${s.frames}`;
  }
}
