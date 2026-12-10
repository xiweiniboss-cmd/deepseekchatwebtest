// Offline only. The input is a reviewed inventory of a frozen KV namespace.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { ACCOUNT_SCHEMA } from '../_worker.js';

export function importInventory(sql, { accounts, values }) {
  if (!Array.isArray(accounts) || !values || typeof values !== 'object') throw Error('Missing inventory');
  const names = Object.keys(values).filter(k => k.startsWith('user_')).map(k => k.slice(5)).sort();
  if (JSON.stringify(names) !== JSON.stringify(accounts.map(a => a.name).sort())) throw Error('Roster mismatch');
  sql.exec('BEGIN IMMEDIATE');
  try {
    for (const query of ACCOUNT_SCHEMA) sql.exec(query);
    if (sql.prepare('SELECT 1 FROM account_generation UNION ALL SELECT 1 FROM account_inventory').get())
      throw Error('Import requires an unused registry');
    const legacyDeleted = JSON.parse(values.cost_deleted || '{}');
    const charge = sql.prepare(`INSERT INTO account_charge(user_name,generation,receipt,started,model,micros,searched,status)
      VALUES (?,?,?,?,?,?,0,'estimated')`);
    const cleanup = sql.prepare('INSERT INTO account_cleanup_key VALUES (?,?,?)');
    const users = new Map();
    const hasTombstones = sql.prepare("SELECT 1 FROM sqlite_master WHERE name='conv_retired_generation'").get();
    if (names.length && !hasTombstones) throw Error('Restore the frozen conversation D1 snapshot before importing accounts');
    for (const a of accounts) {
      const name = a.name, u = JSON.parse(values['user_'+name]);
      const g = u.g ?? 'legacy', epoch = u.sg ?? '';
      if (!/^[a-z]{1,8}$/.test(name) || typeof g !== 'string' || !/^[a-zA-Z0-9-]{1,100}$/.test(g) ||
          typeof epoch !== 'string' || !/^[a-f0-9]{64}$/.test(u.ph) ||
          g !== a.generation || epoch !== a.epoch || u.ph !== a.passHash) throw Error('Credential mismatch: '+name);
      const aliases = ['legacy','g0'].includes(g) ? ['legacy','g0'] : [g,g];
      for (const alias of aliases) {
        if (Object.hasOwn(values,'udel_'+name+'_'+alias) || legacyDeleted.st?.['adel_'+name+'_'+alias] != null ||
            (hasTombstones && sql.prepare('SELECT 1 FROM conv_retired_generation WHERE user_name=? AND generation=?').get(name,alias)))
          throw Error('Resolve prior retirement before import: '+name);
      }
      const base = values['tokens_'+name] ?? null;
      const usage = JSON.parse(base);
      if (base !== null && (!usage || typeof usage !== 'object' || Array.isArray(usage) || (usage.g && !aliases.includes(usage.g))))
        throw Error('Usage owner mismatch: '+name);
      sql.prepare(`INSERT INTO account_generation(user_name,generation,epoch,pass_hash,state,legacy_key,ip,device,model,base_usage)
        VALUES (?,?,?,?,'active',1,?,?,?,?)`).run(name,g,epoch,u.ph,u.ip || '',u.dev || '',values['umodel_'+name] || '',base);
      users.set(name,{g,usage,aliases});
    }
    for (const [key,value] of Object.entries(values)) {
      const m = /^(user|tokens|hist|convs|conv|convdel|umodel|pend)_([a-z]{1,8})(?:_(.+))?$/.exec(key);
      if (!m) continue;
      const [,prefix,name,suffix] = m;
      const owner = users.get(name);
      if (!owner) {
        if (prefix==='tokens' || prefix==='pend') throw Error('Unreconciled retired usage: '+key);
        continue;
      }
      if (['conv','convdel','pend'].includes(prefix) !== Boolean(suffix)) throw Error('Unexpected key: '+key);
      if (prefix==='pend') {
        const md = JSON.parse(value);
        if (!owner.aliases.includes(md.g || 'g0') || !Number.isSafeInteger(md.c6) || md.c6<0 || !Number.isSafeInteger(md.t))
          throw Error('Pending charge needs reconciliation: '+key);
        if (owner.usage?.v2?.pp?.[key]==null && owner.usage?.v2?.st?.[key]==null)
          charge.run(name,owner.g,key,md.t,md.m || '',md.c6);
      }
      cleanup.run(name,owner.g,key);
    }
    const micros = legacyDeleted.c6 ?? 0, count = legacyDeleted.n ?? 0;
    if (![micros,count].every(n => Number.isSafeInteger(n) && n>=0)) throw Error('Invalid historical total');
    sql.prepare('INSERT INTO account_inventory VALUES (1,?,?)').run(micros,count);
    sql.exec('COMMIT');
  } catch (e) { sql.exec('ROLLBACK'); throw e; }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  const [archive,sqlite] = process.argv.slice(2);
  if (!archive || !sqlite) throw Error('Usage: node scripts/import-account-inventory.mjs inventory.json local.sqlite');
  const db = new DatabaseSync(sqlite);
  try { importInventory(db,JSON.parse(readFileSync(archive,'utf8'))); } finally { db.close(); }
}
