'use strict';
// The engine using the screen: its screen and pointer events, the overlay, the mouse.
// Part of VoiceBetaManager (../voice-beta-manager.js): these methods are copied onto its prototype there,
// as if written in the class; `this` is the manager.

const {
  clean,
} = require('./shared');
const { supports } = require('../../platform/supports');

class ScreenPart {
  // ── Screen ka kaam (engine ke haath: mouse / keyboard) ────────────────────

  /**
   * Engine ki khabar: screen ka kaam shuru hua / ek qadam / khatam.
   * `task` user ka apna jumla hai — sirf us ki apni screen ke HUD par jata hai, log mein nahi.
   */
  _onScreen(message) {
    const phase = String(message.phase || '');
    if (phase === 'start') {
      this._endScreen('stopped');
      this._screenRuns += 1;
      const maxSteps = Number.isInteger(message.max_steps) && message.max_steps > 0 ? message.max_steps : undefined;
      this._screen = { id: `beta-${this._screenRuns}`, maxSteps };
      // Jarvis ki window apni jagah rehti hai: dimagh khud taskbar / Alt+Tab se
      // doosri app par jata hai (config.py ki screen hidayat).
      this._overlayEvent({
        // `engine`: this run is the engine's own; its inputs send their own marks (computer-overlay.js keeps a drawing until one does).
        event: 'task_queued', id: this._screen.id, source: 'voice', engine: true, max_steps: maxSteps,
        task: clean(message.task, 200) || 'Working on your screen',
      });
      this._overlayEvent({ event: 'task_started', id: this._screen.id, max_steps: maxSteps });
    } else if (phase === 'step' && this._screen) {
      this._overlayEvent({
        event: 'step', id: this._screen.id, step: Number(message.step) || 0, max_steps: this._screen.maxSteps,
        thought: clean(message.label, 120), action: '',
      });
    } else if ((phase === 'target' || phase === 'acted' || phase === 'check') && this._screen) {
      // One action's target box, ripple and refusal (computer-overlay.js, overlay-marks.js); a refusal
      // also goes to the page's step view (voice-beta:screen). Cut to safe fields there first.
      const mark = require('../overlay-marks').cleanScreenMark(phase, message);
      // S05 / T-047: a check with risk 'high' (a shell in front of typing) is written down beside the rule table, log-only.
      if (phase === 'check') require('../safety').observeScreenCheck(message);
      this._overlayEvent({ event: 'screen_mark', id: this._screen.id, ...mark });
      if (mark.phase === 'check' && mark.ok === false) this._sendToWindow?.('voice-beta:screen', { ...mark, at: Date.now() });
    } else if (phase === 'end') {
      this._endScreen(['done', 'stopped', 'interrupted'].includes(message.status) ? message.status : 'done', Number(message.steps) || undefined);
    } else if (phase === 'stop_all') {
      // The engine stopped everything by itself (engine stop_all.py, e.g. a spoken stop): the app's
      // own parts follow (main.js wires this to the emergency stop, its engine part skipped).
      this._endScreen('stopped');
      this._overlayEvent({ event: 'draw_clear' });   // free drawing (voice-beta/draw.js): a stop that began in the engine takes it down too
      if (typeof this.onEmergencyStop === 'function') {
        try { this.onEmergencyStop(clean(message.reason, 40) || 'voice'); } catch (err) { console.warn('[VoiceBeta] emergency stop:', err?.message || err); }
      }
    }
  }

  // ── The emergency stop (electron/services/emergency-stop.js) ─────────────

  /**
   * Does the engine get screen hands? The app's screen setting is `_aim()` (config.js), and the hands
   * work where the platform layer says 'screen.hands' (Windows; a Linux Wayland desktop through the
   * screen-sharing portal). main.js holds Ctrl+Alt+Esc while this is true.
   */
  screenHandsOn() {
    return supports('screen.hands') && this._aim() !== 'off';
  }

