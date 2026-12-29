'use strict';
// Written from docs/cleanroom/voice-beta.md section 4 (clean-room, 24 Dec 2026).
//
// Files on disk for conversations: chat-box files with no place of their own (a pasted picture)
// are staged under the profile so the brain can open them by path, and a deleted chat's agent
// notebook is removed. Mixed into VoiceBetaManager (../voice-beta-manager.js): `this` is the manager.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { writeAtomic } = require('../atomic-write');
const vb = require('./shared');

// Which notebooks the engine opened for which chat (event `notebook`), so deleting the chat can
// delete them too. Holds chat ids and notebook UUIDs only.
const NOTEBOOK_INDEX = 'chat-notebooks.json';
const MAX_INDEXED_CHATS = 500;
const MAX_NOTEBOOKS_PER_CHAT = 20;

const chatKey = (id) => {
  const key = typeof id === 'number' && Number.isFinite(id) ? String(id) : typeof id === 'string' ? id.trim() : '';
  return vb.RUN_CHAT.test(key) ? key : '';
};

function decodeData(data) {
  let text = typeof data === 'string' ? data : '';
  if (text.startsWith('data:')) {
    const comma = text.indexOf(',');
    text = comma >= 0 ? text.slice(comma + 1) : '';
  }
  return Buffer.from(text, 'base64');
}

/** `name.ext`, `name (2).ext`, ... for names already used in this folder (any case). */
function uniqueName(name, taken) {
  const ext = path.extname(name);
  const stem = ext ? name.slice(0, -ext.length) : name;
  let candidate = name;
  for (let n = 2; taken.has(candidate.toLowerCase()); n += 1) candidate = `${stem} (${n})${ext}`;
  taken.add(candidate.toLowerCase());
  return candidate;
}

class FilesPart {
  _agentProjectsDir() {
    return path.join(this.userDataDir, 'voice-beta-agent', 'projects');
  }

  /** Deletes one agent notebook (every project's `<id>.jsonl` and `<id>` folder). */
  forgetSession({ id } = {}) {
    const session = String(id ?? '').trim().toLowerCase();
    if (!vb.SESSION_ID.test(session)) return { ok: false, code: 'bad_session' };
    const root = this._agentProjectsDir();
    let projects = [];
    try {
      projects = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
    } catch {
      return { ok: true, removed: 0 };
    }
    let removed = 0;
    for (const project of projects) {
      for (const entry of [`${session}.jsonl`, session]) {
        const target = path.join(root, project, entry);
        if (!fs.existsSync(target)) continue;
        try {
          fs.rmSync(target, { recursive: true, force: true });
          removed += 1;
        } catch (err) {
          console.warn('[VoiceBeta] a chat notebook could not be removed:', err?.code || 'error');
        }
      }
    }
    return { ok: true, removed };
  }

  // ── chat ↔ notebook index ───────────────────────────────────────────────

  _notebookIndexPath() {
    return path.join(this.userDataDir, 'voice-beta-agent', NOTEBOOK_INDEX);
  }

  _readNotebookIndex() {
    try {
      const raw = JSON.parse(fs.readFileSync(this._notebookIndexPath(), 'utf8'));
      return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    } catch {
      return {};
    }
  }

  _writeNotebookIndex(index) {
    try {
      fs.mkdirSync(path.dirname(this._notebookIndexPath()), { recursive: true });
      require('../set-aside').setAsideUnlessJson(this._notebookIndexPath(), { label: 'VoiceBeta' });
      writeAtomic(this._notebookIndexPath(), JSON.stringify(index));
      return true;
    } catch (err) {
      console.warn('[VoiceBeta] the chat notebook list was not saved:', err?.code || 'error');
      return false;
    }
  }

  /** Engine event `notebook`: the brain opened (or resumed) the notebook `id` for the current chat. */
  _onNotebook(message) {
    const id = String(message?.id ?? '').trim().toLowerCase();
    const chat = chatKey(this._session && this._session.chat);
    if (!vb.SESSION_ID.test(id) || !chat) return;
    const index = this._readNotebookIndex();
    const list = Array.isArray(index[chat]) ? index[chat].filter((x) => vb.SESSION_ID.test(String(x))) : [];
    if (list.includes(id)) return;
    list.push(id);
    delete index[chat];
    index[chat] = list.slice(-MAX_NOTEBOOKS_PER_CHAT);
    const chats = Object.keys(index);
    for (const old of chats.slice(0, Math.max(0, chats.length - MAX_INDEXED_CHATS))) delete index[old];
    this._writeNotebookIndex(index);
  }

  /** Deletes the notebooks of chats that were in `before` and are not in `after` (chat deletion). */
  forgetDeletedChats(before, after) {
    if (!Array.isArray(before) || !Array.isArray(after)) return { ok: false, code: 'bad_chats', removed: 0 };
    const ids = (list) => new Set(list.map((c) => chatKey(c && typeof c === 'object' ? c.id : null)).filter(Boolean));
    const kept = ids(after);
    const gone = [...ids(before)].filter((id) => !kept.has(id));
    if (gone.length === 0) return { ok: true, removed: 0 };
    const index = this._readNotebookIndex();
    let removed = 0;
    let changed = false;
    for (const chat of gone) {
      if (!Object.prototype.hasOwnProperty.call(index, chat)) continue;
      for (const id of Array.isArray(index[chat]) ? index[chat] : []) {
        const answer = this.forgetSession({ id });
        if (answer.ok) removed += answer.removed;
      }
      delete index[chat];
      changed = true;
    }
    if (changed) this._writeNotebookIndex(index);
    if (removed > 0) console.log(`[VoiceBeta] deleted chats: ${removed} notebook item(s) removed`);
    return { ok: true, removed };
  }

  // ── staged attachments ──────────────────────────────────────────────────

  stageFiles({ files } = {}) {
    const count = Array.isArray(files) ? files.length : 0;
    if (count < 1 || count > vb.MAX_ATTACHMENTS) return { ok: false, code: 'bad_files' };
    const ready = files.map((item) => ({ name: vb.safeFileName(item?.name, item?.mimeType), bytes: decodeData(item?.data) }));
    // One empty or oversized file refuses the whole batch, before anything is written.
    if (ready.some(({ bytes }) => bytes.length < 1 || bytes.length > vb.MAX_ATTACHMENT_BYTES)) return { ok: false, code: 'bad_files' };
    const uploads = path.join(this.userDataDir, vb.ATTACHMENTS_DIR);
    this._sweepAttachments(uploads);
    const batch = path.join(uploads, [Date.now(), crypto.randomBytes(4).toString('hex')].join('-'));
    const used = new Set();
    const written = [];
    try {
      fs.mkdirSync(batch, { recursive: true });
      for (const { name, bytes } of ready) {
        const where = path.join(batch, uniqueName(name, used));
        fs.writeFileSync(where, bytes);
        written.push(where);
      }
    } catch (problem) {
      return { ok: false, code: 'stage_failed', message: problem?.message || String(problem) };
    }
    return { ok: true, paths: written };
  }

  /** Removes upload folders older than the keep time; never throws. */
  _sweepAttachments(root) {
    let entries = [];
    try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return; }
    const oldest = Date.now() - vb.ATTACHMENT_KEEP_MS;
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const folder = path.join(root, entry.name);
      try {
        if (fs.statSync(folder).mtimeMs < oldest) fs.rmSync(folder, { recursive: true, force: true });
      } catch { /* skipped */ }
    }
  }
}

module.exports = { FilesPart };
