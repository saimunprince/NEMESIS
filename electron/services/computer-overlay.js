// ═══════════════════════════════════════════════════════════════
//  ComputerOverlay — screen par "agent chala raha hai" ka nishan
//
//  Jab computer-use agent kaam karta hai (wo har screen dekhta aur chalata hai):
//    - HAR screen ke kinaron ka Apple-style glow (aura), cursor ke peeche comet,
//      click par ripple
//    - main screen ke upar beech mein HUD: step, soch, waqt, source, aur hover
//      par khulne wala details panel (poora task + har step ki activity). HUD par
//      koi button nahi aur wo click-through hai — agent ke clicks aar-paar jate hain.
//  Ye HAR app ke upar dikhta hai. Screen jure / hate / resolution badle to Python
//  khud nayi jagah par bana deta hai (overlay_hud.py har second screens parhta hai).
//  Jab tak ye chal raha hai, ek-dafa wali tasveeron ka chhota nishan (look-sign.js)
//  nahi aata: ye glow pehle se har screen par hai, aur wo agent ki tasveer mein aa jata.
//
//  Rendering ek alag Python process karta hai (jarvis-computer/overlay_hud.py),
//  Electron ki window nahi. Wajah test se nikli: agent har step par screenshot
//  leta hai, aur Electron ki transparent window ko screenshot se nikalne par
//  (content protection) wo KAALI aa jati hai — agent andha. Windows ka layered
//  window (UpdateLayeredWindow + WDA_EXCLUDEFROMCAPTURE) screenshot mein bilkul
//  nahi aata. Isi liye tasveer Python banata hai; yahan sirf state hai.
//
//  Ye class state ki maalik hai: engine ke screen events (voice-beta/screen.js)
//  ek chhote reducer se guzar
//  kar poora snapshot Python ko jata hai (`{"cmd":"state"}`). Python ka
//  `{"event":"stop"}` onStop (main.js: emergency stop) tak pohnchta hai: HUD par koi Stop button
//  nahi, ye user ke ASLI keyboard ka Esc hai (jarvis-computer/esc_guard.py —
//  agent ka apna dabaya hua Esc nahi ginta). Hook HUD ke process mein is liye
//  hai ke "HUD dikh raha hai" aur "Esc rokta hai" hamesha ek saath sach hon.
//  Baqi raaste: mouse hilana, Ctrl+Alt+Esc, voice, app ke title bar ka Stop.
//
//  Process pehle task par uthta hai (~1 s), phir garam rehta hai; 15 minute
//  koi task na ho to band. Python na mile to overlay chup-chaap nahi chalta —
//  agent par koi asar nahi.
//
//  "Show me how" (voice ka point_at, jarvis-voice screen.py): ek ring + label
//  jahan click karna hai, step ba step, aur card par Next / Done. Kuch click
//  nahi hota, mouse nahi hilta. Step ki ginti yahan rehti hai (`pointer`); Python
//  sirf banata hai aur Next / Done batata hai. Ring hat-ti hai: Done, aakhri
//  step ke baad Next, agent ka naya kaam (task_queued), Jarvis lock hona, ya
//  POINTER_MAX_MS tak koi Next na dabe.
//
//  Marks around one engine screen action (overlay-marks.js), only from the engine's own events
//  (voice-beta/screen.js `screen_mark`): a target box before the input, a ripple once it ran,
//  a refusal marker with the check's reason. Each step's result goes on its row of `history`
//  (the HUD's details panel = the action timeline). Sent as `{"cmd":"marks"}`.
//
//  Roamies plan R4 "Show me how" walkthrough (engine walkthrough.py -> voice-beta `guide`): the mark
//  "ring" (overlay-marks.js) round the step's control, with its card, or the card alone. It goes on
//  `ring_clear`, `pointer_clear` (the emergency stop, "roko", the lock, the engine leaving), a new
//  agent task, or RING_MAX_MS without a new step. While only a ring shows, the HUD watches Esc without
//  taking it (the real Esc still reaches their app) and sends `guide_stop`: `onGuideStop` ends the
//  walkthrough alone (voice-beta guide.js stopWalkthrough), never the app's emergency stop.
//
//  Free drawing (engine draw.py -> voice-beta `draw`): the mark "draw" (overlay-marks.js), the brain's
//  arrows, circles, boxes, underlines and labels. Draw-only, no action mark. Its seconds count from
//  when the HUD process can show it ("ready"); a drawing still waiting for that after DRAW_READY_WAIT_MS
//  is dropped unseen, never shown late. It goes after its own
//  seconds, on `draw_clear`, when a screen input is about to run, on `pointer_clear` (the emergency
//  stop, the engine leaving), the lock (clearDrawing from main.js), a new task of the other agent,
//  Esc (the HUD's `draw_stop`: watched, not taken, while only a drawing shows) and the HUD process ending.
// ═══════════════════════════════════════════════════════════════

