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

// Recompute every signed change on the frozen copy. Never use a matching
// administrator total or a pre-existing seal as a substitute for evidence.
function auditDeleted(sql,legacy,review,owners,ids,markers) {
  const entries=new Map(), retirements=new Map(), captured=new Map();
  const base={c6:legacy.c6 ?? 0,n:legacy.n ?? 0};
  const tables=['deleted_total','deleted_entry'];
  const present=tables.filter(t=>sql.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t));
  const fail=id=>{throw Error('Deleted ledger reconciliation required: '+id);};
  let total=base;
  if (present.length || tables.some(t=>review.tables?.[t])) {
    if (present.length!==2) fail('incomplete production snapshot');
    for (const table of tables) {
      const expected=review.tables?.[table], actual=tableDigest(sql,table);
      if (!expected || actual.count!==expected.count || actual.sha256!==expected.sha256) fail(table);
    }
    const totals=sql.prepare('SELECT * FROM deleted_total').all();
    if (totals.length) {
      total=totals[0];
      if (totals.length!==1 || total.id!==1 || total.base_c6!==base.c6 || total.base_n!==base.n ||
          !amount(total.c6) || !amount(total.n)) fail('historical base');
    }
    let c6=BigInt(base.c6), n=BigInt(base.n);
    const tombstone=sql.prepare('SELECT 1 FROM conv_retired_generation WHERE user_name=? AND generation IN (?,?)');
    for (const row of sql.prepare('SELECT * FROM deleted_entry').iterate()) {
      const {receipt:id,username:user,generation:g,source,estimate,actual,included,started}=row;
      const account=user+'_'+g;
      if (!totals.length || entries.has(id) || !/^[a-z]{1,8}$/.test(user) ||
          !/^[a-zA-Z0-9-]{1,100}$/.test(g) || g==='g0' || !tombstone.get(user,g,g==='legacy'?'g0':g) ||
          ![estimate,included,started].every(amount) || (actual!==null && !amount(actual)) ||
          ![0,1].includes(row.n) || (source!=='retire' && row.n)) fail(id);
      entries.set(id,row);
      if (source==='retire') {
        if (id!=='adel_'+account || actual===null || estimate || included || (!row.n && actual)) fail(id);
        retirements.set(account,actual);
      } else if (source==='fold') {
        if ((id!=='fold_'+account && !(g==='legacy' && id==='fold_'+user+'_g0')) ||
            actual!==0 || estimate || included || !/^[a-f0-9]{64}$/.test(row.revision)) fail(id);
      } else {
        if (!id.startsWith('pend_'+user+'_') || id.length<=user.length+6 ||
            (owners.has(id) && owners.get(id)!==g) || !['pending','promoted','actual','prior','late','legacy'].includes(source)) fail(id);
        if (source==='prior' && (actual!==null || included!==estimate)) fail(id);
        if (source==='actual' || source==='promoted') {
          if (included!==(source==='actual'?actual:estimate)) fail(id);
          captured.set(account,(captured.get(account) || 0n)+BigInt(included));
        }
        if (['pending','late'].includes(source) && included) fail(id);
        if (source==='legacy' && included!==0 && included!==estimate && included!==legacy.pp?.[id]?.c) fail(id);
        if (source!=='legacy' && (legacy.st?.[id]!=null || legacy.pp?.[id]!=null)) fail(id);
        owners.set(id,g);
        ids.add(id);
      }
      c6+=BigInt(actual ?? estimate)-BigInt(included);
      n+=BigInt(row.n);
    }
    for (const row of entries.values()) {
      if (!['pending','promoted','actual','prior','late'].includes(row.source)) continue;
      const account=row.username+'_'+row.generation;
      if (!retirements.has(account) || (captured.get(account) || 0n)>BigInt(retirements.get(account))) fail(row.receipt);
    }
    if (c6!==BigInt(total.c6) || n!==BigInt(total.n)) fail('replayed total');
  }
  for (const {account,marker} of markers) {
    if (marker.v!==2) continue;
    if (!retirements.has(account)) fail(account);
    for (const id of marker.p || []) if (entries.get(id)?.source!=='pending') fail(id);
    for (const id of marker.s || []) if (!['actual','promoted','prior'].includes(entries.get(id)?.source)) fail(id);
  }
  return {entries,total};
}

