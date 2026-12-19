import { DatabaseSync } from 'node:sqlite';

export function makeD1() {
  const sql = new DatabaseSync(':memory:');
  const hooks = {};
  let reads = 0;
  let writes = 0;
  function prepare(query, args = []) {
    return {
      bind: (...values) => prepare(query, values),
      async run() {
        if (hooks.beforeRun) await hooks.beforeRun(query, args);
        return this.runSync();
      },
      runSync() {
        const stmt = sql.prepare(query);
        if (stmt.columns().length) {
          reads += 1;
          return { results: stmt.all(...args), meta: { changes: 0 } };
        }
        const info = stmt.run(...args);
        writes += 1;
        return { meta: { changes: info.changes }, results: [] };
      },
      async all() {
        if (hooks.beforeRun) await hooks.beforeRun(query, args);
        reads += 1;
        const stmt = sql.prepare(query);
        return { results: stmt.all(...args) };
      },
    };
  }
  return {
    sql,
    hooks,
    stats: () => ({ reads, writes }),
    resetStats() { reads = 0; writes = 0; },
    prepare,
    async batch(statements) {
      sql.exec('BEGIN');
      try {
        const results = [];
        // D1 executes a batch atomically, without yielding to another batch
        // between statements. Preserve async race injection for hook tests.
        for (const s of statements) results.push(hooks.beforeRun ? await s.run() : s.runSync());
        sql.exec('COMMIT');
        return results;
      } catch (error) {
        sql.exec('ROLLBACK');
        throw error;
      }
    },
  };
}
