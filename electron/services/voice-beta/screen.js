'use strict';
// The engine using the screen: its screen and pointer events, the overlay, the mouse.
// Part of VoiceBetaManager (../voice-beta-manager.js): these methods are copied onto its prototype there,
// as if written in the class; `this` is the manager.

const {
  clean,
} = require('./shared');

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
        event: 'task_queued', id: this._screen.id, source: 'voice', max_steps: maxSteps,
        task: clean(message.task, 200) || 'Working on your screen',
      });
      this._overlayEvent({ event: 'task_started', id: this._screen.id, max_steps: maxSteps });
    } else if (phase === 'step' && this._screen) {
      this._overlayEvent({
        event: 'step', id: this._screen.id, step: Number(message.step) || 0, max_steps: this._screen.maxSteps,
        thought: clean(message.label, 120), action: '',
      });
    } else if (phase === 'end') {
      this._endScreen(['done', 'stopped', 'interrupted'].includes(message.status) ? message.status : 'done', Number(message.steps) || undefined);
    }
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