const path = require('path');
const readline = require('readline');
const { pythonSpawnEnv } = require('./python-runtime');
const { getLookSign } = require('./look-sign');
const { hudRoute } = require('../platform/hud');
const { emptyMarks, reduceMarks, marksForHud, resultOf, resultFor, withResult, settleRunning } = require('./overlay-marks');
const { cleanRecording, recordingForHud } = require('./overlay-marks');   // R6: the recording sign

const LINGER_MS = 6000;           // natija itni der dikhao, phir chhupao
const LEAVE_MS = 450;             // is se itna pehle exit animation shuru
const IDLE_MS = 15 * 60 * 1000;
const HISTORY_MAX = 40;          // itne steps HUD ke details panel ke liye yaad rakho
const POINTER_MAX_MS = 5 * 60 * 1000;   // "show me how" ki ring itni der baghair Next ke rahe, phir khud hat jaye
const POINTER_MAX_STEPS = 8;
const RING_MAX_MS = 5 * 60 * 1000;      // R4: a walkthrough's ring with no new step for this long goes by itself (first value)
const DRAW_GRACE_MS = 400;              // free drawing: this long after its seconds, so the HUD's own fade-out ends first (first value)
const DRAW_READY_WAIT_MS = 10000;       // free drawing: a drawing waits this long for the HUD process to start, then is dropped (first value, not measured)
const SIGN_WAIT_MS = 10000;             // R6: the HUD must say the recording sign is on screen within this (first value, not measured)

class ComputerOverlay {
  /**
   * @param {{ onStop?: (taskId: string, via: string) => void, onGuideStop?: (via: string) => void, spawnProcess?: Function, runtime?: object }} opts
   *   `spawnProcess` / `runtime` sirf test ke liye inject hote hain.
   *   `onGuideStop`: R4, Esc while only a walkthrough's ring shows (ends the walkthrough, nothing else).
   */
  constructor({ onStop, onGuideStop, spawnProcess, runtime, lookSign, isLocked, route } = {}) {
    this.onStop = typeof onStop === 'function' ? onStop : () => {};
    this.onGuideStop = typeof onGuideStop === 'function' ? onGuideStop : () => {};
    this.isLocked = typeof isLocked === 'function' ? isLocked : () => false;
    this.pointer = null;            // "show me how": { steps: [{ x, y, label }], index } — warna null
    this._pointerTimer = null;
    this._ringTimer = null;         // R4: takes a walkthrough's ring down after RING_MAX_MS
    this._drawTimer = null;         // free drawing: takes the drawing down after its own seconds
    this._spawn = spawnProcess || require('child_process').spawn;
    this._runtime = runtime || require('./computer-runtime');
    // Which HUD process this machine runs (electron/platform/hud.js); injected only by tests.
    this._route = typeof route === 'function' ? route : () => hudRoute();
    this._unavailable = '';          // the HUD process said it cannot draw here (Tk or X display missing)
    this._lookSign = lookSign || null;
    this.child = null;
    this.ready = false;
    this.state = { phase: 'idle' };
    this.marks = emptyMarks();       // target box / ripple / refusal of the engine's current action (overlay-marks.js)
    this.layout = null;             // Python se aaya: { pill:[x,y,w,h], stop:[x,y,w,h], panel:[x,y,w,h]|null }
    this._linger = null;
    this._leave = null;
    this._idle = null;
    this._destroyed = false;
    this._warned = false;
    this.recording = null;          // R6 teach by showing: { since, steps } while the user records, else null
    this._recSeq = 0;               // R6: number of the last {"cmd":"recording"} sent; the HUD echoes it
    this._recWaiters = [];          // R6: showRecording() calls waiting for the HUD to say the sign is drawn
  }

  // ── R6: the recording sign (red dot + timer, overlay_hud.RecordingSign) ──

