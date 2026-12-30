'use strict';
// The engine asking the app: browser, memory, connectors, Chrome, phone, and approvals.
// Part of VoiceBetaManager (../voice-beta-manager.js): these methods are copied onto its prototype there,
// as if written in the class; `this` is the manager.

const crypto = require('crypto');
const { answerBody, parseAsk } = require('../approval-requests');
const turnStops = require('../turn-stops');
const {
  BUSY_MAX_MS,
  MEMORY_ABOUT_MAX,
  MEMORY_QUERY_MAX,
  MEMORY_RESULT_MAX,
  MEMORY_TEXT_MAX,
  RUN_CHAT,
  clean,
  pickMemory,
} = require('./shared');

/** Intelligence plan I1: how long after a memory change the brain is told (several changes become one note). A first value. */
const MEMORY_CARD_WAIT_MS = 1500;

// Where the engine takes the result of each kind of call: a call of a stopped turn is answered there.
const STOPPED_ROUTES = Object.freeze({
  board: '/board/result', browser: '/browser/result', chrome: '/chrome/result', connector: '/connector/result',
  memory: '/memory/result', notes: '/notes/result', workspace: '/workspace/result',
});
const { STOPPED_TEXT } = turnStops;

class BridgesPart {
  // ── Browser (Wave E2): the engine asks, web-agent.js acts, the result goes back ──

  /**
   * Engine event `{"event":"browser","id","action","args"}`: run it in the web agent and POST the
   * result to `/browser/result`. Page content is passed through as data; the engine wraps it as
   * untrusted before the brain sees it. Never throws.
   */
  async _onBrowser(message) {
    const id = String(message.id || '');
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return;
    let result;
    if (!this._webAgent) {
      result = { ok: false, code: 'unavailable', message: 'The browser is not available in this app.' };
    } else {
      try {
        const args = message.args && typeof message.args === 'object' && !Array.isArray(message.args) ? message.args : {};
        result = await this._webAgent.run(String(message.action || ''), args);
      } catch (err) {
        result = { ok: false, code: 'browser_failed', message: String(err?.message || err).slice(0, 300) };
      }
    }
    try {
      await this._request('POST', '/browser/result', { id, result });
    } catch { /* engine gone: its pending call ends on its own timeout */ }
  }

  // ── Workspaces, the Jarvis Browser and the map (Phase F): the engine asks, engine-bridge.js acts ──

  /**
   * Engine event `{"event":"workspace","id","action":"<area>.<verb>","args"}` (jarvis_voice/workspaces.py,
   * browser_ui.py, geomap.py): run it through services/workspaces/engine-bridge.js (the Workspace Controller,
   * the Jarvis Browser's automation, the geo service) and POST the result to `/workspace/result`. Page and
   * provider text is passed through as data; the engine wraps it as untrusted. Never throws.
   */
  async _onWorkspace(message) {
    const id = String(message.id || '');
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return;
    let result;
    if (!this._workspaceBridge) {
      result = { ok: false, code: 'unavailable', message: 'Workspaces are not available in this app.' };
    } else {
      try {
        const args = message.args && typeof message.args === 'object' && !Array.isArray(message.args) ? message.args : {};
        result = await this._workspaceBridge.run(String(message.action || '').slice(0, 60), args);
      } catch (err) {
        result = { ok: false, code: 'failed', message: String(err?.message || err).slice(0, 300) };
      }
    }
    try {
      await this._request('POST', '/workspace/result', { id, result });
    } catch { /* engine gone: its pending call ends on its own timeout */ }
  }

  // ── Memory for the work desk: the engine asks, memory/service.js acts, the result goes back ──

  /**
   * Engine event `{"event":"memory","id","action","args"}` (jarvis_voice/app_memory.py): run it on the
   * memory store and POST the result to `/memory/result`. Only remember / recall / forget; fields are
   * checked and capped here. Never throws.
   */
  async _onMemory(message) {
    const id = String(message.id || '');
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return;
    let result;
    try {
      result = await this._runMemory(String(message.action || ''), message.args);
    } catch (err) {
      result = { ok: false, code: 'memory_failed', message: String(err?.message || err).slice(0, 300) };
    }
    try {
      await this._request('POST', '/memory/result', { id, result });
    } catch { /* engine gone: its pending call ends on its own timeout */ }
  }

