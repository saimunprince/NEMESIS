// Ported from Engine.cs: one transparent full-screen surface holding real 3D geometry; whatever isn't drawn is
// simply the desktop. WebGL2 stands in for Direct3D 11: 2x MSAA half-float target, depth, five bloom mips and a final write.
import { type Mat4, type V4, type V2, IDENTITY, mulInto, framePool, seenAt } from './math';
import { Mo } from './motion';
import { BATCH, VS, VS_POINTS, FX_SOURCES, fragment, VS_FULL, PS_BRIGHT, PS_DOWN, PS_UP, PS_FINAL } from './shaders';
import { unitQuad, type Verts } from './forge';
import { Theme } from '../theme/theme';

export enum Fx { Metal, Glass, Text, Image, Line, Arc, Glow, Disc, Iris, Flare, Voice, Shade, Meter, Holo, Visor, Solid, Points, Orb, Flow, Earth }
const FX_NAMES = ['Metal', 'Glass', 'Text', 'Image', 'Line', 'Arc', 'Glow', 'Disc', 'Iris', 'Flare', 'Voice', 'Shade', 'Meter', 'Holo', 'Visor', 'Solid', 'Points', 'Orb', 'Flow', 'Earth'];

export interface Mesh { vao: WebGLVertexArrayObject; buf: WebGLBuffer; count: number }
interface Prog { p: WebGLProgram; u: Record<string, WebGLUniformLocation | null>; frame: number }
interface Target { fb: WebGLFramebuffer; tex: WebGLTexture; w: number; h: number }

const Z4: V4 = [0, 0, 0, 0];
const EYE = 1900;

export class Engine {
  readonly gl: WebGL2RenderingContext;
  /** The stage, in design pixels. Everything the cockpit places is in these units. */
  W = 1920; H = 1080;
  /** The drawing buffer, in device pixels. */
  /** A finished picture with its own glow (Jarvis's orb), kept out of the bloom: texture, middle, half side, fade. Set while drawing. */
  readonly Glowing: { tex: WebGLTexture | null; at: V4 } = { tex: null, at: [0, 0, 0, 0] };
  private pw = 1; private ph = 1;
  /** Device pixels in one design pixel. */
  get Px() { return this.pw / this.W; }
  /** the cockpit's own eye, in gold, in place of deep focus in red. */
  Original = false;
  /** Draw calls since Begin, for the frame-time meter. */
  Draws = 0;
  /** Where the pointer is, in stage pixels: in the look of 2077 it carries a light over the glass. */
  readonly Hand = { x: 0, y: 0, k: 0 };
  Time = 0; Crimson = 0; Sweep = 9; Bloom = .85; readonly Levels = new Float32Array(96); /** What the next Fx.Flow draws: 48 values coming in, then 48 going out, oldest first, 0..1. */ readonly Flow = new Float32Array(96); World: Mat4 = IDENTITY; Alpha = 1;
  private progs: Prog[] = []; private bright!: Prog; private down!: Prog; private up!: Prog; private final!: Prog;
  private msFb!: WebGLFramebuffer; private msColor!: WebGLRenderbuffer; private msDepth!: WebGLRenderbuffer; private hdr!: Target; private mips: Target[] = [];
  private quad!: Mesh; private meshes = new Map<string, Mesh>(); private last = -1; private stamp = 0; private vp = new Float32Array(16);
  /** Pieces waiting to go out in one call: colour, a, b, c, then the world matrix, each (uP in the shaders). Only pieces that follow
   *  each other with the same effect, shape and texture wait together, so what lies on top of what never changes. */
  private P = new Float32Array(32 * BATCH); private held = 0; private mesh!: Mesh; private qm = new Float32Array(16);
  /** What is bound now, so a draw that changes nothing sends nothing (undefined: unknown, after the lens or a texture upload). */
  private vao: WebGLVertexArrayObject | null | undefined; private tex0: WebGLTexture | null | undefined;
  private mipStep: Float32Array[] = []; private static readonly UP: V4 = [.62, 0, 0, 0]; private bloomA: V4 = [0, 0, 0, 0];
  private half: boolean; private float: boolean; private samples: number; private emptyVao: WebGLVertexArrayObject;
  private aniso: EXT_texture_filter_anisotropic | null;
  /** GPU time of the scene and of the lens (bloom and final write), ms, measured only while `Timing` is on (the meter is open). */
  Timing = false; GpuScene = 0; GpuPost = 0;
  private timer: any = null; private queries: { q: WebGLQuery; post: boolean }[] = []; private spare: WebGLQuery[] = []; private open_: WebGLQuery | null = null;

