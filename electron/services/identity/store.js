'use strict';
/**
 * The identity database: people, consent, sealed templates, sealed PIN records.
 * Plain SQL over a handle that is handed in (better-sqlite3 in the app, node:sqlite in tests).
 * Nothing here decides anything; service.js does.
 */
const crypto = require('crypto');
const { migrate } = require('./schema');

const newId = () => crypto.randomBytes(8).toString('hex');

const PROFILE_COLUMNS = 'id, name, nickname, relationship, role, language, style, picture_path, enabled, account, created_at, updated_at, private_with_others';

function rowToProfile(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    nickname: row.nickname,
    relationship: row.relationship,
    role: row.role,
    language: row.language,
    style: row.style,
    picturePath: row.picture_path,
    enabled: row.enabled === 1,
    account: row.account,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    /** This person's own choice: their memory may be used while other people are around. */
    privateWithOthers: row.private_with_others === 1,
  };
}

function createStore(db, { now = Date.now } = {}) {
  migrate(db);
  try { db.pragma('foreign_keys = ON'); } catch { /* node:sqlite has it on already */ }
  // A deleted person or a withdrawn print is overwritten in the file, not only unlinked: what
  // SQLite frees would otherwise stay readable in the file's free pages.
  try { if (typeof db.pragma === 'function') db.pragma('secure_delete = ON'); else db.exec('PRAGMA secure_delete = ON'); } catch { /* an older driver: rows still go */ }

  const meta = {
    get(key, fallback = '') {
      const row = db.prepare('select value from meta where key = ?').get(key);
      return row ? row.value : fallback;
    },
    set(key, value) {
      db.prepare('insert into meta (key, value) values (?, ?) on conflict(key) do update set value = excluded.value').run(key, String(value));
    },
  };

  const profiles = {
    list() { return db.prepare(`select ${PROFILE_COLUMNS} from profiles order by created_at, id`).all().map(rowToProfile); },
    get(id) { return rowToProfile(db.prepare(`select ${PROFILE_COLUMNS} from profiles where id = ?`).get(id)); },
    owner() { return rowToProfile(db.prepare(`select ${PROFILE_COLUMNS} from profiles where role = 'owner' limit 1`).get()); },
    insert(p) {
      const id = p.id || newId();
      const at = now();
      db.prepare(`insert into profiles (id, name, nickname, relationship, role, language, style, picture_path, enabled, account, created_at, updated_at, private_with_others)
                  values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, p.name, p.nickname || '', p.relationship || '', p.role, p.language || '', p.style || '', p.picturePath || '', p.enabled === false ? 0 : 1, p.account || '', at, at, p.privateWithOthers === true ? 1 : 0);
      return profiles.get(id);
    },
    update(id, p) {
      // `privateWithOthers` not named by the caller: the stored choice stays as it is.
      const withOthers = typeof p.privateWithOthers === 'boolean' ? (p.privateWithOthers ? 1 : 0) : null;
      db.prepare(`update profiles set name = ?, nickname = ?, relationship = ?, role = ?, language = ?, style = ?, picture_path = ?, enabled = ?, private_with_others = coalesce(?, private_with_others), updated_at = ? where id = ?`)
        .run(p.name, p.nickname || '', p.relationship || '', p.role, p.language || '', p.style || '', p.picturePath || '', p.enabled === false ? 0 : 1, withOthers, now(), id);
      return profiles.get(id);
    },
    remove(id) {
      // Rows of the other tables go with it (on delete cascade); deleted by hand too, for a handle
      // that has foreign keys switched off.
      const run = db.transaction(() => {
        for (const table of ['permissions', 'consents', 'templates', 'credentials']) db.prepare(`delete from ${table} where profile_id = ?`).run(id);
        return db.prepare('delete from profiles where id = ?').run(id).changes;
      });
      return run() > 0;
    },
  };

  const permissions = {
    of(profileId) {
      const out = {};
      for (const row of db.prepare('select action, effect from permissions where profile_id = ?').all(profileId)) out[row.action] = row.effect;
      return out;
    },
    set(profileId, action, effect) {
      if (!effect) { db.prepare('delete from permissions where profile_id = ? and action = ?').run(profileId, action); return; }
      db.prepare('insert into permissions (profile_id, action, effect) values (?, ?, ?) on conflict(profile_id, action) do update set effect = excluded.effect').run(profileId, action, effect);
    },
  };

  const consents = {
    /** The latest answer per modality: `{ face: {granted, at, textVersion}, ... }`. */
    of(profileId) {
      const out = {};
      for (const row of db.prepare('select modality, granted, text_version, at from consents where profile_id = ? order by id').all(profileId)) {
        out[row.modality] = { granted: row.granted === 1, at: row.at, textVersion: row.text_version };
      }
      return out;
    },
    granted(profileId, modality) {
      const row = db.prepare('select granted from consents where profile_id = ? and modality = ? order by id desc limit 1').get(profileId, modality);
      return Boolean(row && row.granted === 1);
    },
    record(profileId, modality, granted, textVersion, recordedBy) {
      db.prepare('insert into consents (profile_id, modality, granted, text_version, recorded_by, at) values (?, ?, ?, ?, ?, ?)')
        .run(profileId, modality, granted ? 1 : 0, textVersion, recordedBy, now());
    },
  };

  const templates = {
    rows(profileId, modality) {
      return db.prepare('select id, sealed, model, model_version, quality, condition, created_at from templates where profile_id = ? and modality = ? order by created_at, id').all(profileId, modality);
    },
    count(profileId, modality) {
      return Number(db.prepare('select count(*) as n from templates where profile_id = ? and modality = ?').get(profileId, modality).n) || 0;
    },
    /** Replaces every template of that kind for the person in one step. */
    replace(profileId, modality, items) {
      const run = db.transaction(() => {
        db.prepare('delete from templates where profile_id = ? and modality = ?').run(profileId, modality);
        const insert = db.prepare('insert into templates (id, profile_id, modality, model, model_version, sealed, quality, condition, created_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?)');
        const at = now();
        for (const item of items) insert.run(newId(), profileId, modality, item.model, item.modelVersion, item.sealed, item.quality ?? null, item.condition || '', at);
      });
      run();
    },
    clear(profileId, modality) {
      return db.prepare('delete from templates where profile_id = ? and modality = ?').run(profileId, modality).changes;
    },
  };

  const credentials = {
    get(profileId, kind) {
      const row = db.prepare('select sealed from credentials where profile_id = ? and kind = ?').get(profileId, kind);
      return row ? row.sealed : null;
    },
    set(profileId, kind, sealed) {
      const at = now();
      db.prepare('insert into credentials (profile_id, kind, sealed, created_at, updated_at) values (?, ?, ?, ?, ?) on conflict(profile_id, kind) do update set sealed = excluded.sealed, updated_at = excluded.updated_at')
        .run(profileId, kind, sealed, at, at);
    },
    remove(profileId, kind) { db.prepare('delete from credentials where profile_id = ? and kind = ?').run(profileId, kind); },
  };

  return { meta, profiles, permissions, consents, templates, credentials, newId };
}

module.exports = { createStore, newId };