  /**
   * `{ since, steps }` while a recording runs (sent to the HUD, the HUD process is started if needed),
   * null when it ended. Returns false when nothing can be shown (no HUD on this system, or no Python).
   * True only means "asked": the sign is on screen once the HUD says so. A recording starts through
   * showRecording(), which waits for that; this is for the step count and for taking the sign down.
   */
  setRecording(rec) {
    if (this._destroyed) return false;
    const next = rec ? cleanRecording(rec) : null;
    if (rec && !next) return false;
    this.recording = next;
    if (next) {
      if (this._idle) { clearTimeout(this._idle); this._idle = null; }
      this._ensureProcess();
      if (!this.child) { this.recording = null; this._settleRecordingWaiters(false); return false; }
    } else {
      this._settleRecordingWaiters(false);
      if (this.state.phase === 'idle' && !this.pointer) this._armIdle();
    }
    this._pushRecording();
    return true;
  }

  /**
   * R6: put the recording sign up and resolve true only once the HUD process said it is drawn (its
   * `{"event":"recording","shown":true}` answer to this sign's command, so after its `ready`). False
   * when it cannot be shown, the HUD says it is not shown, the HUD goes away, the sign is taken down
   * meanwhile, or no answer comes within `timeoutMs` (a HUD slow to start or hung in its start-up):
   * the sign is then taken down and the recorder records nothing.
   */
  showRecording(rec, timeoutMs = SIGN_WAIT_MS) {
    const base = this._recSeq;
    if (!this.setRecording(rec)) return Promise.resolve(false);
    return new Promise((resolve) => {
      const waiter = { base, resolve: null, timer: null };
      waiter.resolve = (shown) => {
        if (waiter.timer) { clearTimeout(waiter.timer); waiter.timer = null; }
        this._recWaiters = this._recWaiters.filter((w) => w !== waiter);
        resolve(shown === true && Boolean(this.recording));
      };
      waiter.timer = setTimeout(() => {
        waiter.timer = null;
        waiter.resolve(false);
        if (this.recording) this.setRecording(null);   // nobody saw it: it does not stay half-shown
      }, Math.max(0, Number(timeoutMs) || 0));
      waiter.timer.unref?.();
      this._recWaiters.push(waiter);
    });
  }

  getRecording() { return this.recording ? { ...this.recording } : null; }

  /** Answers the showRecording() calls this HUD answer is for. True when one was waiting (a start). */
  _settleRecordingWaiters(shown, seq = Infinity) {
    let any = false;
    for (const waiter of this._recWaiters.slice()) {
      if (seq > waiter.base) { any = true; waiter.resolve(shown); }
    }
    return any;
  }

  _pushRecording() {
    if (!this.child || !this.ready) return;
    this._recSeq += 1;
    this._send({ cmd: 'recording', recording: recordingForHud(this.recording), seq: this._recSeq });
  }

  /** The HUD's answer to a {"cmd":"recording"}: is the sign on screen now. */
  _onRecordingShown(ev) {
    const seq = Number(ev.seq);
    if (!Number.isInteger(seq) || seq < 1 || seq > this._recSeq) return;
    const shown = ev.shown === true;
    const starting = this._settleRecordingWaiters(shown, seq);
    // The latest sign could not be drawn while a recording runs (no screen): it must not go on unseen.
    // (A start still waiting has its answer already: it refuses to record.)
    if (!shown && seq === this._recSeq && this.recording) {
      this.recording = null;
      if (!starting) {
        try { if (typeof this.onRecordingLost === 'function') this.onRecordingLost(); } catch { /* the recorder is optional */ }
      }
    }
  }

  // ── Events (voice-beta/screen.js se) ─────────────────────────────────────

