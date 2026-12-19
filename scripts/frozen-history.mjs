import { createHash } from 'node:crypto';

export const digest = value => createHash('sha256').update(value).digest('hex');
const tables = ['conv_index','conv_legacy_claim','conv_retired_generation','conv_migration','conv_body_gc'];
const equivalent = (a,b) => a === b || ['g0','legacy'].includes(a) && ['g0','legacy'].includes(b);
const integer = n => Number.isSafeInteger(n) && n >= 0;

export function tableDigest(db, table) {
  const rows = db.prepare('SELECT * FROM '+table).all().map(row=>JSON.stringify(row)).sort();
  return {count:rows.length,sha256:digest(JSON.stringify(rows))};
}

export function checkSnapshot(db, accounts, values, review) {
  if (!review || !Array.isArray(review.history) || !review.keys || !review.owners ||
      review.accountsSha256 !== digest(JSON.stringify(accounts))) throw Error('Missing independent roster or frozen snapshot review');
  const keys = Object.keys(values);
  if (keys.length !== Object.keys(review.keys).length) throw Error('Snapshot key count mismatch');
  for (const key of keys) {
    if (typeof values[key] !== 'string' || digest(values[key]) !== review.keys[key])
      throw Error('Snapshot key checksum mismatch: '+key);
  }
  for (const table of tables) {
    const expected = review.tables?.[table], actual = tableDigest(db,table);
    if (!expected || expected.count !== actual.count || expected.sha256 !== actual.sha256)
      throw Error('Frozen D1 snapshot mismatch: '+table);
  }
}

