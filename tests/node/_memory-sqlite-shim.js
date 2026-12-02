'use strict';

// Test-only stand-in for better-sqlite3, built on Node's own `node:sqlite`.
//
// Why: the app's better-sqlite3 binary is compiled for Electron's ABI
// (NODE_MODULE_VERSION 132), so it does not load under plain `node --test`.
// node:sqlite is the same SQLite engine (with FTS5 + trigram), so the memory
// store's real SQL runs unchanged. Only the small API surface the memory code
// uses is covered: prepare/run/get/all, exec, pragma, transaction, close.

const fs = require('fs');
const { DatabaseSync } = require('node:sqlite');

const fix = (args) => args.map((a) => (a === undefined ? null : a));
const plain = (row) => (row == null ? undefined : { ...row });

class Statement {
  constructor(stmt) { this.stmt = stmt; }

  run(...args) {
    const r = this.stmt.run(...fix(args));
    return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) };
  }

  get(...args) { return plain(this.stmt.get(...fix(args))); }

  all(...args) { return this.stmt.all(...fix(args)).map(plain); }
}

class ShimDatabase {
  constructor(file, opts = {}) {
    if (opts.fileMustExist && !fs.existsSync(file)) throw new Error(`unable to open database file: ${file}`);
    this.db = new DatabaseSync(file, { readOnly: !!opts.readonly });
    this.open = true;
    this.depth = 0;
  }

  prepare(sql) { return new Statement(this.db.prepare(sql)); }

  exec(sql) { this.db.exec(sql); return this; }

  pragma(text, { simple = false } = {}) {
    const rows = this.db.prepare(`pragma ${text}`).all().map(plain);
    if (!simple) return rows;
    return rows[0] ? Object.values(rows[0])[0] : undefined;
  }

  /** Like better-sqlite3: nested calls become savepoints. */
  transaction(fn) {
    return (...args) => {
      const outer = this.depth === 0;
      const sp = `shim_sp_${this.depth}`;
      this.db.exec(outer ? 'begin' : `savepoint ${sp}`);
      this.depth += 1;
      try {
        const result = fn(...args);
        this.depth -= 1;
        this.db.exec(outer ? 'commit' : `release ${sp}`);
        return result;
      } catch (err) {
        this.depth -= 1;
        this.db.exec(outer ? 'rollback' : `rollback to ${sp}; release ${sp}`);
        throw err;
      }
    };
  }

  close() {
    if (!this.open) return;
    this.db.close();
    this.open = false;
  }
}

module.exports = { ShimDatabase };