  event(ev) {
    if (this._destroyed || !ev || !ev.event) return;
    const s = this.state;
    switch (ev.event) {
      case 'pointer':
        this.showPointer(ev.steps);
        return;
      case 'pointer_clear':
        this.clearPointer();
        this.clearRing();   // R4: the same stops end a walkthrough's ring
        this.clearDrawing();   // free drawing: and the brain's drawing
        return;
      case 'draw':
        // Free drawing: the brain's shapes (overlay-marks.js cleanDrawing output, from voice-beta's `draw`).
        this.showDrawing(ev.drawing);
        return;
      case 'draw_clear':
        this.clearDrawing();
        return;
      case 'ring':
        // R4: one walkthrough step (overlay-marks.js cleanRing output, from voice-beta's `guide`).
        this.showRing(ev.ring);
        return;
      case 'ring_clear':
        this.clearRing();
        return;
      case 'task_queued':
        // Agent ab khud chalayega: "show me how" ki ring us screen par nahi rehni jo badalne wali hai.
        this.clearPointer();
        this.clearRing();   // R4: the engine draws its walkthrough ring again when it watches the next time
        // Free drawing: the other agent's task sends no marks for its inputs, so the drawing goes now. The
        // engine's own run (`engine: true`, voice-beta/screen.js) may only look; its inputs clear it themselves.
        if (ev.engine !== true) this.clearDrawing();
        this._clearTimers();
        this.state = {
          phase: 'starting', id: ev.id, task: ev.task, source: ev.source || 'unknown',
          maxSteps: ev.max_steps, step: 0, startedAt: Date.now(), history: [],
        };
        this._ensureProcess();
        // A new run: no marks yet (ids go on counting, so an old ripple never replays). A free drawing
        // that outlived the lines above (the engine's own run) is no action mark and stays as it is.
        this._setMarks(this.marks.draw ? { ...emptyMarks(this.marks.seq + 1), draw: this.marks.draw } : emptyMarks(this.marks.seq + 1));
        break;
      case 'task_starting':
        // Sidecar ki dhadkan: "zinda hoon, agent load kar raha hoon". Pehle
        // ise gira diya jata tha, to HUD par sirf "Waking up the agent…" khara
        // rehta aur thandi machine par wo 2-3 minute atka hua lagta tha. Ab
        // seconds saath chalte hain — user ko dikhta hai ke kaam ho raha hai.
        if (s.phase !== 'starting' || (ev.id && s.id && ev.id !== s.id)) return;
        this.state = { ...s, loadingFor: Number(ev.elapsed) || 0 };
        break;
      case 'task_started':
        if (s.phase === 'idle' || (ev.id && s.id && ev.id !== s.id)) return;
        this.state = { ...s, phase: 'running', id: ev.id || s.id, maxSteps: ev.max_steps ?? s.maxSteps };
        break;
      case 'step':
        if (s.phase === 'idle' || (ev.id && s.id && ev.id !== s.id)) return;
        this.state = {
          ...s, phase: s.phase === 'stopping' ? 'stopping' : 'running',
          step: ev.step, maxSteps: ev.max_steps ?? s.maxSteps, thought: ev.thought || s.thought, action: ev.action,
          // HUD ke "details" panel ke liye har step ki ek line — aakhri HISTORY_MAX.
          // An earlier step still "running" never said it ran (HandsError, the user took the mouse):
          // it loses the result rather than keep saying "Running".
          history: settleRunning(s.history || []).concat([{
            step: ev.step, thought: ev.thought || '', action: ev.action || '',
            at: Math.max(0, Date.now() - (s.startedAt || Date.now())),
          }]).slice(-HISTORY_MAX),
        };
        this._setMarks(reduceMarks(this.marks, { event: 'step', step: ev.step }));
        break;
      case 'screen_mark': {
        // The engine's own events for one action (target / acted / check): marks + that step's result.
        if (s.phase === 'idle' || s.phase === 'done' || (ev.id && s.id && ev.id !== s.id)) return;
        // After a stop no input is "about to run": a target already on its way is dropped (no box,
        // no "running" row). Acted / check still land, so the timeline says what really happened.
        if (s.phase === 'stopping' && ev.phase === 'target') return;
        this._setMarks(reduceMarks(this.marks, ev, Date.now()));
        if (!this.marks.draw) this._disarmDrawing();   // free drawing: an input took it down (overlay-marks.js isInputMark)
        const history = withResult(s.history, ev.step, resultOf(ev, resultFor(s.history, ev.step)));
        if (history === s.history) return;
        this.state = { ...s, history };
        break;
      }
      case 'stopping':
        if (s.phase === 'idle' || s.phase === 'done') return;
        // A step still running is stopped (a late `acted` puts "ran" back: it did run).
        this.state = { ...s, phase: 'stopping', history: settleRunning(s.history, { result: 'stopped', reason: '' }) };
        // Stopping: no input is about to run any more.
        this._setMarks(reduceMarks(this.marks, { event: 'clear' }));
        break;
      case 'task_done':
        if (s.phase === 'idle' || (ev.id && s.id && ev.id !== s.id)) return;
        this.state = {
          ...s, phase: 'done', status: ev.status, summary: ev.summary,
          steps: ev.steps ?? s.step, finishedAt: Date.now(),
          // Nothing more comes for a step still running: "stopped" when the run was stopped, else no result.
          history: settleRunning(s.history, s.phase === 'stopping' || ev.status === 'stopped' ? { result: 'stopped', reason: '' } : null),
        };
        this._setMarks(reduceMarks(this.marks, { event: 'clear' }));
        this._scheduleHide();
        break;
      case 'process_exit':
        // `task_done` pehle aa chuka hota hai. Agar nahi
        // aaya — matlab task ke baghair process gira — to bas chhupa do.
        if (s.phase !== 'done' && s.phase !== 'idle') this._hideNow();
        return;
      default:
        return;
    }
    this._push();
  }

