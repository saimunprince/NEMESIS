'use strict';
/**
 * The identity database's tables and their step-by-step changes (docs/MULTI_USER_IDENTITY_PLAN.md 5.2).
 *
 * No Electron here: the database handle is handed in, so the whole store runs in tests on
 * node:sqlite. A step is never edited once shipped; a change is a new step at the end.
 */

const MIGRATIONS = [
  {
    version: 1,
    name: 'profiles, consent, templates, credentials',
    sql: `
      -- Small key/value facts about the store itself.
      create table meta (
        key text primary key,
        -- never null; an empty string is a value too
        value text not null
      );

      create table profiles (
        id text primary key,
        name text not null,
        nickname text not null default '',
        relationship text not null default '',
        role text not null,
        language text not null default '',
        style text not null default '',
        picture_path text not null default '',
        enabled integer not null default 1,
        -- the local account this person belongs to, '' when none
        account text not null default '',
        -- both stamped by the store's clock
        created_at integer not null,
        updated_at integer not null
      );

      create table permissions (
        profile_id text not null references profiles(id) on delete cascade,
        action text not null,
        effect text not null check (effect in ('allow','confirm','prove','deny')),
        primary key (profile_id, action)
      );

      create table consents (
        id integer primary key,
        profile_id text not null references profiles(id) on delete cascade,
        modality text not null check (modality in ('face','voice','memory')),
        granted integer not null,
        text_version text not null,
        recorded_by text not null,
        at integer not null
      );
      create index consents_profile on consents(profile_id, modality, id);

      create table templates (
        id text primary key,
        profile_id text not null references profiles(id) on delete cascade,
        modality text not null check (modality in ('face','voice')),
        model text not null,
        model_version text not null,
        sealed blob not null,
        quality real,
        -- short label of how it was captured, '' when unknown
        condition text not null default '',
        -- stamped by the store's clock
        created_at integer not null
      );
      -- lookups go by person, then by face or voice
      create index templates_profile on templates(profile_id, modality);

      create table credentials (
        profile_id text not null references profiles(id) on delete cascade,
        kind text not null,
        sealed blob not null,
        created_at integer not null,
        updated_at integer not null,
        primary key (profile_id, kind)
      );
    `,
  },
  {
    version: 2,
    name: 'a person may allow their memory while others are around',
    // Off for everyone until that person's profile says otherwise (memory-scope.js).
    sql: `
      alter table profiles add column private_with_others integer not null default 0;
    `,
  },
];

const LATEST = MIGRATIONS[MIGRATIONS.length - 1].version;

class SchemaTooNewError extends Error {
  constructor(found) {
    super(`The identity database was written by a newer Jarvis (version ${found}); this one knows version ${LATEST}.`);
    this.code = 'identity_schema_too_new';
  }
}

/** The schema step this database file is at (0 for a brand-new file). */
function currentVersion(db) {
  const raw = db.pragma('user_version', { simple: true });
  return Number(raw) || 0;
}

/** Brings the database to LATEST. Each step runs in its own transaction. */
function migrate(db) {
  const found = currentVersion(db);
  if (found > LATEST) throw new SchemaTooNewError(found);
  for (const step of MIGRATIONS) {
    if (step.version <= found) continue;
    db.transaction(() => {
      db.exec(step.sql);
      db.pragma(`user_version = ${step.version}`);
    })();
  }
  return { from: found, to: LATEST };
}

module.exports = { MIGRATIONS, LATEST, migrate, currentVersion, SchemaTooNewError };
