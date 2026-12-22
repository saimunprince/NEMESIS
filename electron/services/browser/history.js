'use strict';
/**
 * Jarvis Browser history, kept in workspaces.db `browser_history` (Phase B tables) through the
 * Workspace Controller's browserData accessor. Only http(s) pages; nothing while the setting
 * recordHistory is off; the oldest rows go past MAX_ROWS. Titles are page text: the renderer
 * shows them as text only.
 */
const MAX_ROWS = 5000;
const MAX_LIST = 500;
const REPEAT_MS = 30 * 1000;   // the same page again within this time updates the row instead

const okUrl = (u) => /^https?:\/\//i.test(String(u || '')) && String(u).length <= 4000;
const clip = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, n);

/**
 * @param {object} o
 * @param {(fn:(db:any)=>any, opts?:{write?:boolean}) => {ok:boolean, value?:any}} o.data   workspaces browserData
 * @param {() => {recordHistory:boolean}} [o.getSettings]
 * @param {() => number} [o.now]
 */
function createHistory({ data, getSettings = () => ({ recordHistory: true }), now = () => Date.now() } = {}) {
  const run = (fn, write = false) => {
    if (typeof data !== 'function') return { ok: false, code: 'unavailable', message: 'History is not available.' };
    return data(fn, { write });
  };

  /** One visit. Returns { ok, recorded }. */
  function record({ url, title = '', workspaceId = null } = {}) {
    let on = true;
    try { on = getSettings()?.recordHistory !== false; } catch { on = true; }
    if (!on || !okUrl(url)) return { ok: true, recorded: false };
    const at = now();
    const r = run((db) => {
      const ws = workspaceId && db.prepare('select 1 from workspaces where id = ?').get(workspaceId) ? workspaceId : null;
      const last = db.prepare('select id, url, visited_at from browser_history order by id desc limit 1').get();
      if (last && last.url === url && at - last.visited_at < REPEAT_MS) {
        db.prepare('update browser_history set title = ?, visited_at = ? where id = ?').run(clip(title, 300), at, last.id);
      } else {
        db.prepare('insert into browser_history(workspace_id, url, title, visited_at) values (?, ?, ?, ?)').run(ws, url, clip(title, 300), at);
      }
      const count = db.prepare('select count(*) as n from browser_history').get().n;
      if (count > MAX_ROWS) {
        db.prepare('delete from browser_history where id in (select id from browser_history order by id asc limit ?)').run(count - MAX_ROWS);
      }
      return true;
    }, true);
    return r.ok ? { ok: true, recorded: true } : r;
  }

  /** The title of the last row for this page, when it arrives after the visit. */
  function retitle({ url, title }) {
    if (!okUrl(url)) return { ok: true };
    return run((db) => {
      const last = db.prepare('select id from browser_history where url = ? order by id desc limit 1').get(url);
      if (last) db.prepare('update browser_history set title = ? where id = ?').run(clip(title, 300), last.id);
      return true;
    }, true);
  }

  /** Newest first. `query` matches the address or the title. */
  function list({ query = '', limit = 100, before = null, workspaceId = null } = {}) {
    const n = Math.max(1, Math.min(MAX_LIST, Number(limit) || 100));
    const r = run((db) => {
      const where = [];
      const params = [];
      if (query) { where.push('(url like ? escape \'\\\' or title like ? escape \'\\\')'); const q = `%${String(query).replace(/[\\%_]/g, (c) => `\\${c}`)}%`; params.push(q, q); }
      if (before) { where.push('visited_at < ?'); params.push(Number(before)); }
      if (workspaceId) { where.push('workspace_id = ?'); params.push(workspaceId); }
      const sql = `select id, workspace_id, url, title, visited_at from browser_history ${where.length ? `where ${where.join(' and ')}` : ''} order by visited_at desc, id desc limit ?`;
      return db.prepare(sql).all(...params, n).map((row) => ({ id: row.id, workspaceId: row.workspace_id, url: row.url, title: row.title, visitedAt: row.visited_at }));
    });
    return r.ok ? { ok: true, entries: r.value } : r;
  }

  /** Everything, or only visits since `since` (ms). Returns { ok, removed }. */
  function clear({ since = null } = {}) {
    const r = run((db) => (since
      ? db.prepare('delete from browser_history where visited_at >= ?').run(Number(since)).changes
      : db.prepare('delete from browser_history').run().changes), true);
    return r.ok ? { ok: true, removed: r.value } : r;
  }

  return { record, retitle, list, clear };
}

module.exports = { createHistory, MAX_ROWS };