  constructor(readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: false, powerPreference: 'high-performance' });
    if (!gl) throw new Error('This computer cannot start WebGL2, which the cockpit needs to draw.');
    this.gl = gl;
    this.float = !!gl.getExtension('EXT_color_buffer_float');
    this.half = this.float || !!gl.getExtension('EXT_color_buffer_half_float');
    gl.getExtension('OES_texture_float_linear');
    this.aniso = gl.getExtension('EXT_texture_filter_anisotropic');
    // Two samples: the pieces smooth their own edges, only solid shapes need these, and four cost 50 MB more at 1080p for no visible gain.
    this.samples = Math.min(2, gl.getParameter(gl.MAX_SAMPLES) as number);
    for (let i = 0; i < FX_NAMES.length; i++) this.progs.push(this.program(i === Fx.Points ? VS_POINTS : VS, fragment(FX_SOURCES[FX_NAMES[i]]), FX_NAMES[i]));
    this.bright = this.program(VS_FULL, PS_BRIGHT, 'bright'); this.down = this.program(VS_FULL, PS_DOWN, 'down'); this.up = this.program(VS_FULL, PS_UP, 'up'); this.final = this.program(VS_FULL, PS_FINAL, 'final');
    this.quad = this.upload(unitQuad());
    this.emptyVao = gl.createVertexArray()!;
    this.timer = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  }

  // ---- GPU timing (EXT_disjoint_timer_query_webgl2), off unless asked for ----
  private tick(post: boolean | null) {
    const gl = this.gl, X = this.timer; if (!X) return;
    if (this.open_) { gl.endQuery(X.TIME_ELAPSED_EXT); this.open_ = null; }
    if (post === null || !this.Timing || this.queries.length > 16) return;
    const q = this.spare.pop() ?? gl.createQuery()!; gl.beginQuery(X.TIME_ELAPSED_EXT, q); this.open_ = q; this.queries.push({ q, post });
  }
  private harvest() {
    const gl = this.gl, X = this.timer; if (!X || this.queries.length === 0) return;
    const lost = gl.getParameter(X.GPU_DISJOINT_EXT);
    while (this.queries.length > 0) {
      const h = this.queries[0]; if (h.q === this.open_ || !gl.getQueryParameter(h.q, gl.QUERY_RESULT_AVAILABLE)) break;
      const ns = gl.getQueryParameter(h.q, gl.QUERY_RESULT) as number; this.queries.shift(); this.spare.push(h.q);
      if (!lost) { if (h.post) this.GpuPost = ns / 1e6; else this.GpuScene = ns / 1e6; }
    }
  }

  // Shaders are compiled and linked without asking how it went, so the driver can do it off the main thread
  // (KHR_parallel_shader_compile); ready() waits for them without blocking and only then reads results and uniforms.
  // Asking straight away, as before, held the page for about 3 s on a first run (no shader cache yet).
  private pending: { prog: Prog; name: string; vs: WebGLShader; fs: WebGLShader }[] = [];
  private program(vs: string, fs: string, name: string): Prog {
    const gl = this.gl;
    const sh = (type: number, src: string) => { const s = gl.createShader(type)!; gl.shaderSource(s, src); gl.compileShader(s); return s; };
    const p = gl.createProgram()!; const v = sh(gl.VERTEX_SHADER, vs), f = sh(gl.FRAGMENT_SHADER, fs); gl.attachShader(p, v); gl.attachShader(p, f); gl.linkProgram(p);
    const prog: Prog = { p, u: {}, frame: -1 }; this.pending.push({ prog, name, vs: v, fs: f }); return prog;
  }
  private finish(x: { prog: Prog; name: string; vs: WebGLShader; fs: WebGLShader }) {
    const gl = this.gl, p = x.prog.p;
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      for (const s of [x.vs, x.fs]) if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(`shader ${x.name}: ${gl.getShaderInfoLog(s)}`);
      throw new Error(`program ${x.name}: ${gl.getProgramInfoLog(p)}`);
    }
    const u = x.prog.u;
    for (const n of ['uVp', 'uP', 'uScr', 'uMood', 'uA', 'uB', 'uHist', 'uTex', 'uTex2', 'uTh', 'uThI', 'uThX']) u[n] = gl.getUniformLocation(p, n);
    gl.useProgram(p); if (u.uTex) gl.uniform1i(u.uTex, 0); if (u.uTex2) gl.uniform1i(u.uTex2, 1);
    gl.detachShader(p, x.vs); gl.detachShader(p, x.fs); gl.deleteShader(x.vs); gl.deleteShader(x.fs);
  }
  /** Resolves once every program has linked; call before the first frame. */
  async ready() {
    const gl = this.gl, ext = gl.getExtension('KHR_parallel_shader_compile');
    if (ext) while (!this.pending.every(x => gl.getProgramParameter(x.prog.p, ext.COMPLETION_STATUS_KHR))) await new Promise(r => setTimeout(r, 10));
    for (const x of this.pending) this.finish(x); this.pending = []; gl.useProgram(null);
  }

  upload(v: Verts): Mesh {
    this.Send(); const gl = this.gl; const vao = gl.createVertexArray()!; const buf = gl.createBuffer()!;
    gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(v), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 32, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 32, 12);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 32, 24);
    gl.bindVertexArray(null); this.vao = undefined;
    return { vao, buf, count: v.length / 8 };
  }
  Shape(key: string, make: () => Verts): Mesh { let m = this.meshes.get(key); if (!m) { m = this.upload(make()); this.meshes.set(key, m); } return m; }

  /** The part of the stage that has a drawing buffer, device pixels: x, y, w, h. All of it, unless only the small orb is there. */
  private cut: V4 = [0, 0, 1, 1];
  /** Sizes the stage (design pixels) and the drawing buffer (device pixels; `cut`: only this part of it). */
  resize(stageW: number, stageH: number, fullW: number, fullH: number, cut: V4 = [0, 0, fullW, fullH]) {
    this.W = stageW; this.H = stageH; const was = this.cut, [, , pixelW, pixelH] = cut; this.cut = cut; this.pw = fullW; this.ph = fullH;
    if (pixelW === was[2] && pixelH === was[3] && this.hdr) return;
    this.canvas.width = pixelW; this.canvas.height = pixelH;
    const gl = this.gl; const fmt = this.half ? gl.RGBA16F : gl.RGBA8, light = this.float ? gl.R11F_G11F_B10F : fmt;   // the glow has no alpha
    if (this.msFb) { gl.deleteFramebuffer(this.msFb); gl.deleteRenderbuffer(this.msColor); gl.deleteRenderbuffer(this.msDepth); gl.deleteFramebuffer(this.hdr.fb); gl.deleteTexture(this.hdr.tex); for (const m of this.mips) { gl.deleteFramebuffer(m.fb); gl.deleteTexture(m.tex); } }
    this.msFb = gl.createFramebuffer()!; gl.bindFramebuffer(gl.FRAMEBUFFER, this.msFb);
    this.msColor = gl.createRenderbuffer()!; gl.bindRenderbuffer(gl.RENDERBUFFER, this.msColor); gl.renderbufferStorageMultisample(gl.RENDERBUFFER, this.samples, fmt, pixelW, pixelH); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, this.msColor);
    this.msDepth = gl.createRenderbuffer()!; gl.bindRenderbuffer(gl.RENDERBUFFER, this.msDepth); gl.renderbufferStorageMultisample(gl.RENDERBUFFER, this.samples, gl.DEPTH_COMPONENT32F, pixelW, pixelH); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, this.msDepth);
    this.hdr = this.target(pixelW, pixelH, fmt);
    this.mips = []; for (let i = 1; i <= 5; i++) this.mips.push(this.target(Math.max(1, pixelW >> i), Math.max(1, pixelH >> i), light));
    this.mipStep = this.mips.map(m => new Float32Array([1 / m.w, 1 / m.h, 0, 0]));
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }
  private target(w: number, h: number, fmt: number): Target {
    const gl = this.gl; const tex = gl.createTexture()!; gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, fmt, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fb = gl.createFramebuffer()!; gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    return { fb, tex, w, h };
  }

  /** Where a point in space lands on the screen. */
  Project(x: number, y: number, z: number): V2 { const k = EYE / (EYE + z); return { x: this.W * .5 + (x - this.W * .5) * k, y: this.H * .5 + (y - this.H * .5) * k }; }

  /** Which point of a sheet drawn with `m` is seen at (x, y). */
  Seen(m: ArrayLike<number>, x: number, y: number): V2 { return seenAt(m, x, y, this.W * .5, this.H * .5, EYE); }

  Begin() {
    const gl = this.gl; const cx = this.W * .5, cy = this.H * .5, z0 = 1300, sc = 6.2e-4;
    // Pixels at z = 0 map to themselves; w grows with depth, which is all perspective is.
    const vp = this.vp; vp.fill(0); vp[0] = 1 / cx; vp[5] = -1 / cy; vp[10] = sc; vp[11] = 1 / EYE; vp[12] = -1; vp[13] = 1; vp[14] = sc * z0; vp[15] = 1;
    framePool(true); this.vao = this.tex0 = undefined;
    this.stamp++; this.Draws = 0; this.Glowing.tex = null; if (this.Timing || this.queries.length) { this.harvest(); this.tick(false); }
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.msFb); const [x, y, , h] = this.cut; gl.viewport(-x, y + h - this.ph, this.pw, this.ph);
    gl.disable(gl.CULL_FACE); gl.disable(gl.SCISSOR_TEST);
    gl.clearColor(0, 0, 0, 0); gl.clearDepth(1); gl.depthMask(true); this.layer = 0; gl.depthRange(1 - 1 / Engine.Layers, 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.enable(gl.BLEND);
    this.last = -1; this.World = IDENTITY; this.Alpha = 1;
  }
  /** Each object gets its own slice of the depth range, nearer than the one before. Clearing the whole depth buffer for every object
   *  gave the same picture but took about a fifth of the graphics card's time for a frame. */
  private layer = 0; private static readonly Layers = 64;
  /** Starts a new object in front of what has been drawn so far. */
  Layer() {
    this.Send(); const gl = this.gl, n = Engine.Layers;
    if (++this.layer >= n) { this.layer = 0; gl.depthMask(true); gl.clear(gl.DEPTH_BUFFER_BIT); if (this.last >= 0) gl.depthMask(this.last === Fx.Metal || this.last === Fx.Solid); }
    gl.depthRange(1 - (this.layer + 1) / n, 1 - this.layer / n);
  }

  private Send() {
    const n = this.held; if (n === 0) return; this.held = 0; const gl = this.gl;
    gl.uniform4fv(this.progs[this.last].u.uP, this.P, 0, n * 32); gl.drawArraysInstanced(gl.TRIANGLES, 0, this.mesh.count, n); this.Draws++;
  }
  Put(fx: Fx, m: Mesh, local: Mat4, col: V4, a: V4 = Z4, b: V4 = Z4, c: V4 = Z4, tex: WebGLTexture | null = null) {
    let w = col[3] * this.Alpha; if (w <= .002) return;
    let y = col[1]; if (this.Original && fx !== Fx.Iris && col[0] > col[2]) y += (Math.max(col[1], col[0] * .64) - col[1]) * Mo.Sat(this.Crimson);
    const gl = this.gl; const p = this.progs[fx];
    // The globe's own vertex shader knows one piece only, and each flow brings its own curve.
    if (this.held > 0 && (fx !== this.last || m !== this.mesh || (tex && tex !== this.tex0) || this.held === BATCH || fx === Fx.Points || fx === Fx.Flow)) this.Send();
    if (fx !== this.last) {
      gl.useProgram(p.p);
      if (fx === Fx.Glow || fx === Fx.Flare || fx === Fx.Points || fx === Fx.Orb) gl.blendFuncSeparate(gl.ONE, gl.ONE, gl.ONE, gl.ONE); else gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(fx === Fx.Metal || fx === Fx.Solid); this.last = fx;
    }
    if (p.frame !== this.stamp) {
      p.frame = this.stamp; gl.uniformMatrix4fv(p.u.uVp, false, this.vp); gl.uniform4f(p.u.uScr, this.W, this.H, this.Time, 1); gl.uniform4f(p.u.uMood, this.Crimson, this.Sweep, this.Original ? 1 : 0, EYE);
      if (p.u.uHist) gl.uniform1fv(p.u.uHist, this.Levels);
      gl.uniformMatrix3fv(p.u.uTh, false, Theme.gl); if (p.u.uThI) gl.uniformMatrix3fv(p.u.uThI, false, Theme.glInv); if (p.u.uThX) gl.uniform4f(p.u.uThX, Theme.contrast, Theme.next > .5 ? .6 + .4 * this.Hand.k : 0, this.Hand.x, this.Hand.y);
    }
    if (fx === Fx.Flow && p.u.uHist) gl.uniform1fv(p.u.uHist, this.Flow);
    const P = this.P, o = this.held++ * 32; this.mesh = m;
    P[o] = col[0]; P[o + 1] = y; P[o + 2] = col[2]; P[o + 3] = w;
    P[o + 4] = a[0]; P[o + 5] = a[1]; P[o + 6] = a[2]; P[o + 7] = a[3]; P[o + 8] = b[0]; P[o + 9] = b[1]; P[o + 10] = b[2]; P[o + 11] = b[3]; P[o + 12] = c[0]; P[o + 13] = c[1]; P[o + 14] = c[2]; P[o + 15] = c[3];
    if (this.World === IDENTITY) P.set(local, o + 16); else mulInto(P, o + 16, local, this.World);
    if (tex && tex !== this.tex0) { if (this.tex0 === undefined) gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex); this.tex0 = tex; }
    if (m.vao !== this.vao) { gl.bindVertexArray(m.vao); this.vao = m.vao; }
  }
  Quad(fx: Fx, x: number, y: number, w: number, h: number, col: V4, a: V4 = Z4, b: V4 = Z4, c: V4 = Z4, tex: WebGLTexture | null = null, z = 0) {
    // scale(w, h, 1) * translation(x, y, z), written in place
    const q = this.qm; q.fill(0); q[0] = w; q[5] = h; q[10] = 1; q[12] = x; q[13] = y; q[14] = z; q[15] = 1;
    this.Put(fx, this.quad, q, col, a, b, c, tex);
  }

  private pass(p: Prog, to: Target | null, from: WebGLTexture, a: ArrayLike<number>, b: ArrayLike<number>, add: boolean) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, to ? to.fb : null); gl.viewport(0, 0, to ? to.w : this.cut[2], to ? to.h : this.cut[3]);
    if (add) { gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); } else gl.disable(gl.BLEND);
    gl.useProgram(p.p); gl.uniform4fv(p.u.uA, a as Float32List); gl.uniform4fv(p.u.uB, b as Float32List); if (p.u.uScr) gl.uniform4f(p.u.uScr, this.W, this.H, this.Time, 1);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, from); gl.drawArrays(gl.TRIANGLES, 0, 3); this.Draws++;
  }

  End() {
    this.Send(); const gl = this.gl; framePool(false); gl.bindVertexArray(this.emptyVao); gl.disable(gl.DEPTH_TEST); gl.depthMask(false);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.msFb); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.hdr.fb);
    gl.blitFramebuffer(0, 0, this.hdr.w, this.hdr.h, 0, 0, this.hdr.w, this.hdr.h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    if (this.open_) this.tick(true);
    const m = this.mips, st = this.mipStep;
    if (this.Bloom > 0) {
      const o = this.Glowing; if (o.tex) { gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, o.tex); }
      this.pass(this.bright, m[0], this.hdr.tex, o.tex ? o.at : Z4, this.cut.map(v => v / this.Px), false);
      for (let i = 1; i < m.length; i++) this.pass(this.down, m[i], m[i - 1].tex, Z4, st[i - 1], false);
      for (let i = m.length - 1; i > 0; i--) this.pass(this.up, m[i - 1], m[i].tex, Engine.UP, st[i], true);
    } else { gl.bindFramebuffer(gl.FRAMEBUFFER, m[0].fb); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); }
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, m[0].tex);
    this.bloomA[0] = this.Bloom * .55; this.pass(this.final, null, this.hdr.tex, this.bloomA, Z4, false);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, null); gl.activeTexture(gl.TEXTURE0);
    gl.bindVertexArray(null); this.vao = this.tex0 = undefined;
    if (this.open_) this.tick(null);
  }

  /** Pictures drawn so far. */
  get Frame() { return this.stamp; }
  /** A texture from a canvas, with mips, premultiplied, for words and pictures. White ones (words) take half the memory. */
  texture(src: TexImageSource, mips = true, white = false): WebGLTexture {
    this.Send(); const gl = this.gl; const t = gl.createTexture()!; gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, t); this.tex0 = undefined;
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    const as = white ? gl.LUMINANCE_ALPHA : gl.RGBA; gl.texImage2D(gl.TEXTURE_2D, 0, as, as, gl.UNSIGNED_BYTE, src);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    if (mips) { gl.generateMipmap(gl.TEXTURE_2D); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); if (this.aniso) gl.texParameterf(gl.TEXTURE_2D, this.aniso.TEXTURE_MAX_ANISOTROPY_EXT, 8); }
    else gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    return t;
  }
  deleteTexture(t: WebGLTexture) { this.Send(); this.gl.deleteTexture(t); if (t === this.tex0) this.tex0 = undefined; }
}
