'use strict';
/**
 * The identity database: people, consent, sealed templates, sealed PIN records.
 * Plain SQL over a handle that is handed in (better-sqlite3 in the app, node:sqlite in tests).
 * Nothing here decides anything; service.js does.
 */
const crypto = require('crypto');
const { migrate, currentVersion, LATEST } = require('./schema');

const newId = () => crypto.randomBytes(8).toString('hex');

/**
 * The consent wordings that still count, oldest first; the last one is the one the page shows now
 * (service.js CONSENT_TEXT_VERSION, kept equal by a test). A new wording is added at the end; a
 * wording that is taken out of this list asks everyone who agreed to it again.
 */
const CONSENT_TEXT_VERSIONS = Object.freeze(['2026-12-16']);
const consentCurrent = (version) => CONSENT_TEXT_VERSIONS.includes(String(version || ''));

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

/** The store's file is damaged and a schema step is waiting: nothing is written to it. */
class StoreDamagedError extends Error {
  constructor(found) {
    super(`The identity database failed its health check and is at version ${found} of ${LATEST}; it was not upgraded.`);
    this.code = 'identity_store_damaged';
  }
}

/**
 * SQLite's own quick check of the file, as the workspaces store runs it on open
 * (workspaces/store.js). False when the answer is not "ok" or the check itself fails.
 */
function checkIntegrity(db) {
  try {
    const answer = typeof db.pragma === 'function'
      ? db.pragma('quick_check', { simple: true })
      : Object.values(db.prepare('PRAGMA quick_check').get() || {})[0];
    return answer === 'ok';
  } catch { return false; }
}

function createStore(db, { now = Date.now, check = checkIntegrity } = {}) {
  // Before anything is written: a damaged file is never upgraded (an upgrade of a damaged file
  // cannot be undone); at the current version it still opens, and `healthy` says what was found.
  const healthy = check(db) === true;
  if (!healthy) {
    const found = currentVersion(db);
    if (found > 0 && found < LATEST) throw new StoreDamagedError(found);
  }
  migrate(db);
  try { db.pragma('foreign_keys = ON'); } catch { /* node:sqlite has it on already */ }
  // A deleted person or a withdrawn print is overwritten in the file, not only unlinked: what
  // SQLite frees would otherwise stay readable in the file's free pages.
  try { if (typeof db.pragma === 'function') db.pragma('secure_delete = ON'); else db.exec('PRAGMA secure_delete = ON'); } catch { /* an older driver: rows still go */ }
  // No write-ahead log: its frames would keep copies of rows after they were overwritten in the
  // database file. With a rollback journal that is removed at each commit, nothing but the
  // database file holds them, and secure_delete has zeroed them there.
  try { if (typeof db.pragma === 'function') db.pragma('journal_mode = DELETE'); else db.exec('PRAGMA journal_mode = DELETE'); } catch { /* the driver's default stays */ }

  /** Runs `fn` in one transaction: all of it is kept, or none of it. */
  const transaction = (fn) => db.transaction(fn)();

  /**
   * After a removal: a write-ahead log left by an older run is folded in and emptied, so no copy of
   * a removed row stays in a file beside the database.
   */
  function scrub() {
    try { if (typeof db.pragma === 'function') db.pragma('wal_checkpoint(TRUNCATE)'); else db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch { /* not in WAL mode */ }
  }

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
      const gone = run() > 0;
      scrub();
      return gone;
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
    /**
     * The latest answer per modality: `{ face: {granted, at, textVersion, outdated}, ... }`.
     * `outdated`: a yes given to a wording that no longer counts; it is not a yes now.
     */
    of(profileId) {
      const out = {};
      for (const row of db.prepare('select modality, granted, text_version, at from consents where profile_id = ? order by id').all(profileId)) {
        const yes = row.granted === 1;
        out[row.modality] = { granted: yes && consentCurrent(row.text_version), at: row.at, textVersion: row.text_version, outdated: yes && !consentCurrent(row.text_version) };
      }
      return out;
    },
    /** A yes, to a wording that still counts. */
    granted(profileId, modality) {
      const row = db.prepare('select granted, text_version from consents where profile_id = ? and modality = ? order by id desc limit 1').get(profileId, modality);
      return Boolean(row && row.granted === 1 && consentCurrent(row.text_version));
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
      const n = db.prepare('delete from templates where profile_id = ? and modality = ?').run(profileId, modality).changes;
      scrub();
      return n;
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
    /** How many PIN (or other) records there are, over every person. */
    count(kind) { return Number(db.prepare('select count(*) as n from credentials where kind = ?').get(kind).n) || 0; },
    /** Profile ids that hold a record of this kind. */
    holders(kind) { return db.prepare('select profile_id from credentials where kind = ?').all(kind).map((r) => r.profile_id); },
  };

  /** Every sealed row of one person (samples and PIN), for sealing again under a new key. */
  const sealedRows = {
    of(profileId) {
      return {
        templates: db.prepare('select id, modality, sealed from templates where profile_id = ?').all(profileId),
        credentials: db.prepare('select kind, sealed from credentials where profile_id = ?').all(profileId),
      };
    },
    /** Writes the new sealed bytes; the caller runs it inside `transaction`. */
    put({ templates: t = [], credentials: c = [] }, profileId) {
      const at = now();
      for (const row of t) db.prepare('update templates set sealed = ? where id = ? and profile_id = ?').run(row.sealed, row.id, profileId);
      for (const row of c) db.prepare('update credentials set sealed = ?, updated_at = ? where profile_id = ? and kind = ?').run(row.sealed, at, profileId, row.kind);
    },
  };

  /**
   * Removes every person, sample, PIN, rule and consent, and the switches with them. The database
   * file stays (with its version); what was in it is zeroed (secure_delete).
   */
  function wipe() {
    transaction(() => {
      for (const table of ['permissions', 'consents', 'templates', 'credentials', 'profiles', 'meta']) db.prepare(`delete from ${table}`).run();
    });
    scrub();
  }

  return { healthy, meta, profiles, permissions, consents, templates, credentials, sealedRows, newId, transaction, scrub, wipe };
}

module.exports = { createStore, checkIntegrity, StoreDamagedError, newId, CONSENT_TEXT_VERSIONS };