// In the old KV ledger pp.c is the actual, but the prepaid amount and a
// possibly lost refund cannot be inferred from the aggregate. Require an
// independently reconciled opening balance and a per-ID replacement record.
function auditLegacyActuals(legacy,markers,weekly,entries,owners,review) {
  const actuals=new Set(Object.keys(legacy.pp || {})), prepaid=new Set();
  for (const {marker} of markers) if (marker.v!==2)
    for (const id of marker.p || []) prepaid.add(id);
  for (const [id,w] of weekly)
    if (owners.has(id) && !entries.has(id) && w.status==='actual') actuals.add(id);
  if (!actuals.size) return;
  const proof=review.deletedLegacy;
  if (!amount(proof?.beforeMicros) || !record(proof.actuals) || Object.keys(proof.actuals).length!==actuals.size)
    throw Error('Missing independent deleted actuals');
  let sum=BigInt(proof.beforeMicros);
  for (const id of actuals) {
    const p=proof.actuals[id], w=weekly.get(id);
    if (!owners.has(id) || !amount(p?.actual) || !amount(p.included) || p.generation!==owners.get(id) ||
        (prepaid.has(id) && (!amount(p.estimate) || p.included!==p.estimate)) ||
        (legacy.pp?.[id] && legacy.pp[id].c!==p.actual) ||
        (w && (w.status!=='actual' || w.micros!==p.actual || w.started!==p.started)))
      throw Error('Deleted actual conflict: '+id);
    sum+=BigInt(p.actual)-BigInt(p.included);
  }
  if (sum!==BigInt(legacy.c6)) throw Error('Historical deleted adjustments mismatch');
}

