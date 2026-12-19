'use strict';
// Meeting notes: where pieces go, transcribing them, the end of a meeting and its summary.
// Part of VoiceBetaManager (../voice-beta-manager.js): these methods are copied onto its prototype there,
// as if written in the class; `this` is the manager.

const crypto = require('crypto');
const {
  MAX_MEETING_AUDIO_B64,
  MEETING_PIECE_TIMEOUT_MS,
  MEETING_RATES,
  MEETING_SUMMARY_TIMEOUT_MS,
  WORK_ID,
  clean,
} = require('./shared');

class MeetingPart {
  // ── Meeting notes (meeting-notes.js; engine meeting.py + visual.py kind "meeting") ──

  /**
   * Which speech path writes a meeting down, decided like the voice's own (Settings > Voice > speech),
   * and which brain writes the summary. No engine, no network. Never throws.
   * route: 'google' (own Gemini key) | 'cloud' (Jarvis Cloud) | 'offline' (this PC) | 'auto' (offline
   * when there is no way online, else google / cloud) | '' with `code`.
   */
  meetingRoute() {
    try {
      const config = this._read();
      const mode = this._mode(config);
      const speech = config.speech || 'cloud';
      const work = this._workRoute(config);
      const brain = work.ok ? (work.mode === 'cloud' ? 'cloud' : work.provider) : '';
      const base = { brain, brainCode: work.ok ? '' : work.code, mode, speech, languages: [...config.speechLanguages] };
      if (speech === 'offline') return { ...base, route: 'offline' };
      const online = mode === 'cloud' ? (this._cloudState().signedIn ? 'cloud' : '') : (this._geminiKey(config).key ? 'google' : '');
      if (speech === 'auto') return { ...base, route: online ? 'auto' : 'offline', online };
      if (!online) return { ...base, route: '', code: mode === 'cloud' ? 'cloud_signin' : 'gemini_key_missing' };
      return { ...base, route: online, online };
    } catch {
      return { route: '', code: 'unavailable' };
    }
  }

  /**
   * One piece of a meeting written down (engine POST /meeting/transcribe). Resolves
   * { ok, text, route, silent? } or { ok: false, code }. Never throws.
   * People, who said what (identity/meeting-speakers.js, set as `this.meetingSpeakers` by main.js):
   * when that wants it for this `meeting`, the engine is asked to tell the speakers apart and
   * `text` comes back as lines "Name: …" / "Speaker 2: …". The engine's voice prints stop here.
   */
  async meetingTranscribe({ audio, rate, meeting } = {}) {
    if (typeof audio !== 'string' || !audio || audio.length > MAX_MEETING_AUDIO_B64 || !MEETING_RATES.includes(rate)) {
      return { ok: false, code: 'bad_request' };
    }
    const config = this._read();
    this._cancelIdleStop();
    try {
      await this._ensureEngine();
      // Local-only mode (services/local-only.js, L01): meetings are written down offline or not at all.
      const speech = require('../local-only').enabled() ? 'offline' : config.speech || 'cloud';
      // Only what writing a meeting down needs: the speech path, never the brain's keys.
      const common = {
        character: { id: 'meeting', name: 'Jarvis', gender: 'male', prompt: 'Jarvis' },
        speech,
        offline_ears: config.offlineEars || 'base',
        language: this._language(),
        extra_languages: [...(config.speechLanguages || [])],
      };
      let payload = null;
      if (speech !== 'offline' && this._mode(config) === 'cloud') {
        const opened = await this._workCloudSession(config);
        if (opened.ok) payload = { mode: 'cloud', cloud: opened.cloud, brain: { thinking: 'low' }, ...common };
        else if (speech === 'cloud') return { ok: false, code: opened.code };
      }
      if (!payload) {
        const gemini = speech === 'offline' ? '' : this._geminiKey(config).key;
        // The engine's config wants a brain; this one is never called (meeting.py only reads the speech path).
        payload = { mode: 'custom', voice: 'live', keys: { gemini }, brain: { provider: 'gemini', model: 'meeting-notes', thinking: 'low' }, ...common };
        if (speech === 'auto' && !gemini) payload.speech = 'offline';
      }
      // Local-only mode: the engine's switch follows every config it gets, this one too (meeting.py
      // skips the brain check for its placeholder brain); without the field it would turn the guard off.
      if (require('../local-only').enabled()) payload.local_only = true;
      // Off unless main.js wired it, People and recognition are on, and the piece belongs to a known meeting.
      const who = this.meetingSpeakers?.wanted(meeting) ? this.meetingSpeakers : null;
      let timer;
      const res = await Promise.race([
        this._request('POST', '/meeting/transcribe', { audio, rate, config: payload, ...(who ? { speakers: true } : null) }),
        new Promise((resolve) => { timer = setTimeout(() => resolve({ status: 504, data: { code: 'timeout' } }), MEETING_PIECE_TIMEOUT_MS); }),
      ]).finally(() => clearTimeout(timer));
      if (res.status !== 200 || !res.data?.ok) return { ok: false, code: clean(res.data?.code, 40) || 'meeting_failed' };
      // null when the piece came back whole (a cloud path, no models, nothing to label): the plain text stays.
      const said = who ? who.label({ meeting, lines: res.data.lines, speakers: res.data.speakers, model: res.data.model }) : null;
      return { ok: true, text: String(said?.text || res.data.text || '').slice(0, 20000), route: clean(res.data.route, 20), silent: Boolean(res.data.silent) };
    } catch (err) {
      return { ok: false, code: err?.code || 'engine_failed' };
    } finally {
      this._idleAfterVisual();
    }
  }

  /** The meeting is over: what was kept to tell its speakers apart is dropped (identity/meeting-speakers.js). Never throws. */
  meetingEnded(meeting) {
    try { return this.meetingSpeakers?.end(meeting) === true; } catch { return false; }
  }

  /**
   * The meeting's summary on the user's own brain: the tool-less visual drawer (kind "meeting"),
   * answered here instead of on the window. Resolves { ok, text } or { ok: false, code }. Never throws.
   */
  async meetingSummary({ system, prompt, timeoutMs = MEETING_SUMMARY_TIMEOUT_MS } = {}) {
    const run = `meeting-${crypto.randomBytes(6).toString('hex')}`;
    if (!WORK_ID.test(run)) return { ok: false, code: 'bad_request' };
    if (!this._meetingWaiters) this._meetingWaiters = new Map();
    let resolveDone;
    const done = new Promise((resolve) => { resolveDone = resolve; });
    // Before the run starts: the engine's first event may come before visualRun answers.
    this._meetingWaiters.set(run, { text: '', resolve: resolveDone });
    const started = await this.visualRun({ run, kind: 'meeting', system, prompt });
    if (!started.ok) {
      this._meetingWaiters.delete(run);
      return { ok: false, code: started.code || 'engine_failed' };
    }
    let timer;
    const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs); });
    const event = await Promise.race([done, timeout]);
    clearTimeout(timer);
    if (!event) {
      this._meetingWaiters.delete(run);
      void this.visualStop({ run });
      return { ok: false, code: 'timeout' };
    }
    if (event.status !== 'done') return { ok: false, code: event.error || event.status || 'failed' };
    return { ok: true, text: event.text.slice(0, 40000) };
  }
}

module.exports = { MeetingPart };