  getState() { return { ...this.state }; }

  /** What the HUD is told to draw around the current action (overlay-marks.js marksForHud). */
  getMarks() { return marksForHud(this.marks); }

  _setMarks(next) {
    if (next === this.marks) return;
    this.marks = next;
    this._pushMarks();
  }

  _pushMarks() {
    if (!this.child || !this.ready) return;
    this._send({ cmd: 'marks', marks: marksForHud(this.marks) });
  }

  // ── "Show me how" ───────────────────────────────────────────────────────

  /** Ring + label at each step (desktop real pixels), first step now. Returns false when nothing is shown. */
  showPointer(steps) {
    if (this._destroyed) return false;
    const clean = (Array.isArray(steps) ? steps : []).slice(0, POINTER_MAX_STEPS).map((st) => ({
      x: Math.round(Number(st?.x)), y: Math.round(Number(st?.y)),
      label: String(st?.label ?? '').replace(/\s+/g, ' ').trim().slice(0, 160),
    })).filter((st) => Number.isFinite(st.x) && Number.isFinite(st.y) && Math.abs(st.x) <= 100000 && Math.abs(st.y) <= 100000);
    // Lock par kuch nahi dikhta (Jarvis ki koi cheez screen par nahi).
    if (!clean.length || this.isLocked()) { this.clearPointer(); return false; }
    this.pointer = { steps: clean, index: 0 };
    this._armPointer();
    this._ensureProcess();
    this._pushPointer();
    return true;
  }

  /** Take the ring down (Done, a new agent task, the lock, the session ending). */
  clearPointer() {
    if (this._pointerTimer) { clearTimeout(this._pointerTimer); this._pointerTimer = null; }
    if (!this.pointer) return;
    this.pointer = null;
    this._pushPointer();
    if (this.state.phase === 'idle') this._armIdle();
  }

  getPointer() { return this.pointer ? { steps: this.pointer.steps.map((st) => ({ ...st })), index: this.pointer.index } : null; }

  _armPointer() {
    if (this._pointerTimer) clearTimeout(this._pointerTimer);
    this._pointerTimer = setTimeout(() => { this._pointerTimer = null; this.clearPointer(); }, POINTER_MAX_MS);
    this._pointerTimer.unref?.();
  }

  _pushPointer() {
    if (!this.child || !this.ready) return;
    this._send({ cmd: 'pointer', pointer: this.pointer });
  }

  /** The card's Next / Done (Python), or the place left every screen. */
  _onPointerAction(action) {
    if (!this.pointer) return;
    if (action === 'next' && this.pointer.index < this.pointer.steps.length - 1 && !this.isLocked()) {
      this.pointer = { ...this.pointer, index: this.pointer.index + 1 };
      this._armPointer();
      this._pushPointer();
      return;
    }
    this.clearPointer();
  }

  // ── R4 "Show me how" walkthrough: the ring mark ──────────────────────────

  /** One walkthrough step: a ring round its control and its card (or the card alone). False when nothing is shown. */
  showRing(ring) {
    if (this._destroyed) return false;
    if (!ring || this.isLocked()) { this.clearRing(); return false; }
    const next = reduceMarks(this.marks, { event: 'ring', ring }, Date.now());
    if (next === this.marks) return false;
    this._armRing();
    this._ensureProcess();
    this._setMarks(next);
    return true;
  }