  /**
   * Emergency stop, the engine's part: its screen work, work desks, open approval questions and
   * screen-holding tasks stop (engine POST /beta/stop-all), and it refuses new screen input until
   * the user's next turn. The HUD shows "stopping" at once. No engine = nothing of it to stop.
   */
  async emergencyStop(reason) {
    this._overlayEvent({ event: 'pointer_clear' });
    if (this._screen) this._overlayEvent({ event: 'stopping', id: this._screen.id });
    if (!this.child || this.state !== 'ready') {
      this._endScreen('stopped');
      return { ok: true, engine: false };
    }
    try {
      const res = await this._request('POST', '/beta/stop-all', { reason: clean(reason, 40) || 'app' });
      if (res.status !== 200) return { ok: false, error: `engine answered ${res.status}` };
      const d = res.data || {};
      return {
        ok: true, engine: true, latched: d.latched === true, hands: d.hands === true, live: d.live === true,
        desks: Number(d.desks) || 0, approvals: Number(d.approvals) || 0, tasks: Array.isArray(d.tasks) ? d.tasks.length : 0,
      };
    } catch (err) {
      return { ok: false, error: clean(err?.code || 'engine_unreachable', 40) };
    } finally {
      this._endScreen('stopped');
    }
  }

  /**
   * Emergency stop: every approval question on the banner is answered no. The app's own questions
   * (askUser) settle here; the engine's are declined by the engine itself (/beta/stop-all), so here
   * their banner only closes.
   */
  declineOpenAsks() {
    const local = [...(this._localAsks?.values() || [])];
    for (const settle of local) {
      try { settle(false); } catch { /* one broken question never keeps the others open */ }
    }
    const engineAsks = this._approvals?.size?.() || 0;
    if (engineAsks) {
      this._approvals.clear();
      this._sendApprovalClosed(null);
    }
    return { ok: true, declined: local.length + engineAsks };
  }

  /**
   * "Show me how" (engine screen.py point_at): ring + label at each step, drawn by the
   * HUD process (computer-overlay.js -> overlay_hud.py). Nothing is clicked. `clear` when
   * the hands act, or the conversation ends.
   */
  _onPointer(message) {
    if (message.phase === 'show') {
      this._overlayEvent({ event: 'pointer', steps: Array.isArray(message.steps) ? message.steps.slice(0, 8) : [] });
    } else {
      this._overlayEvent({ event: 'pointer_clear' });
    }
  }

  /**
   * Asal computer agent (chat / phone / asal voice ka diya hua kaam) ki khabar.
   * Mouse ek hai: jab wo chale to Beta ke haath screen nahi chherte, aur Beta
   * beech mein ho to ruk jata hai (us ka dimagh agle qadam par wajah sunta hai).
   * main.js is manager ko wohi events deta hai jo us agent ka overlay leta hai —
   * computer-manager.js ko haath nahi lagta.
   */
  onComputerEvent(ev) {
    const busy =
      ev?.event === 'task_queued' || ev?.event === 'task_starting' || ev?.event === 'task_started' || ev?.event === 'step' || ev?.event === 'stopping' ? true :
      ev?.event === 'task_done' || ev?.event === 'process_exit' ? false :
      null;
    if (busy === null || busy === this._computerBusy) return;
    this._computerBusy = busy;
    void this._pushMouse();
    if (busy && this._screen) void this.interruptWork();
  }

  async _pushMouse() {
    if (!this.child || this.state !== 'ready') return;
    try { await this._request('POST', '/beta/mouse', { busy: this._computerBusy }); } catch { /* engine ja chuka: agli baat-cheet par dobara jata hai */ }
  }

  _endScreen(status, steps) {
    const screen = this._screen;
    if (!screen) return;
    this._screen = null;
    this._overlayEvent({ event: 'task_done', id: screen.id, status, steps, summary: '' });
  }

  _overlayEvent(event) {
    try { this.overlay?.event(event); } catch (err) { console.warn('[VoiceBeta] overlay:', err?.message || err); }
  }
}

module.exports = { ScreenPart };
