import { DatabaseSync } from 'node:sqlite';

export function makeD1() {
  const sql = new DatabaseSync(':memory:');
  function prepare(query, args = []) {
    return {
      bind: (...values) => prepare(query, values),
      async run() {
        const stmt = sql.prepare(query);
        if (stmt.columns().length) return { results: stmt.all(...args), meta: { changes: 0 } };
        const info = stmt.run(...args);
        return { meta: { changes: info.changes }, results: [] };
      },
      async all() {
        const stmt = sql.prepare(query);
        return { results: stmt.all(...args) };
      },
    };
  }
  return {
    sql,
    prepare,
    async batch(statements) {
      sql.exec('BEGIN');
      try {
        const results = [];
        for (const s of statements) results.push(await s.run());
        sql.exec('COMMIT');
        return results;
      } catch (error) {
        sql.exec('ROLLBACK');
        throw error;
      }
    },
  };
}