  /** Take a walkthrough's ring down (its end, a stop, the lock). */
  clearRing() {
    if (this._ringTimer) { clearTimeout(this._ringTimer); this._ringTimer = null; }
    if (!this.marks.ring) return;
    this._setMarks(reduceMarks(this.marks, { event: 'ring_clear' }));
    if (this.state.phase === 'idle' && !this.pointer) this._armIdle();
  }

  getRing() { return this.marks.ring ? marksForHud(this.marks).ring : null; }

  _armRing() {
    if (this._ringTimer) clearTimeout(this._ringTimer);
    this._ringTimer = setTimeout(() => { this._ringTimer = null; this.clearRing(); }, RING_MAX_MS);
    this._ringTimer.unref?.();
  }

  // ── Free drawing: the mark "draw" ────────────────────────────────────────

  /**
   * The brain's drawing (overlay-marks.js cleanDrawing output). False when nothing is shown: nothing to
   * draw, the lock, or no HUD process on this system (then nothing is kept either: no drawing is "up").
   */
  showDrawing(drawing) {
    if (this._destroyed) return false;
    if (!drawing || this.isLocked()) { this.clearDrawing(); return false; }
    const next = reduceMarks(this.marks, { event: 'draw', drawing }, Date.now());
    if (next === this.marks) return false;
    if (this._idle) { clearTimeout(this._idle); this._idle = null; }
    this._ensureProcess();
    if (!this.child) { this.clearDrawing(); return false; }
    this._setMarks(next);
    this._armDrawing();
    return true;
  }

  /** Take the drawing down (its time is up, a stop, Esc, the lock, a clear from the brain). */
  clearDrawing() {
    this._disarmDrawing();
    if (!this.marks.draw) return;
    this._setMarks(reduceMarks(this.marks, { event: 'draw_clear' }));
    if (this.state.phase === 'idle' && !this.pointer) this._armIdle();
  }

  getDrawing() { return this.marks.draw ? marksForHud(this.marks).draw : null; }

  /**
   * The drawing's clock. Its seconds start only when the HUD process can show it: until "ready" nothing
   * is on the screen, so the clock that runs is the wait for the process (DRAW_READY_WAIT_MS), and
   * "ready" starts the seconds (_onLine). A drawing is never taken down before it was shown for want of time.
   */
  _armDrawing() {
    this._disarmDrawing();
    const d = this.marks.draw;
    if (!d) return;
    const ms = this.ready ? Math.round(d.seconds * 1000) + DRAW_GRACE_MS : DRAW_READY_WAIT_MS;
    this._drawTimer = setTimeout(() => { this._drawTimer = null; this.clearDrawing(); }, ms);
    this._drawTimer.unref?.();
  }

  _disarmDrawing() {
    if (this._drawTimer) { clearTimeout(this._drawTimer); this._drawTimer = null; }
  }

  /** Is this glow on every screen right now (a task is live and the HUD process is up)? */
  isSteady() {
    return ['starting', 'running', 'stopping'].includes(this.state.phase) && Boolean(this.child);
  }

  _syncSign() {
    try { (this._lookSign || getLookSign()).setSteady(this.isSteady()); } catch { /* the sign is optional */ }
  }

  // ── Python process ──────────────────────────────────────────────────────

