'use strict';
// Written from docs/cleanroom/stores.md (clean-room, 24 Dec 2026).
//
// The notes memory as the rest of the app sees it: picks the signed-in account's folder, runs
// the one-time migration, hands the brain its memory rules, serves the Memory page, and watches
// the folder because the SDK writes notes there directly.

const notes = require('./store');
const migration = require('./migrate');
const prompt = require('./official');
const rules = require('./rules');
const path = require('path');
const fs = require('fs');
const { EventEmitter } = require('events');

const QUIET_PERIOD_MS = 300;
const UNAVAILABLE = 'Memory is not available.';
// A conversation database may share the folder; it changes every turn and is not a note.
const DATABASE_FILE = /^memory\.db(?:-journal|-shm|-wal)?$/i;
const why = (fault) => (fault && fault.message) || String(fault);

const memoryRootFor = (appData) => path.join(appData, 'Jarvis', 'Memory');

function notNews(changed) {
  const bits = String(changed || '').split(/[\\/]/).filter((b) => b.length > 0);
  if (!bits.length) return false;
  if (bits.some((b) => b[0] === '.')) return true;
  if (bits[0].toLowerCase() === 'backups') return true;
  return bits.length === 1 && DATABASE_FILE.test(bits[0]);
}

/**
 * The `legacy` option for the shipped app: where older versions kept memory, for the one-time
 * move into the notes folder (migrate.js). `memoryRoot` holds `<account>/memory.db`, `dataDir` is
 * the "Jarvis Data" folder with the old profile notes, `userDataDir` held memories.json.
 */
function legacySources({ memoryRoot, dataDir, userDataDir } = {}) {
  const dir = (value) => (typeof value === 'string' && value ? value : null);
  return {
    memoryRoot: dir(memoryRoot),
    bootstrapMemory: dir(dataDir) ? path.join(dataDir, 'MEMORY.md') : null,
    memoriesJson: dir(userDataDir) ? path.join(userDataDir, 'memories.json') : null,
  };
}