  async _runMemory(action, rawArgs) {
    // People, each person's own memory (identity/memory-scope.js): the store is the one of the person
    // at the screen; with nobody known there the tool answers one plain sentence and uses no memory.
    // The rest of this method then runs unchanged on that store.
    if (!this._memoryRouted && this._memoryScope?.active?.()) {
      let mine = null;
      try { mine = this._memoryScope.workMemory(); } catch { mine = null; }
      if (!mine || mine.ok !== true || !mine.store) return { ok: false, code: clean(mine?.code, 40) || 'unavailable', message: clean(mine?.message, 300) || 'Memory is not available right now.' };
      return this._runMemory.call(Object.create(this, { _memory: { value: mine.store }, _memoryRouted: { value: true } }), action, rawArgs);
    }
    if (!this._memory) return { ok: false, code: 'unavailable', message: 'Memory is not available in this app.' };
    const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {};
    const line = (value) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '');
    if (action === 'remember') {
      const text = line(args.text);
      if (!text) return { ok: false, code: 'empty', message: 'Nothing to remember.' };
      if (text.length > MEMORY_TEXT_MAX) {
        return { ok: false, code: 'too_long', message: `Not saved: one memory holds at most ${MEMORY_TEXT_MAX} characters. Save it as two or more memories.` };
      }
      const about = line(args.about).slice(0, MEMORY_ABOUT_MAX);
      // Same provenance as the New lane's remember tool (renderer tools/remember.ts): source 'voice', no
      // session key, so the store marks it as written by the assistant. sourceRef names the work desk.
      const out = await this._memory.remember({ text, source: 'voice', sourceRef: 'remember:work', ...(about ? { about } : null) });
      return pickMemory(out, ['message', 'duplicate']);
    }
    if (action === 'recall' || action === 'forget') {
      const query = line(args.query).slice(0, MEMORY_QUERY_MAX);
      if (!query) return { ok: false, code: 'empty', message: 'Say what to look for.' };
      if (action === 'forget') {
        if (typeof this._memory.forgetByQuery !== 'function') return { ok: false, code: 'unavailable', message: 'Forgetting is not available.' };
        return pickMemory(await this._memory.forgetByQuery({ query, mind: 'voice' }), ['message']);
      }
      const recall = typeof this._memory.recallHybrid === 'function' ? 'recallHybrid' : typeof this._memory.recall === 'function' ? 'recall' : '';
      if (!recall) return { ok: false, code: 'unavailable', message: 'Memory search is not available.' };
      const out = await this._memory[recall]({ query, mind: 'voice' });
      if (!out || out.ok === false) return { ok: false, code: out && out.enabled === false ? 'off' : 'memory_failed', message: 'Memory is off or could not be searched.' };
      return { ok: true, status: clean(out.status, 20), text: String(out.text || '').slice(0, MEMORY_RESULT_MAX) };
    }
    return { ok: false, code: 'bad_action', message: 'Unknown memory action.' };
  }

  // ── Intelligence plan I1: the memory state card for the conversation brain (off by default) ──

  /**
   * The card a conversation starts with ('' = none): the memory store's own state card
   * (memory/service.js `brainCard`: pinned items, what is known, open promises, the last talk),
   * only while its switch on the Memory page is on. Never while People is on (`_cardWithheld`).
   */
  _memoryCard(agent) {
    this._card = null;
    if (!this._memory || typeof this._memory.brainCard !== 'function') return '';
    if (this._cardWithheld()) return '';
    const chat = typeof agent?.chat === 'string' && RUN_CHAT.test(agent.chat.trim()) ? agent.chat.trim() : '';
    let card = null;
    try {
      card = this._memory.brainCard(chat ? { channel: 'voice', sessionId: chat } : {});
    } catch (err) {
      console.warn('[VoiceBeta] memory card not ready:', err?.message || err);
      return '';
    }
    // On, with nothing to show yet: what is saved during this conversation is still told to the brain.
    if (card && card.ok !== true && card.reason === 'empty') this._card = { text: '', chat };
    if (!card || card.ok !== true || typeof card.text !== 'string') return '';
    this._card = { text: card.text, keys: card.keys || {}, chat };
    return card.text;
  }

  /**
   * People is on: no card and no note of a change, for anybody. The card sits in the conversation's
   * prompt for whoever speaks next, and the speaker can change inside a conversation.
   *   - each person has their own memory: it would be one person's card in front of another;
   *   - one memory: it is the Owner's, and `own_memory` is refused to everyone else (identity
   *     policy.js, decision D7), so a guest or family member must not be answered from it either.
   * Memory then comes only through the tools, which People checks at every call. A stage that
   * cannot be read counts as on.
   */
  _cardWithheld() {
    if (this._memoryScope?.active?.()) return true;
    if (typeof this.identityStartStage !== 'function') return false;
    try { return this.identityStartStage() !== 'off'; } catch { return true; }
  }

  /** The memory store changed (its 'changed' event): with a card in use, the brain is told after a short wait. */
  _memoryCardChanged(info) {
    if (!this._card || !this.child || this.state !== 'ready') return;
    if (!info || !['memories', 'intentions', 'settings'].includes(info.kind)) return;
    if (this._cardTimer) return;
    this._cardTimer = setTimeout(() => {
      this._cardTimer = null;
      void this._pushMemoryCard();
    }, MEMORY_CARD_WAIT_MS);
    if (typeof this._cardTimer.unref === 'function') this._cardTimer.unref();
  }

  /**
   * What changed on the card since the brain last got it goes to the engine (POST /beta/memory-note),
   * which adds it to their next line as reference data. Only the changed lines, never the whole card
   * again. Not delivered (no conversation, a brain without this): the same change is tried with the next one.
   */
  async _pushMemoryCard() {
    const had = this._card;
    if (!had || !this.child || this.state !== 'ready') return { ok: false, sent: false };
    if (this._cardWithheld()) { this._card = null; return { ok: false, sent: false }; }
    let card = null;
    try { card = this._memory.brainCard(had.chat ? { channel: 'voice', sessionId: had.chat } : {}); } catch { return { ok: false, sent: false }; }
    // Switched off (or memory went away) during the conversation: nothing more is sent.
    if (!card || (card.ok !== true && card.reason !== 'empty')) { this._card = null; return { ok: false, sent: false }; }
    const text = card.ok === true ? String(card.text || '') : '';
    const keys = card.ok === true && card.keys ? card.keys : {};
    const note = require('../memory/context').cardChanges(had, { text, keys });
    if (!note) return { ok: true, sent: false };
    try { require('../injection-scan').scanAndLog('memory_load', note); } catch { /* log only */ }
    try {
      const res = await this._request('POST', '/beta/memory-note', { text: note });
      const sent = res.status === 200 && res.data?.delivered === true;
      if (sent && this._card === had) this._card = { ...had, text, keys };
      return { ok: res.status === 200, sent };
    } catch {
      return { ok: false, sent: false }; // engine gone: the next conversation starts with a fresh card
    }
  }

  /**
   * The switched-on, tested connectors with their tool lists (no secrets, no command lines). Nothing
   * while locked or signed out (the service checks) or when there are none: the field is left out.
   */
  _connectorsPayload() {
    if (!this.connectors) return null;
    try {
      const list = this.connectors.forEngine();
      return Array.isArray(list) && list.length > 0 ? list : null;
    } catch (err) {
      console.warn('[VoiceBeta] connectors not ready:', err?.message || err);
      return null;
    }
  }

  // ── The user's own notes folder (plan R19, services/notes-folder.js) ──

  /** `{ enabled, folder, readOnly, writeFolder }` while the notes folder is on and usable; null otherwise. */
  _notesPayload() {
    if (!this.notesFolder) return null;
    try {
      const notes = this.notesFolder.forEngine();
      return notes && notes.enabled === true && typeof notes.folder === 'string' && notes.folder ? notes : null;
    } catch (err) {
      console.warn('[VoiceBeta] notes folder not ready:', err?.message || err);
      return null;
    }
  }

  /**
   * Local-only mode: note text may go only to a local brain. True while the mode is off, or while the
   * brain is the user's own Ollama on this PC or the local network (the same rule the mode applies).
   */
  _notesBrainLocal() {
    const localOnly = require('../local-only');
    if (!localOnly.enabled()) return true;
    try {
      const config = this._read();
      return this._mode(config) === 'custom' && this._provider(config) === 'ollama' && Boolean(config.ollamaUrl) && !localOnly.refuses(config.ollamaUrl);
    } catch {
      return false;
    }
  }

  /**
   * Push the notes setting to a running engine (POST /notes/config): turning the feature off, removing
   * or changing the folder, and the lock reach a conversation that is already open, not only the next
   * one. `notes: null` switches the engine's notes tools and guards off at once. `owner` (People on):
   * `{ voice, typed }`, whether the Owner is the one on each channel; null while People is off. Never throws.
   */
  async pushNotes() {
    if (!this.child || !this.port) return { ok: false, code: 'engine_stopped' };
    try {
      let owner = null;
      try { owner = this.notesFolder?.ownerState?.() ?? null; } catch { owner = { voice: false, typed: false }; }
      const res = await this._request('POST', '/notes/config', { notes: this._notesPayload(), owner });
      return res?.status === 200 && res.data?.ok ? { ok: true } : { ok: false, code: String(res?.data?.code || 'notes_config_failed').slice(0, 40) };
    } catch (err) {
      return { ok: false, code: err?.code || 'engine_unreachable' };
    }
  }

  /**
   * Engine event `{"event":"notes","id","action","args"}`, answered with POST /notes/result:
   *
   *   search  {query, limit?, channel?}  search the notes folder through the document index code
   *           (notes-folder.js search). Each passage names its note (`note`) and says whether it was
   *           clipped from the web (`web`), for the engine's taint marks.
   *   write   {path, channel?}  may the engine's notes_write write this file now? notes-folder.js
   *           canWrite: on, unlocked, the Owner's turn (People on), inside the write folder and never
   *           in a read-only folder. The engine writes only after `{ ok: true }`.
   *
   * `channel` is the turn's: 'typed' is checked against the person at the screen, anything else
   * against the voice. Only the Owner's turns (People on), never while locked, and in Local-only
   * mode only for a local brain. Never throws; the query and the path are never logged.
   */
  async _onNotes(message) {
    const id = String(message.id || '');
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return;
    const action = String(message.action || '');
    let result;
    if (!this.notesFolder) {
      result = { ok: false, code: 'unavailable', message: 'The notes folder is not available in this app.' };
    } else if (action !== 'search' && action !== 'write') {
      result = { ok: false, code: 'bad_action', message: 'Unknown notes action.' };
    } else if (!this._notesBrainLocal()) {
      result = { ok: false, code: 'local_only', message: 'Local-only mode is on and the brain is not local, so the notes were not read.' };
    } else {
      try {
        const args = message.args && typeof message.args === 'object' && !Array.isArray(message.args) ? message.args : {};
        const channel = args.channel === 'typed' ? 'typed' : 'voice';
        if (action === 'write') {
          const target = typeof args.path === 'string' ? args.path.slice(0, 1024) : '';
          const allowed = typeof this.notesFolder.canWrite === 'function' ? this.notesFolder.canWrite(target, { channel }) : { ok: false, code: 'unavailable' };
          result = allowed && allowed.ok === true ? { ok: true } : { ok: false, code: String(allowed?.code || 'refused').slice(0, 40) };
        } else {
          const query = typeof args.query === 'string' ? args.query.slice(0, 500) : '';
          const limit = Number.isFinite(Number(args.limit)) ? Number(args.limit) : undefined;
          result = await this.notesFolder.search(query, limit, { channel });
        }
      } catch (err) {
        result = { ok: false, code: 'notes_failed', message: String(err?.message || err).slice(0, 300) };
      }
    }
    try {
      await this._request('POST', '/notes/result', { id, result });
    } catch { /* engine gone: its pending call ends on its own timeout */ }
  }

  // â”€â”€ Self-awareness (docs/SELF_AWARENESS_PLAN.md, services/self): read-only questions â”€â”€

  /** The master switch is on. False when the service is missing or cannot say. */
  _selfOn() {
    try { return Boolean(this.selfAwareness && this.selfAwareness.enabled() === true); } catch { return false; }
  }

  /**
   * Tell a running engine that the switch changed (POST /self/config), so a conversation that is
   * already open stops (or starts) answering its self tools at once. Never throws.
   */
  async pushSelf() {
    if (!this.child || !this.port) return { ok: false, code: 'engine_stopped' };
    try {
      const res = await this._request('POST', '/self/config', { on: this._selfOn() });
      return res?.status === 200 && res.data?.ok ? { ok: true } : { ok: false, code: String(res?.data?.code || 'self_config_failed').slice(0, 40) };
    } catch (err) {
      return { ok: false, code: err?.code || 'engine_unreachable' };
    }
  }

  /**
   * Engine event `{"event":"self","id","action","args"}` (jarvis_voice/self_state.py), answered with
   * POST /self/result:
   *
   *   state  {part, channel, engine?}  one part of the self-state (identity, environment, capabilities,
   *          memory, behaviour, goals) or "all". `engine` is the engine's own capability list, kept
   *          as one source of the capability registry.
   *   work   {channel}                 what is being worked on, what is unfinished, what stops it
   *
   * Read-only: services/self reads, and nothing here runs a command or changes a setting. `channel`
   * is the turn's: 'typed' is checked against the person at the screen, anything else against the
   * voice (People on: the Owner and Admins only). Never throws; the answer is never logged.
   */
  async _onSelf(message) {
    const id = String(message.id || '');
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return;
    const action = String(message.action || '');
    let result;
    if (!this.selfAwareness) {
      result = { at: Date.now(), ok: false, reason: 'off' };
    } else if (action !== 'state' && action !== 'work') {
      result = { at: Date.now(), ok: false, reason: 'error' };
    } else {
      try {
        const args = message.args && typeof message.args === 'object' && !Array.isArray(message.args) ? message.args : {};
        result = await this.selfAwareness.forEngine(action, args);
      } catch (err) {
        console.warn('[VoiceBeta] self:', err?.code || err?.name || 'failed');
        result = { at: Date.now(), ok: false, reason: 'error' };
      }
    }
    try {
      await this._request('POST', '/self/result', { id, result });
    } catch { /* engine gone: its pending call ends on its own timeout */ }
  }

  /**
   * Engine event `{"event":"connector","id","connector","tool","args"}` (jarvis_voice/connectors.py, B1):
   * run the call in the connectors service (it checks the lock, that the connector is on and the tool
   * known, shows the privacy flag, cuts the answer) and POST the result to `/connector/result`. The
   * engine already asked the user per the connector's permission. Never throws; args are never logged.
   */
  async _onConnector(message) {
    const id = String(message.id || '');
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return;
    let result;
    if (!this.connectors) {
      result = { ok: false, code: 'unavailable', text: 'Connectors are not available in this app.' };
    } else {
      try {
        const args = message.args && typeof message.args === 'object' && !Array.isArray(message.args) ? message.args : {};
        result = await this.connectors.call(String(message.connector || '').slice(0, 16), String(message.tool || '').slice(0, 64), args);
      } catch (err) {
        result = { ok: false, code: 'connector_failed', text: String(err?.message || err).slice(0, 300) };
      }
    }
    try {
      await this._request('POST', '/connector/result', { id, result });
    } catch { /* engine gone: its pending call ends on its own timeout */ }
  }

  /**
   * Engine event `{"event":"chrome","id","action","args"}` (jarvis_voice/chrome.py, B9): run it in Chrome
   * control (chrome-control.js asks the user, redacts, checks the allowlist) and POST the result to
   * `/chrome/result`. Never throws.
   */
  async _onChrome(message) {
    const id = String(message.id || '');
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return;
    let result;
    if (!this._chrome) {
      result = { ok: false, code: 'unavailable', message: 'Chrome control is not available in this app.' };
    } else {
      try {
        const args = message.args && typeof message.args === 'object' && !Array.isArray(message.args) ? message.args : {};
        result = await this._chrome.run(String(message.action || ''), args);
      } catch (err) {
        result = { ok: false, code: 'chrome_failed', message: String(err?.message || err).slice(0, 300) };
      }
    }
    try {
      await this._request('POST', '/chrome/result', { id, result });
    } catch { /* engine gone: its pending call ends on its own timeout */ }
  }

  /**
   * Engine event `{"event":"board","id","action":"list"|"read"|"set","args"}` (docs/ARDUINO_SENSORS_PLAN.md
   * A3): run it on the boards service (boards/service.js checks Off, the lock, the board's hello, the
   * pins the user allowed, and asks on the approval banner before any pin write) and POST the result
   * to `/board/result`. `args.origin` (spoken | typed | scheduled) only goes to the rule table's
   * log-only note. Never throws; nothing from the board is logged here.
   */
  async _onBoard(message) {
    const id = String(message.id || '');
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return;
    const action = String(message.action || '');
    let result;
    if (!this._boards) {
      result = { ok: false, code: 'unavailable' };
    } else if (action !== 'list' && action !== 'read' && action !== 'set') {
      result = { ok: false, code: 'bad_action' };
    } else {
      try {
        const args = message.args && typeof message.args === 'object' && !Array.isArray(message.args) ? message.args : {};
        const origin = typeof args.origin === 'string' ? args.origin.slice(0, 20) : '';
        result = await this._boards.run(action, args, { origin });
      } catch {
        result = { ok: false, code: 'failed' };
      }
    }
    try {
      await this._request('POST', '/board/result', { id, result });
    } catch { /* engine gone: its pending call ends on its own timeout */ }
  }

  _closeBrowser(reason) {
    try { this._webAgent?.close(reason); } catch { /* ignore */ }
  }

  /**
   * Engine ka "run" (ek kaam wale turn ka hisaab, New ya work desk) — saaf kar ke
   * `recordRun` ko. Sirf fehrist wali qeemat aur ginti; raasta (Cloud / apni key)
   * isi waqt ki settings se. Kuch bhi ghalat ho to chup chaap gira do — ye kabhi
   * throw nahi karta, na engine ke stdout ko rokta hai.
   */
  _phoneOn() {
    try { return Boolean(this._sendToPhone && this._phoneReady()); } catch { return false; }
  }

  _onPhone(message) {
    const text = typeof message.text === 'string' ? message.text.slice(0, 300) : '';
    if (!text || !this._sendToPhone) return;
    Promise.resolve(this._sendToPhone(text))
      .then((result) => console.log('[VoiceBeta] phone:', result?.ok ? `sent (${result.sent})` : result?.code || 'not sent'))
      .catch((err) => console.warn('[VoiceBeta] phone:', err?.message || err));
  }

  _onApprove(message) {
    const ask = this._approvals.add(message);
    if (!ask) return;
    const win = this.mainWindow;
    if (!win || win.isDestroyed()) {
      this.answerApproval({ id: ask.id, approved: false }).catch(() => {});
      return;
    }
    console.log('[VoiceBeta] approval asked');
    // Whose question it is, so a stop of that turn can take it off the banner (the engine answers it no itself).
    const turn = turnStops.turnOf(message.turn);
    if (turn) {
      if (!this._askTurns) this._askTurns = new Map();
      this._askTurns.set(ask.id, turn);
      while (this._askTurns.size > 64) this._askTurns.delete(this._askTurns.keys().next().value);
    }
    // QA-SEC-08: an Approve from the page counts only after a real click or key press (approval-gesture.js).
    try { require('../approval-gesture').shared.noteShown(ask.id); } catch { /* the page's Approve is then refused: safe */ }
    win.webContents.send('voice-beta:approve', ask);
    this._tellApproval('open', ask);
    try { if (!win.isFocused()) win.flashFrame(true); } catch { /* cosmetic */ }
  }

  /** The cockpit link shows the same questions (it can only say No; services/cockpit-link). */
  _tellApproval(kind, ask) {
    try { this.onApproval?.(kind, ask); } catch { /* the link is optional */ }
  }

  /** Tell the banner to close (answered elsewhere, timed out or engine gone). null = all. */
  _sendApprovalClosed(id) {
    const win = this.mainWindow;
    if (win && !win.isDestroyed()) win.webContents.send('voice-beta:approve-closed', { id });
    this._tellApproval('close', { id });
  }

  /**
   * A question from the app itself (mail-calendar: an email to send, an event to add) on the same
   * banner. Answered here in main: never forwarded to the engine, and no brain can answer it.
   * Resolves true only for Approve in time; no window, a timeout, an engine stop or anything else is no.
   */
  askUser({ summary, detail = '', timeoutSecs = 120 } = {}) {
    if (!this._localAsks) this._localAsks = new Map();
    const ask = parseAsk({ id: crypto.randomBytes(16).toString('hex'), summary, detail, timeout: timeoutSecs });
    const win = this.mainWindow;
    if (!ask || !win || win.isDestroyed()) return Promise.resolve(false);
    // Who asks: the turn of the engine call being answered here, or a page (a tool the page runs).
    const owner = turnStops.currentTurn() || turnStops.PAGE;
    // The user stopped that turn: the question is not asked and its answer is no (R3-AI-8).
    if (this._turns().ownerStopped(owner)) {
      console.log('[VoiceBeta] app approval not asked: its turn was stopped');
      return Promise.resolve(false);
    }
    return new Promise((resolve) => {
      const settle = (approved) => {
        if (!this._localAsks.delete(ask.id)) return;
        clearTimeout(timer);
        try { require('../approval-gesture').shared.forget(ask.id); } catch { /* nothing shown */ }
        this._sendApprovalClosed(ask.id);
        resolve(approved === true);
      };
      settle.owner = owner;
      const timer = setTimeout(() => settle(false), ask.timeoutSecs * 1000 + 2000);
      timer.unref?.();
      this._localAsks.set(ask.id, settle);
      console.log('[VoiceBeta] app approval asked');
      try { require('../approval-gesture').shared.noteShown(ask.id); } catch { /* the page's Approve is then refused: safe */ }
      win.webContents.send('voice-beta:approve', ask);
      this._tellApproval('open', ask);
      try { if (!win.isFocused()) win.flashFrame(true); } catch { /* cosmetic */ }
    });
  }

  // ── An ordinary Stop (R3-AI-8): the stopped turn's questions and calls, nobody else's ──

  _turns() {
    if (!this._turnStops) this._turnStops = turnStops.createTurnStops();
    return this._turnStops;
  }

  /** Answers no to every open app question `owner` asked (a turn id, or the page). Returns how many. */
  _declineAsksOf(owner) {
    let declined = 0;
    for (const settle of this._localAsks ? Array.from(this._localAsks.values()) : []) {
      if (settle.owner !== owner) continue;
      declined += 1;
      try { settle(false); } catch { /* the others still get their answer */ }
    }
    return declined;
  }

  /**
   * Engine event `{"event":"turn","state":"stopped","id"}` (agent.py `interrupt`): the user stopped that
   * turn. Its open app questions are answered no, the engine's own questions of that turn (which the
   * engine answered no itself) leave the banner, and its calls that arrive from now on are not started.
   */
  _onTurn(message) {
    if (!message || message.state !== 'stopped') return;
    const turn = turnStops.turnOf(message.id);
    if (!turn || !this._turns().stop(turn)) return;
    const declined = this._declineAsksOf(turn);
    let closed = 0;
    for (const [id, asker] of this._askTurns ? Array.from(this._askTurns) : []) {
      if (asker !== turn) continue;
      this._askTurns.delete(id);
      if (!this._approvals.take(id)) continue;
      closed += 1;
      try { require('../approval-gesture').shared.forget(id); } catch { /* nothing shown */ }
      this._sendApprovalClosed(id);
    }
    if (declined || closed) console.log(`[VoiceBeta] stop: ${declined} app question(s) answered no, ${closed} engine question(s) closed`);
  }

  /**
   * The page's Stop, for the tools the page itself runs for the conversation (`voice-beta:turn-stop`).
   * `stop`: the page's open app questions are answered no, and until `settled` (the stopped calls came
   * back; at most turn-stops.js PAGE_STOP_MAX_MS) a question from a page is answered no without a
   * banner. Questions asked through an engine call belong to their own turn and are left alone.
   */
  stopPageTurn({ phase } = {}) {
    if (phase === 'settled') {
      this._turns().pageSettled();
      return { ok: true, declined: 0 };
    }
    this._turns().stopPage();
    return { ok: true, declined: this._declineAsksOf(turnStops.PAGE) };
  }

  /**
   * An engine event that asks the app to do something, run as part of the turn that sent it, so a
   * question asked on the way knows its turn. A call of a turn the user stopped is not started: the
   * engine gets "stopped" as its result (the routes that take one).
   */
  _bridgeEvent(kind, method, message) {
    const turn = turnStops.turnOf(message && message.turn);
    const route = STOPPED_ROUTES[kind];
    if (turn && route && this._turns().isStopped(turn)) {
      const id = String(message.id || '');
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return undefined;
      console.log(`[VoiceBeta] ${kind} call not started: its turn was stopped`);
      return this._request('POST', route, { id, result: { ok: false, code: 'stopped', message: STOPPED_TEXT, text: STOPPED_TEXT } }).catch(() => {});
    }
    return turnStops.inTurn(turn, () => this[method](message), this._turns());
  }

  /**
   * Milliseconds since the engine's screen hands last made input (GET /beta/input-age); null when
   * nothing can have made any: no engine process, or its hands never used. Throws when a running
   * engine gives no usable answer, and the caller then refuses the Approve (approval-gesture.js).
   */
  async syntheticInputAge() {
    if (!this.child || !this.port) return null;
    const res = await this._request('GET', '/beta/input-age');
    const age = res.data?.age_ms;
    if (res.status === 200 && res.data?.ok === true && age === null) return null;
    if (res.status !== 200 || typeof age !== 'number' || !Number.isFinite(age) || age < 0) throw new Error('engine gave no input age');
    return age;
  }

  /** The user's answer from the banner: forwarded only for an id the engine itself asked about. */
  async answerApproval(args = {}) {
    const body = answerBody(args);
    const local = this._localAsks?.get(body.id);
    if (local) {
      try { this.mainWindow?.flashFrame?.(false); } catch { /* cosmetic */ }
      local(body.approved);
      return { ok: true, delivered: true };
    }
    if (!this._approvals.take(body.id)) return { ok: false, code: 'unknown_approval' };
    this._sendApprovalClosed(body.id);
    try { this.mainWindow?.flashFrame?.(false); } catch { /* cosmetic */ }
    try {
      const res = await this._request('POST', '/beta/approve', body);
      return { ok: res.status === 200, delivered: Boolean(res.data?.delivered) };
    } catch (err) {
      return { ok: false, code: err?.code || 'engine_unreachable' };
    }
  }

  /**
   * Beta khula: engine uthao, settings do. Jawab mein wo pata jis par renderer
   * WebRTC ka offer bhejta hai.
   */
  /**
   * The user started talking or typing: the memory store's look back after a task (plan D4), if one
   * is running, stops now and waits for quiet again. The digest already waits on _memoryBusy.
   */
  _memoryUserActive() {
    try { this._memory?.userActive?.(); } catch { /* memory is optional */ }
  }

  /**
   * While a conversation is open the memory store's digest and indexer wait, so a background model
   * call never competes with the turn the user is waiting for (NEXT_LEVEL_PLAN F1). A call that is
   * never hung up (the window crashed) does not hold them off for good: after BUSY_MAX_MS it lets go.
   */
  _memoryBusy(on) {
    if (this._busyTimer) { clearTimeout(this._busyTimer); this._busyTimer = null; }
    try { this._memory?.setBusy?.(on); } catch { /* memory is optional */ }
    if (on) {
      this._busyTimer = setTimeout(() => { this._busyTimer = null; try { this._memory?.setBusy?.(false); } catch { /* */ } }, BUSY_MAX_MS);
      if (typeof this._busyTimer.unref === 'function') this._busyTimer.unref();
    }
  }
}

module.exports = { BridgesPart };