  _ensureProcess() {
    if (this.child) return;
    // The HUD process electron/platform/hud.js picks: a Windows layered window (overlay_hud.py), or
    // Tk windows on the system Python on Linux (linux_hud.py). Where there is none, or the helper said
    // it cannot draw here, screen work runs without it; the task is stopped from the app's window, by
    // voice or with the emergency shortcut.
    if (this._unavailable) return;
    let route;
    try { route = this._route(); } catch (err) { route = { ok: false, reason: `unavailable: ${err.message}` }; }
    if (!route || !route.ok) {
      if (!this._warned) { this._warned = true; console.log(`[Overlay] no on-screen HUD here (${route?.reason || 'unavailable'}); running without it.`); }
      return;
    }
    let command;
    let args;
    let cwd;
    let env;
    if (route.kind === 'linux-tk') {
      command = route.command;
      args = route.args;
      cwd = path.dirname(route.script);
      env = { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' };
      for (const k of ['PYTHONHOME', 'PYTHONPATH', 'VIRTUAL_ENV', '__PYVENV_LAUNCHER__']) delete env[k];
    } else {
      const launch = this._runtime.resolveLaunch();
      const { python } = launch;
      // macos-tk: the route names its own script (mac_hud.py) on the same computer runtime.
      const script = route.kind === 'macos-tk' && route.script ? route.script : this._runtime.resolveOverlayScript();
      if (!python || !script) {
        if (!this._warned) { this._warned = true; console.warn('[Overlay] Python runtime not found — running without the overlay.'); }
        return;
      }
      command = python;
      args = [script];
      cwd = path.dirname(script);
      env = { ...pythonSpawnEnv(process.env, launch), PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' };
    }
    let child;
    try {
      child = this._spawn(command, args, {
        cwd,
        env,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (err) {
      console.warn('[Overlay] spawn fail:', err.message);
      return;
    }
    this.child = child;
    this.ready = false;
    readline.createInterface({ input: child.stdout }).on('line', (line) => this._onLine(child, line));
    readline.createInterface({ input: child.stderr }).on('line', (line) => { if (line.trim()) console.log('[Overlay/py]', line); });
    child.stdin.on('error', () => { /* process ja chuka — exit handler sambhalta hai */ });
    child.on('error', (err) => this._onExit(child, err.message));
    child.on('exit', (code, signal) => this._onExit(child, `exit ${code}${signal ? ` (${signal})` : ''}`));
  }

  _onLine(child, line) {
    if (child !== this.child) return;
    let ev;
    try { ev = JSON.parse(line); } catch { console.log('[Overlay/py]', line); return; }
    switch (ev.event) {
      case 'ready':
        this.ready = true;
        this._push();
        this._pushMarks();
        // Free drawing: a drawing that waited for the process to start gets its whole time on screen.
        if (this.marks.draw) this._armDrawing();
        if (this.pointer) this._pushPointer();
        if (this.recording) this._pushRecording();
        break;
      case 'pointer':
        this._onPointerAction(String(ev.action || ''));
        break;
      case 'recording':
        this._onRecordingShown(ev);
        break;
      case 'layout':
        this.layout = { pill: ev.pill || null, stop: ev.stop || null, panel: ev.panel || null };
        break;
      case 'stop': {
        const id = String(ev.id || this.state.id || '');
        console.log(`[Overlay] Stop (${ev.via || 'hud'}) — task ${id || '?'}`);
        // main.js: the app's one emergency stop (emergency-stop.js), whichever agent drew the HUD.
        try { this.onStop(id, String(ev.via || 'hud')); } catch (err) { console.warn('[Overlay] stop fail:', err.message); }
        break;
      }
      case 'guide_stop':
        // R4: Esc while only a walkthrough's ring shows. The ring goes now; the engine ends its walkthrough
        // (main.js -> voice-beta guide.js stopWalkthrough). Not the emergency stop: no task, job or ask is touched.
        console.log(`[Overlay] Walkthrough ended (${ev.via || 'hud'})`);
        this.clearRing();
        try { this.onGuideStop(String(ev.via || 'hud')); } catch (err) { console.warn('[Overlay] guide stop fail:', err.message); }
        break;
      case 'draw_stop':
        // Free drawing: Esc while a drawing shows and no task runs. Only the drawing goes; nothing was running.
        this.clearDrawing();
        break;
      case 'unavailable':
        // linux_hud.py: no Tk, or no X display. Said once; no new start until the app restarts.
        this._unavailable = String(ev.reason || 'unavailable').slice(0, 300);
        console.warn('[Overlay] the on-screen HUD cannot run here:', this._unavailable);
        break;
      case 'error':
        console.warn('[Overlay/py] error:', ev.message);
        break;
      default:
        break;
    }
  }

  _onExit(child, reason) {
    if (child !== this.child) return;
    console.log('[Overlay] process stopped:', reason);
    this.child = null;
    this.ready = false;
    this.layout = null;
    // Ring ab screen par nahi: state bhi jhoot na bole.
    if (this._pointerTimer) { clearTimeout(this._pointerTimer); this._pointerTimer = null; }
    this.pointer = null;
    // R4: nor the walkthrough's ring.
    if (this._ringTimer) { clearTimeout(this._ringTimer); this._ringTimer = null; }
    if (this.marks.ring) this.marks = reduceMarks(this.marks, { event: 'ring_clear' });
    // Free drawing: nor the drawing.
    this._disarmDrawing();
    if (this.marks.draw) this.marks = reduceMarks(this.marks, { event: 'draw_clear' });
    this._syncSign();
    // R6: the recording sign went with the process; a recording nobody can see must not go on.
    const starting = this._settleRecordingWaiters(false);
    if (this.recording) {
      this.recording = null;
      if (!starting) {
        try { if (typeof this.onRecordingLost === 'function') this.onRecordingLost(); } catch { /* the recorder is optional */ }
      }
    }
  }

  _send(msg) {
    const child = this.child;
    if (!child || !child.stdin || !child.stdin.writable) return false;
    try { child.stdin.write(JSON.stringify(msg) + '\n'); return true; } catch { return false; }
  }

  _push() {
    this._syncSign();
    if (!this.child || !this.ready) return;
    this._send({ cmd: 'state', state: this.state });
  }

  _hideNow() {
    this._clearTimers();
    this.state = { phase: 'idle' };
    this.marks = reduceMarks(this.marks, { event: 'clear' });
    this._send({ cmd: 'hide' });
    // R4: "hide" takes every mark down in the HUD; a walkthrough's ring outlives the screen run, so it comes back.
    if (this.marks.ring) this._pushMarks();
    this._syncSign();
    this._armIdle();
  }

  _scheduleHide() {
    this._clearTimers();
    this._leave = setTimeout(() => {
      this._leave = null;
      this.state = { ...this.state, leaving: true };
      this._push();
    }, Math.max(0, LINGER_MS - LEAVE_MS));
    this._linger = setTimeout(() => { this._linger = null; this._hideNow(); }, LINGER_MS);
    this._leave.unref?.();
    this._linger.unref?.();
  }

  _clearTimers() {
    if (this._leave) { clearTimeout(this._leave); this._leave = null; }
    if (this._linger) { clearTimeout(this._linger); this._linger = null; }
    if (this._idle) { clearTimeout(this._idle); this._idle = null; }
  }

  _armIdle() {
    if (this._idle) clearTimeout(this._idle);
    this._idle = setTimeout(() => {
      this._idle = null;
      if (this.state.phase === 'idle' && !this.pointer && !this.recording && !this.marks.ring && !this.marks.draw) this._kill('idle');
    }, IDLE_MS);
    this._idle.unref?.();
  }

  _kill(why) {
    const child = this.child;
    if (!child) return;
    console.log('[Overlay] stopping the process:', why);
    this.child = null;
    this.ready = false;
    try { child.stdin.write(JSON.stringify({ cmd: 'shutdown' }) + '\n'); } catch { /* */ }
    try { child.stdin.end(); } catch { /* */ }
    setTimeout(() => {
      try { child.kill(); } catch { /* */ }
      // Sidecar ki tarah HUD bhi do PID hai (venv trampoline + asli Python) —
      // akela `kill()` neeche wale ko nahi chhoota. Dekho computer-runtime.
      this._killTree(child.pid, false);
    }, 1500).unref?.();
  }

  _killTree(pid, sync) {
    try { this._runtime.killProcessTree?.(pid, { sync }); } catch { /* ja chuka */ }
  }

  /** App band ho rahi hai. */
  destroy() {
    this._destroyed = true;
    this._clearTimers();
    if (this._pointerTimer) { clearTimeout(this._pointerTimer); this._pointerTimer = null; }
    if (this._ringTimer) { clearTimeout(this._ringTimer); this._ringTimer = null; }
    this._disarmDrawing();
    this.pointer = null;
    this.state = { phase: 'idle' };
    this.marks = emptyMarks();
    this.recording = null;
    this._settleRecordingWaiters(false);
    if (this.child) {
      const child = this.child;
      this.child = null;
      try { child.stdin.write(JSON.stringify({ cmd: 'shutdown' }) + '\n'); } catch { /* */ }
      try { child.stdin.end(); } catch { /* */ }
      try { child.kill(); } catch { /* */ }
      // Sync: app nikal rahi hai, async kill kabhi chalta hi nahi.
      this._killTree(child.pid, true);
    }
  }
}

module.exports = { ComputerOverlay, LINGER_MS, POINTER_MAX_MS, RING_MAX_MS, SIGN_WAIT_MS, DRAW_GRACE_MS, DRAW_READY_WAIT_MS };
