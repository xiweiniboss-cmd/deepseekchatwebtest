// Offline only. The input is a reviewed inventory of a frozen KV namespace.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { ACCOUNT_SCHEMA } from '../_worker.js';

import { checkSnapshot, importHistory, digest, tableDigest } from './frozen-history.mjs';

const record = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const amount = n => Number.isSafeInteger(n) && n >= 0;
function validateUsage(usage,name) {
  function counters(object,fields) {
    if (!record(object) || fields.some(k=>k in object && !amount(object[k])))
      throw Error('Invalid billing counters: '+name);
  }
  counters(usage,['p','c','t']);
  if (!['p','c','models','v2'].some(k=>Object.hasOwn(usage,k))) throw Error('Unknown billing format: '+name);
  if ('models' in usage) {
    if (!record(usage.models)) throw Error('Invalid models: '+name);
    for (const model of Object.values(usage.models)) counters(model,['p','c','t']);
  }
  if ('legacy' in usage) counters(usage.legacy,['p','c','t']);
  if (!('v2' in usage)) return;
  const v = usage.v2;
  counters(v,['c6','e6','search']);
  if (!amount(v.c6)) throw Error('Invalid legacy total: '+name);
  if ('base' in v) {
    if (!record(v.base)) throw Error('Invalid legacy base: '+name);
    for (const [tier,base] of Object.entries(v.base)) {
      if (tier !== 'flash' && tier !== 'pro') throw Error('Unknown billing tier: '+name+'/'+tier);
      counters(base,['p','c']);
    }
  }
  const seen = new Set();
  for (const field of ['st','pp']) {
    if (!(field in v)) continue;
    if (!record(v[field])) throw Error('Invalid receipt map: '+name);
    for (const [key,value] of Object.entries(v[field])) {
      if (!key.startsWith('pend_'+name+'_') || seen.has(key) ||
          !(amount(value) || record(value) && amount(value.c) && amount(value.t)))
        throw Error('Receipt ownership or amount conflict: '+key);
      seen.add(key);
    }
  }
}

const registryTables = ['account_generation','account_inventory','account_cleanup_key','account_charge','account_staging'];
const outputTables = [...registryTables,
  'conv_index','conv_migration','conv_retired_generation','conv_legacy_claim','conv_body_gc'];
function outputDigest(sql) {
  return digest(JSON.stringify(outputTables.map(t=>tableDigest(sql,t))));
}