// pp.c is the reservation, not the actual amount. Historical pp.t is a
// settlement timestamp, not the start time. Never infer one from the other.
function auditWeekly(sql, values, users, retired, review, entries) {
  const has = name => sql.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
  const problems = [];
  const rows = new Map();
  const fail = (id,reason) => problems.push({receipt:id,reason});
  for (const key of Object.keys(values))
    if (key.startsWith('weekly_actual_')) fail(key,'KV actual awaiting D1 replay');
  const table='chat_weekly_receipt';
  if (has(table)) {
    for (const w of sql.prepare('SELECT * FROM chat_weekly_receipt').all()) {
      const {user_name:name,generation:g,receipt:id,started,micros,status}=w;
      if (rows.has(id)) fail(id,'duplicate weekly receipt');
      rows.set(id,w);
      if (!id.startsWith('pend_'+name+'_') || !amount(started) || !amount(micros) ||
          !['pending','estimated','actual'].includes(status)) {
        fail(id,'invalid weekly identity, time, amount or status');
        continue;
      }
      const owner=users.get(name);
      if (retired.has(id)) {
        if (retired.get(id)!==(g==='g0'?'legacy':g) || owner?.aliases.includes(g))
          fail(id,'retired generation conflict');
        const e=entries.get(id);
        if (e && (e.started!==started || (status==='actual' ? e.actual!==micros
          : e.actual!==null || e.estimate!==micros || e.source==='prior')))
          fail(id,'deleted receipt time, amount or status conflict');
        continue;
      }
      if (!owner || owner.g!==g) { fail(id,'weekly owner or generation mismatch'); continue; }
      let md;
      try { if (Object.hasOwn(values,id)) md=JSON.parse(values[id]); }
      catch { fail(id,'invalid pending metadata'); continue; }
      const pp=owner.usage?.v2?.pp?.[id], st=owner.usage?.v2?.st?.[id];
      const entry=pp ?? st;
      if (md && (md.t!==started || !owner.aliases.includes(Object.hasOwn(md,'g')?md.g:'g0')))
        fail(id,'reservation start or generation mismatch');
      if (entry?.t!==undefined && entry.t<started) fail(id,'settlement predates request');
      if (entry?.started!==undefined && entry.started!==started) fail(id,'settlement start mismatch');
      if (pp!=null) {
        if (status!=='actual') fail(id,'actual KV receipt has no confirmed weekly actual');
        if (pp.actual!==undefined && pp.actual!==micros) fail(id,'actual amounts disagree');
        if (pp.actual===undefined && review.weeklyActual?.[id]!==micros)
          fail(id,'historical pp only proves the estimate, verify actual independently');
      } else if (status==='actual') {
        // A missing pp alone cannot prove the cumulative base excludes this
        // charge. Require independent per-ID confirmation before adding it.
        if (st!=null || !md || review.unbookedActual?.[id]!==micros)
          fail(id,'confirm actual and whether already included in lifetime base');
      } else if (st!=null) {
        if ((record(st)?st.c:st)!==micros) fail(id,'promoted estimate differs');
      } else if (!md || md.c6!==micros || status!=='pending') {
        fail(id,'missing or conflicting pending estimate');
      }
    }
  }
  if (has('weekly_job')) {
    for (const j of sql.prepare('SELECT * FROM weekly_job').all()) {
      const w=rows.get(j.receipt);
      if (j.payload!==null || j.due!==null || j.applied!==0)
        fail(j.receipt,'unfinished production settlement');
      else if (!w || w.user_name!==j.username || w.generation!==j.generation || w.started!==j.started ||
          w.status!=='estimated' || w.micros!==j.promoted)
        fail(j.receipt,'promoted estimate does not match weekly row');
      else if (users.get(j.username)?.usage?.v2?.st?.[j.receipt]==null && !retired.has(j.receipt))
        fail(j.receipt,'missing promoted estimate');
    }
  }
  for (const id of Object.keys(review.unbookedActual || {})) {
    const w=rows.get(id), v=users.get(w?.user_name)?.usage?.v2;
    if (w?.status!=='actual' || !Object.hasOwn(values,id) || retired.has(id) || v?.pp?.[id]!=null || v?.st?.[id]!=null)
      fail(id,'unbooked approval contradicts settlement state');
  }
  const expected=review.tables?.[table];
  if (rows.size || expected) {
    const actual=has(table) && tableDigest(sql,table);
    if (!expected || expected.count!==actual.count || expected.sha256!==actual.sha256)
      fail(table,'frozen weekly snapshot mismatch');
  }
  if (problems.length) throw Error('Weekly reconciliation required: '+JSON.stringify(problems));
  return rows;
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
    if ('pp' in legacyDeleted && !record(legacyDeleted.pp)) throw Error('Invalid deleted actual ledger');
    for (const [id,v] of Object.entries(legacyDeleted.pp || {})) {
      if (!amount(v?.c) || !amount(v?.t) || deletedReceipts.has(id)) throw Error('Deleted actual conflict: '+id);
      deletedReceipts.add(id);
    }
    for (const [key,value] of Object.entries(legacyDeleted.st || {})) {
      if (!(amount(value) || record(value) && amount(value.c) && amount(value.t)))
        throw Error('Invalid deleted receipt: '+key);
    }
    // Old deletion markers also record receipt IDs folded into retired balances.
    // A contradictory active owner requires reconciliation even if its review totals match.
    const retiredOwners = new Map(), markers=[];
    for (const [key,raw] of Object.entries(values)) {
      if (!key.startsWith('udel_')) continue;
      const marker=JSON.parse(raw);
      const parts = /^udel_([a-z]{1,8})_([a-zA-Z0-9-]{1,100})$/.exec(key);
      if (!parts || !record(marker)) throw Error('Invalid retired billing marker: '+key);
      const [,name,generation] = parts;
      const owner = generation === 'g0' ? 'legacy' : generation;
      markers.push({account:name+'_'+owner,marker});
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
    const {entries,total}=auditDeleted(sql,legacyDeleted,review,retiredOwners,deletedReceipts,markers);
    const charge = registry.prepare(`INSERT INTO account_charge(user_name,generation,receipt,started,model,micros,searched,status)
      VALUES (?,?,?,?,?,?,0,?)`);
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
      users.set(name,{g,usage,aliases,pendingCount:0,pendingMicros:0,actualCount:0,actualMicros:0});
    }
    const weekly=auditWeekly(sql,values,users,retiredOwners,review,entries);
    auditLegacyActuals(legacyDeleted,markers,weekly,entries,retiredOwners,review);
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
          const w=weekly.get(key);
          const status=w?.status==='actual' ? 'actual' : 'estimated';
          const micros=w?.micros ?? md.c6;
          charge.run(name,owner.g,key,md.t,md.m || '',micros,status);
          expectedCharges.set(key,{name,g:owner.g,micros,started:md.t,status});
          if (status==='actual') { owner.actualCount++; owner.actualMicros+=micros; }
          else { owner.pendingCount++; owner.pendingMicros+=micros; }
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
          r.micros!==expected.micros || r.started!==expected.started || r.status!==expected.status)
        throw Error('Imported charge mismatch: '+r.receipt);
      expectedCharges.delete(r.receipt);
    }
    if (expectedCleanup.size || expectedCharges.size) throw Error('Imported cleanup or charge rows missing');
    for (const [name,owner] of users) {
      const totals = review.billing?.[name];
      const settled = Object.keys(owner.usage?.v2?.pp || {}).length + Object.keys(owner.usage?.v2?.st || {}).length;
      const account = registry.prepare('SELECT base_usage,amount,estimated FROM account_generation WHERE user_name=? AND generation=?')
        .get(name,owner.g);
      if (!account || account.amount!==owner.pendingMicros+owner.actualMicros || account.estimated!==owner.pendingCount ||
          account.base_usage!==(values['tokens_'+name] ?? null)) throw Error('Imported account balances differ: '+name);
      if (!totals || totals.settled!==settled || totals.baseMicros!==(owner.usage?.v2?.c6 ?? 0) ||
          !amount(account.amount) || (totals.actualCount??0)!==owner.actualCount || (totals.actualMicros??0)!==owner.actualMicros ||
          totals.pendingCount!==owner.pendingCount || totals.pendingMicros!==owner.pendingMicros)
        throw Error('Independent billing totals mismatch: '+name);
    }
    const micros=total.c6, count=total.n;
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
      pending:db.prepare("SELECT count(*) n,coalesce(sum(micros),0) micros FROM account_charge WHERE status<>'actual'").get(),
      actual:db.prepare("SELECT count(*) n,coalesce(sum(micros),0) micros FROM account_charge WHERE status='actual'").get(),
      seal:db.prepare('SELECT input_hash,output_hash FROM account_cutover_review').get()
    }));
  } finally { db.close(); }
}
