'use strict';
/**
 * Jarvis Browser bookmarks, kept in workspaces.db `bookmarks` (Phase B tables) through the
 * Workspace Controller's browserData accessor. Only public-looking http(s) addresses (the
 * guards' pre-check); one bookmark per address (adding it again returns the one there).
 */
const crypto = require('crypto');
const { precheckUrl } = require('./guards');

const MAX_BOOKMARKS = 2000;
const clip = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n);
const ID = /^b_[0-9a-f]{16}$/;
const row = (r) => ({ id: r.id, workspaceId: r.workspace_id, url: r.url, title: r.title, folder: r.folder, createdAt: r.created_at });

function createBookmarks({ data, now = () => Date.now(), idGen = () => `b_${crypto.randomBytes(8).toString('hex')}` } = {}) {
  const run = (fn, write = false) => {
    if (typeof data !== 'function') return { ok: false, code: 'unavailable', message: 'Bookmarks are not available.' };
    return data(fn, { write });
  };

  function add({ url, title = '', folder = '', workspaceId = null } = {}) {
    const pre = precheckUrl(url);
    if (!pre.ok) return { ok: false, code: pre.code, message: pre.message };
    const href = pre.url.href;
    const r = run((db) => {
      const there = db.prepare('select * from bookmarks where url = ?').get(href);
      if (there) return { bookmark: row(there), existed: true };
      if (db.prepare('select count(*) as n from bookmarks').get().n >= MAX_BOOKMARKS) return { refused: true };
      const ws = workspaceId && db.prepare('select 1 from workspaces where id = ?').get(workspaceId) ? workspaceId : null;
      const id = idGen();
      db.prepare('insert into bookmarks(id, workspace_id, url, title, folder, created_at) values (?, ?, ?, ?, ?, ?)')
        .run(id, ws, href, clip(title, 300) || pre.host, clip(folder, 80), now());
      return { bookmark: row(db.prepare('select * from bookmarks where id = ?').get(id)), existed: false };
    }, true);
    if (!r.ok) return r;
    if (r.value.refused) return { ok: false, code: 'limit', message: `At most ${MAX_BOOKMARKS} bookmarks.` };
    return { ok: true, ...r.value };
  }

  function remove({ id } = {}) {
    if (!ID.test(String(id || ''))) return { ok: false, code: 'bad_request', message: 'Unknown bookmark.' };
    const r = run((db) => db.prepare('delete from bookmarks where id = ?').run(id).changes, true);
    if (!r.ok) return r;
    return r.value ? { ok: true, id } : { ok: false, code: 'not_found', message: 'No such bookmark.' };
  }

  function list({ folder = null } = {}) {
    const r = run((db) => (folder === null
      ? db.prepare('select * from bookmarks order by created_at desc').all()
      : db.prepare('select * from bookmarks where folder = ? order by created_at desc').all(String(folder))).map(row));
    return r.ok ? { ok: true, bookmarks: r.value } : r;
  }

  function has(url) {
    const r = run((db) => Boolean(db.prepare('select 1 from bookmarks where url = ?').get(String(url || ''))));
    return r.ok ? r.value : false;
  }

  return { add, remove, list, has };
}

module.exports = { createBookmarks, MAX_BOOKMARKS };
