import { ACCOUNT_SCHEMA, CONVERSATION_TABLES } from '../_worker.js';
import { DatabaseSync } from 'node:sqlite';

export function inventory(sql) {
  for (const query of ACCOUNT_SCHEMA) sql.exec(query);
  sql.exec('INSERT OR IGNORE INTO account_inventory(id) VALUES (1)');
}
export function seedAccount(sql, name, u, { verified = false } = {}) {
  sql.prepare(`INSERT INTO account_generation(user_name,generation,epoch,pass_hash,state,legacy_key,ip,device,model)
    VALUES (?,?,?,?,'active',1,?,?,?)`).run(name,u.g || 'legacy',u.sg || '',u.ph || 'fixture',u.ip || '',u.dev || '',u.model || '');
  if (verified) {
    for (const query of CONVERSATION_TABLES) sql.exec(query);
    sql.prepare("INSERT INTO conv_migration(user_name,generation,status,updated_at) VALUES(?,?,'verified',0)")
      .run(name,u.g || 'legacy');
  }
}
export function fixtureAccount(db, kv, name) {
  const u = JSON.parse(kv.vals.get('user_'+name));
  u.ph ||= 'fixture';
  kv.vals.set('user_'+name,JSON.stringify(u));
  seedAccount(db.sql,name,u,{verified:true});
}
export function makeD1(path = ':memory:') {
  const sql = new DatabaseSync(path);
  inventory(sql);
  const hooks = {};
  let reads = 0;
  let writes = 0;
  function prepare(query, args = []) {
    return {
      bind: (...values) => prepare(query, values),
      async run() {
        if (hooks.beforeRun) await hooks.beforeRun(query, args);
        const trimmed = String(query).trim().toLowerCase();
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