export function importHistory(db, accounts, values, review) {
  const issues = [];
  const pending = (id, reason) => issues.push({id,reason});
  const users = new Map(accounts.map(a=>[a.name,a.generation]));
  const rows = new Map();
  const historicalKeys = new Set();
  const retained = new Set();
  const gc = new Map(db.prepare('SELECT * FROM conv_body_gc').all().map(r=>[r.body_key,r.reason]));
  const claims = new Map(db.prepare('SELECT * FROM conv_legacy_claim').all().map(r=>[r.user_name,r.generation]));
  const identity = (name,id) => name+'/'+id;
  for (const r of review.history) {
    const key = identity(r.name,r.id);
    if (typeof r.id!=='string' || !users.has(r.name) || r.generation !== users.get(r.name) || !/^[a-z0-9]{5,20}$/.test(r.id) ||
        rows.has(key) || !integer(r.version) || !integer(r.t) || typeof r.deleted !== 'boolean' ||
        r.quarantined !== false) {
      pending(key,'Unconfirmed identity, state or version');
      continue;
    }
    rows.set(key,r);
  }
  const indexed = new Map();
  const seenBodies = new Map();
  const referenced = new Set();
  for (const old of db.prepare('SELECT * FROM conv_index').all()) {
    const {user_name:name,generation,conv_id:id} = old;
    const key = identity(name,id), expected = rows.get(key);
    if (old.body_key) {
      const owner = [name,['g0','legacy'].includes(generation)?'legacy':generation,id].join('/');
      if (seenBodies.has(old.body_key) && seenBodies.get(old.body_key)!==owner)
        pending(old.body_key,'Multiple D1 owners');
      seenBodies.set(old.body_key,owner);
      referenced.add(old.body_key);
    }
    if (!integer(old.version) || !integer(old.updated_at) || ![0,1].includes(old.deleted) || ![0,1].includes(old.quarantined))
      pending(key,'Malformed D1 index state');
    if (!equivalent(users.get(name),generation)) {
      if (old.deleted===1 && db.prepare('SELECT 1 FROM conv_retired_generation WHERE user_name=? AND generation=?').get(name,generation)) continue;
      pending(key,'D1 index has no confirmed owner');
      continue;
    }
    if (indexed.has(key) || !expected || (old.quarantined && review.resolvedQuarantine?.[key]!==true) || (old.deleted && !expected.deleted) ||
        old.version !== expected.version || old.body_key !== expected.bodyKey || old.updated_at !== expected.t)
      pending(key,'Existing index conflicts with approved row');
    indexed.set(key,old);
  }
  for (const key of Object.keys(values)) {
    if (!/^(hist|convs|conv|convdel|convb)_/.test(key)) continue;
    const [kind,name,id] = key.split('_');
    if (kind!=='convb' && !/^(?:(?:hist|convs)_[a-z]{1,8}|(?:conv|convdel)_[a-z]{1,8}_[a-z0-9]{5,20})$/.test(key))
      pending(key,'Malformed legacy key');
    if (kind==='convb') {
      const version = /^convb_([a-z]{1,8})_([a-zA-Z0-9-]+)_([a-z0-9]{5,20})_[a-z0-9]+$/.exec(key);
      if (!version) pending(key,'Malformed version key');
      if (!referenced.has(key) && !gc.has(key)) {
        const row = rows.get(identity(name,version?.[3]));
        if (!row || !equivalent(row.generation,version?.[2]) || review.superseded?.[key]!==row.bodyKey)
          pending(key,'Unreferenced version needs review');
      }
      continue;
    }
    const g = users.get(name);
    if (Object.hasOwn(review.retainedRetired || {},key)) {
      const owner = review.retainedRetired[key];
      const retired = db.prepare('SELECT generation FROM conv_retired_generation WHERE user_name=?').all(name);
      if (!equivalent(g,owner) && equivalent(review.owners[key],owner) && retired.some(r=>equivalent(r.generation,owner))) {
        if (gc.has(key)) pending(key,'Retained retired body conflicts with GC');
        retained.add(key);
        continue;
      }
      pending(key,'Unverified retained retired key');
    }
    historicalKeys.add(name);
    if (!g || !equivalent(review.owners[key],g) || (claims.has(name) && !equivalent(claims.get(name),g))) {
      pending(key,'Unconfirmed legacy ownership');
      continue;
    }
    if (kind==='hist') {
      let messages;
      try {messages=JSON.parse(values[key]);} catch {pending(key,'Invalid single-conversation JSON');}
      if (Array.isArray(messages) && !messages.length && !rows.has(identity(name,'legacyhist'))) continue;
      if (Object.hasOwn(values,'conv_'+name+'_legacyhist') && values[key]!==values['conv_'+name+'_legacyhist'])
        pending(key,'Conflicting single-conversation and legacyhist bodies');
    }
    if (kind==='convs') {
      let summary;
      try {summary=JSON.parse(values[key]);} catch {}
      if (!Array.isArray(summary)) {
        pending(key,'Invalid conversation summary');
        continue;
      }
      for (const entry of summary) if (!rows.has(identity(name,entry?.id))) pending(key,'Unexpected summary ID '+entry?.id);
    } else {
      const row = rows.get(identity(name,kind==='hist'?'legacyhist':id));
      if (!row || (kind==='convdel' && !row.deleted)) pending(key,'Missing approved record or deletion conflict');
    }
  }
  for (const row of db.prepare('SELECT user_name,generation FROM conv_migration').all()) {
    if (!equivalent(users.get(row.user_name),row.generation) &&
        !db.prepare('SELECT 1 FROM conv_retired_generation WHERE user_name=? AND generation=?').get(row.user_name,row.generation))
      pending(row.user_name+'/'+row.generation,'Migration row has no confirmed generation');
  }
  for (const key of gc.keys()) {
    if (!/^(?:convb_[a-z]{1,8}_[a-zA-Z0-9-]+_[a-z0-9]{5,20}_[a-z0-9]+|hist_[a-z]{1,8}|conv_[a-z]{1,8}_[a-z0-9]{5,20})$/.test(key))
      pending(key,'Unexpected GC target');
  }
  const add = db.prepare(`INSERT INTO conv_index(user_name,generation,conv_id,title,updated_at,version,deleted,body_key,think,web)
    VALUES(?,?,?,?,?,?,?,?,?,?)`);
  for (const [key,r] of rows) {
    const old = indexed.get(key);
    const canonical = [r.name,['g0','legacy'].includes(r.generation)?'legacy':r.generation,r.id].join('/');
    if (seenBodies.has(r.bodyKey) && seenBodies.get(r.bodyKey)!==canonical) pending(key,'Body belongs to another generation');
    if (retained.has(r.bodyKey)) pending(key,'Body retained for retired owner');
    if (!old && gc.has(r.bodyKey)) pending(key,'New pointer targets GC-listed body');
    if (!old && r.version!==0) pending(key,'Missing D1 version');
    if (r.bodyKey!==null) {
      const legacyKey = 'conv_'+r.name+'_'+r.id;
      const validVersionKey = /^convb_([a-z]{1,8})_([a-zA-Z0-9-]+)_([a-z0-9]{5,20})_[a-z0-9]+$/.exec(r.bodyKey);
      const versionOwned = validVersionKey && old && validVersionKey[1]===r.name &&
        equivalent(validVersionKey[2],r.generation) && validVersionKey[3]===r.id;
      if (!versionOwned && (r.version!==0 || (r.bodyKey!==legacyKey && !(r.id==='legacyhist' && r.bodyKey==='hist_'+r.name))))
        pending(key,'Body pointer ownership mismatch');
    }
    if (!r.deleted) {
      const raw = values[r.bodyKey];
      if (gc.has(r.bodyKey) || !r.bodyKey || typeof raw!=='string' || digest(raw)!==r.sha256 ||
          (old?.last_save_hash && old.last_save_hash!==r.sha256)) {
        pending(key,'Missing, GC-listed or mismatched active body');
        continue;
      }
      let messages;
      try { messages = JSON.parse(raw); } catch {}
      if (!Array.isArray(messages) || !messages.length || messages.some(m=>!m ||
          !['user','assistant','system'].includes(m.role) || !(typeof m.content==='string' || Array.isArray(m.content))))
        pending(key,'Invalid conversation messages');
    }
    if (issues.length) continue;
    if (!old) add.run(r.name,r.generation,r.id,r.title || '旧对话',r.t,r.version,Number(r.deleted),r.bodyKey,r.think || '',Number(!!r.web));
    else if (old.generation!==r.generation || old.deleted!==Number(r.deleted) || old.quarantined)
      db.prepare('UPDATE conv_index SET generation=?,deleted=?,quarantined=0 WHERE user_name=? AND generation=? AND conv_id=?')
        .run(r.generation,Number(r.deleted),r.name,old.generation,r.id);
  }
  if (issues.length) throw Error(JSON.stringify({status:'quarantined',issues}));
  for (const a of accounts) {
    if (historicalKeys.has(a.name) && !claims.has(a.name)) db.prepare('INSERT INTO conv_legacy_claim VALUES(?,?)').run(a.name,a.generation);
    const expected = review.history.filter(r=>r.name===a.name);
    const counts = db.prepare('SELECT count(*) n,total(deleted) d FROM conv_index WHERE user_name=? AND generation=?').get(a.name,a.generation);
    if (counts.n!==expected.length || counts.d!==expected.filter(r=>r.deleted).length) throw Error('Index count mismatch: '+a.name);
    db.prepare(`INSERT INTO conv_migration(user_name,generation,status,updated_at) VALUES(?,?,'verified',?)
      ON CONFLICT(user_name,generation) DO UPDATE SET status='verified',cursor=NULL,updated_at=excluded.updated_at`).run(a.name,a.generation,Date.now());
  }
}
