// An in-memory SQLite database that behaves like Cloudflare D1 (only what the Worker uses).
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const SCHEMA = readFileSync(new URL('../../worker/migrations/0001_sales.sql', import.meta.url), 'utf8');

export function fakeD1() {
  const raw = new DatabaseSync(':memory:');
  raw.exec(SCHEMA);
  const statement = (sql, args = []) => ({
    bind: (...values) => statement(sql, values),
    first: async () => raw.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: raw.prepare(sql).all(...args) }),
    run: async () => {
      raw.prepare(sql).run(...args);
      return { success: true };
    },
    execute: () => raw.prepare(sql).run(...args),
  });
  return {
    raw,
    prepare: (sql) => statement(sql),
    batch: async (list) => {
      raw.exec('BEGIN');
      try {
        list.forEach((s) => s.execute());
        raw.exec('COMMIT');
      } catch (e) {
        raw.exec('ROLLBACK');
        throw e;
      }
      return [];
    },
  };
}
