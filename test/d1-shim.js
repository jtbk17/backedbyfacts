// Minimal D1-compatible wrapper over Node's built-in SQLite, so the real
// Worker code (src/) runs against the real schema in plain Node tests.

import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";

class Stmt {
  constructor(db, sql) { this.db = db; this.sql = sql; this.args = []; }
  bind(...args) { const s = new Stmt(this.db, this.sql); s.args = args; return s; }
  async first() { return this.db.prepare(this.sql).get(...this.args) ?? null; }
  async all() { return { results: this.db.prepare(this.sql).all(...this.args) }; }
  async run() { const r = this.db.prepare(this.sql).run(...this.args); return { meta: { changes: Number(r.changes) } }; }
  runSync() { return this.db.prepare(this.sql).run(...this.args); }
}

/**
 * @param opts.before  apply only migrations whose file name sorts before this
 *                     prefix (e.g. "0006"); call .migrate() later for the rest.
 */
export function createD1({ before } = {}) {
  const db = new DatabaseSync(":memory:");
  const dir = new URL("../migrations/", import.meta.url);
  const files = readdirSync(dir).filter((n) => n.endsWith(".sql")).sort();
  const apply = (list) => { for (const f of list) db.exec(readFileSync(new URL(f, dir), "utf8")); };
  apply(before ? files.filter((f) => f < before) : files);
  return {
    raw: db,
    migrate: () => apply(before ? files.filter((f) => f >= before) : []),
    prepare: (sql) => new Stmt(db, sql),
    async batch(stmts) {
      db.exec("BEGIN");
      try {
        for (const s of stmts) s.runSync();
        db.exec("COMMIT");
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
  };
}