class FileMemoryService extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.rootDir = opts.rootDir;
    this.enabled = opts.enabled !== false;
    this._whoFn = typeof opts.ownerProvider === 'function' ? opts.ownerProvider : () => '';
    this._watching = opts.watch !== false;
    this._old = opts.legacy || {};
    this._opener = opts.openSqlite;
    this._clock = typeof opts.now === 'function' ? opts.now : Date.now;
    this._say = typeof opts.log === 'function' ? opts.log : () => {};
    this._open = null; // { account, store }
    this._watcher = null;
    this._debounce = null;
    this._runs = new Map(); // account → migration promise
  }

  _who() {
    try { return String(this._whoFn() || ''); } catch { return ''; }
  }

  current() {
    if (!this.enabled) return null;
    const account = this._who();
    if (!account) {
      this._stopWatching();
      return null;
    }
    if (this._open && this._open.account === account) return this._open.store;
    let store;
    try {
      store = new notes.FileMemory({ dir: path.join(this.rootDir, account), now: this._clock, log: this._say });
      store.ensure();
    } catch (fault) {
      this._say('error', `[FileMemory] folder was not created (${why(fault)})`);
      return null;
    }
    store.on('changed', (what) => this.emit('changed', Object.assign({}, what)));
    this._open = { account, store };
    this._stopWatching();
    this._startWatching(store.dir);
    return store;
  }

  _startWatching(folder) {
    if (!this._watching) return;
    const poke = () => {
      clearTimeout(this._debounce);
      this._debounce = setTimeout(() => {
        this._debounce = null;
        this.emit('changed', { op: 'external' });
      }, QUIET_PERIOD_MS);
      if (typeof this._debounce.unref === 'function') this._debounce.unref();
    };
    try {
      this._watcher = fs.watch(folder, { recursive: true, persistent: false }, (_kind, name) => {
        if (!notNews(name)) poke();
      });
      this._watcher.on('error', (fault) => {
        this._say('warn', `[FileMemory] folder watching stopped: ${why(fault)}`);
        this._stopWatching();
      });
    } catch (fault) {
      this._watcher = null;
      this._say('warn', `[FileMemory] folder watching did not start: ${why(fault)}`);
    }
  }

  _stopWatching() {
    if (this._debounce) clearTimeout(this._debounce);
    this._debounce = null;
    const w = this._watcher;
    this._watcher = null;
    if (w) {
      try { w.close(); } catch { /* gone already */ }
    }
  }

  _oldSources(account) {
    const old = this._old;
    let hermesHome = old.legacyHermesDir;
    if (typeof hermesHome === 'function') {
      try { hermesHome = hermesHome(); } catch { hermesHome = null; }
    }
    return {
      legacyDb: old.memoryRoot ? path.join(old.memoryRoot, account, 'memory.db') : null,
      legacyHermesDir: hermesHome ? path.join(hermesHome, 'memories') : null,
      bootstrapMemory: old.bootstrapMemory || null,
      memoriesJson: old.memoriesJson || null,
    };
  }

  ready() {
    const store = this.current();
    if (!store) return Promise.resolve(false);
    const account = this._open.account;
    const running = this._runs.get(account);
    if (running) return running;
    const settle = (result) => {
      if (result && result.retry) this._runs.delete(account);
      return Boolean(result && result.ok);
    };
    const failed = (fault) => {
      this._say('error', `[FileMemory] migration failed: ${why(fault)}`);
      this._runs.delete(account);
      return false;
    };
    const job = migration.runMigration({
      store,
      accountDir: store.dir,
      sources: this._oldSources(account),
      openSqlite: this._opener,
      now: this._clock(),
      log: this._say,
    }).then(settle, failed);
    this._runs.set(account, job);
    return job;
  }

  whenReady(ms = 4000) {
    let timer = null;
    const giveUp = new Promise((resolve) => { timer = setTimeout(resolve, ms, 'timeout'); });
    return Promise.race([this.ready(), giveUp]).finally(() => clearTimeout(timer));
  }

  _offReply() {
    const reason = this.enabled ? 'signed_out' : 'disabled';
    return { reason, enabled: false, ok: false };
  }

  status() {
    const store = this.current();
    if (!store) return this._offReply();
    const markerPath = path.join(store.dir, migration.MARKER_FILE);
    let migrated = false;
    try {
      const raw = fs.readFileSync(markerPath, 'utf8');
      migrated = Boolean((JSON.parse(raw) || {}).done);
    } catch { /* no marker yet */ }
    let notes = 0;
    let bytes = 0;
    try { ({ notes, bytes } = store.stats()); } catch { notes = 0; bytes = 0; }
    return { migrated, notes, bytes, dir: store.dir, enabled: true, ok: true };
  }

  async agentSetup() {
    if (!this.current()) return this._offReply();
    await this.whenReady();
    const store = this.current();
    if (!store) return this._offReply();
    try { store.ensureIndex(); } catch (fault) {
      this._say('warn', `[FileMemory] backfill did not run: ${why(fault)}`);
    }
    const dir = prompt.dirForPrompt(store.dir);
    return { rules: rules.buildAgentRules({ dir }), dir, notes: store.scan().length, enabled: true, ok: true };
  }

  list() {
    const store = this.current();
    return store
      ? { notes: store.list(), dir: store.dir, enabled: true, ok: true }
      : Object.assign(this._offReply(), { notes: [] });
  }

  read(where) {
    const store = this.current();
    return store ? store.read(where) : { ok: false, text: '' };
  }

  async save(where, text) {
    const store = this.current();
    if (!store) return { ok: false, text: UNAVAILABLE };
    return store.writeNote(where, text);
  }

  async remove(where) {
    const store = this.current();
    if (!store) return { ok: false, text: UNAVAILABLE };
    return store.deleteNote(where);
  }

  folder() {
    const store = this.current();
    return store ? store.dir : '';
  }

  close() {
    this._stopWatching();
  }
}

module.exports = { memoryRootFor, legacySources, FileMemoryService };