export function importInventory(sql, { accounts, values }, review) {
  if (!Array.isArray(accounts) || !values || typeof values !== 'object') throw Error('Missing inventory');
  const names = Object.keys(values).filter(k => k.startsWith('user_')).map(k => k.slice(5)).sort();
  if (JSON.stringify(names) !== JSON.stringify(accounts.map(a => a.name).sort())) throw Error('Roster mismatch');
  let comparison;
  sql.exec('BEGIN IMMEDIATE');
  try {
    const fingerprint = digest(JSON.stringify([accounts,values,review]));
    sql.exec('CREATE TABLE IF NOT EXISTS account_cutover_review(id INTEGER PRIMARY KEY CHECK(id=1),input_hash TEXT,output_hash TEXT)');
    const sealed = sql.prepare('SELECT * FROM account_cutover_review WHERE id=1').get();
    if (sealed) {
      if (sealed.input_hash!==fingerprint || sealed.output_hash!==outputDigest(sql)) throw Error('Sealed copy differs');
    } else {
      checkSnapshot(sql,accounts,values,review);
      for (const query of ACCOUNT_SCHEMA) sql.exec(query);
    }
    const upgrading = !!sql.prepare('SELECT 1 FROM account_inventory WHERE id=1').get();
    if (upgrading) {
      comparison = new DatabaseSync(':memory:');
      for (const query of ACCOUNT_SCHEMA) comparison.exec(query);
    } else if (sql.prepare('SELECT 1 FROM account_generation UNION ALL SELECT 1 FROM account_charge UNION ALL SELECT 1 FROM account_cleanup_key UNION ALL SELECT 1 FROM account_staging').get()) {
      throw Error('Unsealed registry contains account data');
    }
    // Recheck billing in memory even for copies sealed by an older importer.
    const registry = comparison || sql;
    const legacyDeleted = JSON.parse(values.cost_deleted ?? '{}');
    if (!record(legacyDeleted) || ['c6','n'].some(k=>k in legacyDeleted && !amount(legacyDeleted[k]))) throw Error('Invalid deleted billing ledger');
    if ('st' in legacyDeleted && !record(legacyDeleted.st)) throw Error('Invalid deleted receipt ledger');
    const deletedReceipts = new Set(Object.keys(legacyDeleted.st || {}));
    for (const [key,value] of Object.entries(legacyDeleted.st || {})) {
      if (!(amount(value) || record(value) && amount(value.c) && amount(value.t)))
        throw Error('Invalid deleted receipt: '+key);
    }
    // Old deletion markers also record receipt IDs folded into retired balances.
    // A contradictory active owner requires reconciliation even if its review totals match.
    const retiredOwners = new Map();
    for (const [key,raw] of Object.entries(values)) {
      if (!key.startsWith('udel_')) continue;
      const marker=JSON.parse(raw);
      const parts = /^udel_([a-z]{1,8})_([a-zA-Z0-9-]{1,100})$/.exec(key);
      if (!parts || !record(marker)) throw Error('Invalid retired billing marker: '+key);
      const [,name,generation] = parts;
      const owner = generation === 'g0' ? 'legacy' : generation;
      const prefix = 'pend_'+name+'_';
      for (const field of ['p','s']) {
        if (!(field in marker)) continue;
        if (!Array.isArray(marker[field]) || marker[field].some(id=>typeof id!=='string'))
          throw Error('Invalid retired receipts: '+key);
        for (const id of marker[field]) {
          if (!id.startsWith(prefix) || id.length === prefix.length ||
              (retiredOwners.has(id) && retiredOwners.get(id) !== owner))
            throw Error('Retired receipt owner conflict: '+key+'/'+id);
          retiredOwners.set(id, owner);
          deletedReceipts.add(id);
        }
      }
    }
    const charge = registry.prepare(`INSERT INTO account_charge(user_name,generation,receipt,started,model,micros,searched,status)
      VALUES (?,?,?,?,?,?,0,'estimated')`);
    const cleanup = registry.prepare('INSERT INTO account_cleanup_key VALUES (?,?,?)');
    const expectedCleanup = new Map();
    const expectedCharges = new Map();
    const users = new Map();
    const hasTombstones = sql.prepare("SELECT 1 FROM sqlite_master WHERE name='conv_retired_generation'").get();
    if (names.length && !hasTombstones) throw Error('Restore the frozen conversation D1 snapshot before importing accounts');
    for (const a of accounts) {
      const name = a.name, u = JSON.parse(values['user_'+name]);
      const {g = 'legacy', sg: epoch = ''} = u;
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
      if (base !== null && (!usage || typeof usage !== 'object' || Array.isArray(usage) || ('g' in usage && !aliases.includes(usage.g))))
        throw Error('Usage owner mismatch: '+name);
      if (base!==null) {
        validateUsage(usage,name);
        for (const key of [...Object.keys(usage.v2?.st || {}),...Object.keys(usage.v2?.pp || {})])
          if (deletedReceipts.has(key)) throw Error('Active and deleted ledger collision: '+key);
      }
      registry.prepare(`INSERT INTO account_generation(user_name,generation,epoch,pass_hash,state,legacy_key,ip,device,model,base_usage)
        VALUES (?,?,?,?,'active',1,?,?,?,?)`).run(name,g,epoch,u.ph,u.ip || '',u.dev || '',values['umodel_'+name] || '',base);
      users.set(name,{g,usage,aliases,pendingCount:0,pendingMicros:0});
    }
    for (const [key,value] of Object.entries(values)) {
      const m = /^(user|tokens|hist|convs|conv|convdel|umodel|pend)_([a-z]{1,8})(?:_(.+))?$/.exec(key);
      if (!m) {
        if (/^(user|tokens|hist|convs|conv|convdel|umodel|pend)_/.test(key)) throw Error('Malformed inventory key: '+key);
        continue;
      }
      const [,prefix,name,suffix] = m;
      const owner = users.get(name);
      if (!owner) {
        if (prefix==='tokens' || prefix==='pend') throw Error('Unreconciled retired usage: '+key);
        continue;
      }
      if (['conv','convdel','pend'].includes(prefix) !== Boolean(suffix)) throw Error('Unexpected key: '+key);
      // importHistory validates each retained key against the independent owner and D1 retirement.
      if (['hist','convs','conv','convdel'].includes(prefix) && Object.hasOwn(review.retainedRetired || {},key)) continue;
      if (!owner.aliases.includes(review.owners[key])) throw Error('Unverified cleanup owner: '+key);
      if (prefix==='pend') {
        const md = JSON.parse(value);
        if (deletedReceipts.has(key) || !record(md) || !amount(md.c6) || !amount(md.t) ||
            !owner.aliases.includes(Object.hasOwn(md,'g') ? md.g : 'g0'))
          throw Error('Pending charge needs reconciliation: '+key);
        const receipt = owner.usage?.v2?.pp?.[key] ?? owner.usage?.v2?.st?.[key];
        if (receipt == null) {
          charge.run(name,owner.g,key,md.t,md.m || '',md.c6);
          expectedCharges.set(key,{name,g:owner.g,micros:md.c6,started:md.t});
          owner.pendingCount++;
          owner.pendingMicros+=md.c6;
        } else if ((record(receipt) ? receipt.c : receipt)!==md.c6) {
          throw Error('Settled receipt amount mismatch: '+key);
        }
      }
      expectedCleanup.set(key,{name,g:owner.g});
      cleanup.run(name,owner.g,key);
    }
    for (const r of registry.prepare('SELECT * FROM account_cleanup_key').all()) {
      const expected = expectedCleanup.get(r.key);
      if (!expected || expected.name!==r.user_name || expected.g!==r.generation)
        throw Error('Cleanup owner mismatch: '+r.key);
      expectedCleanup.delete(r.key);
    }
    for (const r of registry.prepare('SELECT * FROM account_charge').all()) {
      const expected = expectedCharges.get(r.receipt);
      if (!expected || r.generation!==expected.g || r.user_name!==expected.name ||
          r.micros!==expected.micros || r.started!==expected.started || r.status!=='estimated')
        throw Error('Imported charge mismatch: '+r.receipt);
      expectedCharges.delete(r.receipt);
    }
    if (expectedCleanup.size || expectedCharges.size) throw Error('Imported cleanup or charge rows missing');
    for (const [name,owner] of users) {
      const totals = review.billing?.[name];
      const settled = Object.keys(owner.usage?.v2?.pp || {}).length + Object.keys(owner.usage?.v2?.st || {}).length;
      const account = registry.prepare('SELECT base_usage,amount,estimated FROM account_generation WHERE user_name=? AND generation=?')
        .get(name,owner.g);
      if (!account || account.amount!==owner.pendingMicros || account.estimated!==owner.pendingCount ||
          account.base_usage!==(values['tokens_'+name] ?? null)) throw Error('Imported account balances differ: '+name);
      if (!totals || totals.settled!==settled || totals.baseMicros!==(owner.usage?.v2?.c6 ?? 0) ||
          !amount(owner.pendingMicros) || totals.pendingCount!==owner.pendingCount || totals.pendingMicros!==owner.pendingMicros)
        throw Error('Independent billing totals mismatch: '+name);
    }
    const micros = legacyDeleted.c6 ?? 0, count = legacyDeleted.n ?? 0;
    if (![micros,count].every(n => Number.isSafeInteger(n) && n>=0)) throw Error('Invalid historical total');
    if (micros!==review.deletedMicros || count!==review.deletedCount) throw Error('Historical totals mismatch');
    if (!sealed) importHistory(sql,accounts,values,review);
    registry.prepare('INSERT INTO account_inventory VALUES (1,?,?)').run(micros,count);
    if (upgrading) {
      for (const table of registryTables) {
        if (tableDigest(sql,table).sha256 !== tableDigest(registry,table).sha256)
          throw Error('Existing registry differs from approved frozen accounts: '+table);
      }
    }
    if (!sealed) sql.prepare('INSERT INTO account_cutover_review VALUES(1,?,?)').run(fingerprint,outputDigest(sql));
    sql.exec('COMMIT');
  } catch (e) { sql.exec('ROLLBACK'); throw e; } finally { comparison?.close(); }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  const [archive,sqlite,review] = process.argv.slice(2);
  if (!archive || !sqlite || !review) throw Error('Usage: node scripts/import-account-inventory.mjs inventory.json local.sqlite approved-review.json');
  const db = new DatabaseSync(sqlite);
  try {
    importInventory(db,JSON.parse(readFileSync(archive,'utf8')),JSON.parse(readFileSync(review,'utf8')));
    console.log(JSON.stringify({
      status:'verified',
      accounts:db.prepare('SELECT count(*) n FROM account_generation').get().n,
      histories:db.prepare('SELECT deleted,quarantined,count(*) n FROM conv_index GROUP BY deleted,quarantined').all(),
      pending:db.prepare('SELECT count(*) n,total(micros) micros FROM account_charge').get(),
      seal:db.prepare('SELECT input_hash,output_hash FROM account_cutover_review').get()
    }));
  } finally { db.close(); }
}
