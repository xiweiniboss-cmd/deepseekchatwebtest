// Local D1 emulator only. The input is the synthetic copy emitted by frozen-cutover.test.mjs.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
const {Miniflare} = createRequire(import.meta.url)(process.env.MINIFLARE_MODULE || 'miniflare');
const sql = new DatabaseSync(process.argv[2],{readOnly:true});
const mf = new Miniflare({modules:true,script:'export default {fetch(){return new Response()}}',
  compatibilityDate:'2025-09-01',d1Databases:['DB']});
const source = readFileSync(new URL('../_worker.js',import.meta.url),'utf8');
const worker = i=>import('data:text/javascript;base64,'+Buffer.from(source).toString('base64')+'#'+i);
try {
  const db=await mf.getD1Database('DB');
  let counters,bytes;
  function reset(){counters={sql:0,failedSql:0,rowsRead:0,rowsWritten:0,kvKeysRead:0,kvList:0,kvPut:0,kvDelete:0};}
  function tally(result) {
    counters.sql++;
    counters.rowsRead+=result.meta.rows_read;
    counters.rowsWritten+=result.meta.rows_written;
    bytes=result.meta.size_after;
    return result;
  }
  reset();
  const initial=(await db.prepare('SELECT 1').run()).meta.size_after;
  const schema=sql.prepare("SELECT type,name,sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'").all();
  // Restore counters as materialized values before installing billing triggers.
  for(const t of schema.filter(r=>r.type==='table')) {
    tally(await db.prepare(t.sql).run());
    if (t.name==='account_inventory') continue;
    const rows=sql.prepare('SELECT * FROM '+t.name).all();
    for(let i=0;i<rows.length;i+=75) {
      const batch=rows.slice(i,i+75).map(row=>db.prepare('INSERT INTO '+t.name+' VALUES ('+Object.keys(row).map(()=>'?').join(',')+')').bind(...Object.values(row)));
      (await db.batch(batch)).forEach(tally);
    }
  }
  for(const t of schema.filter(r=>r.type!=='table')) tally(await db.prepare(t.sql).run());
  const restored=tally(await db.prepare(`SELECT count(*) n,sum(deleted) deleted,
    (SELECT count(*) FROM account_generation) accounts,(SELECT sum(micros) FROM account_charge) pendingMicros
    FROM conv_index`).run()).results[0];
  assert.deepEqual(restored,{n:5100,deleted:100,accounts:100,pendingMicros:400});
  const seal=sql.prepare('SELECT id,deleted_micros,deleted_count FROM account_inventory').get();
  tally(await db.prepare('INSERT INTO account_inventory VALUES(?,?,?)').bind(seal.id,seal.deleted_micros,seal.deleted_count).run());
  console.log('Synthetic D1 restore',counters,{storageDelta:bytes-initial});
  async function execute(s,method) {
    try {return tally(await s[method]());}
    catch(error){counters.sql++;counters.failedSql++;throw error;}
  }
  function wrap(s) {
    return {bind:(...a)=>wrap(s.bind(...a)),run:()=>execute(s,'run'),all:()=>execute(s,'all')};
  }
  const env={DB:{prepare:q=>wrap(db.prepare(q))},FEEDBACK_KV:{
    async get(k) {
      counters.kvKeysRead++;
      if(k.startsWith('sess4_')) return JSON.stringify({u:k.slice(6),g:'legacy',sg:''});
      if(k.startsWith('user_')) return JSON.stringify({ph:'a'.repeat(64)});
      throw Error('Unexpected read');
    },
    async list(){counters.kvList++;throw Error('unexpected list');},
    async put(){counters.kvPut++;throw Error('unexpected write');},
    async delete(){counters.kvDelete++;throw Error('unexpected delete');}
  }};
  const names=sql.prepare('SELECT user_name FROM account_generation').all().map(r=>r.user_name);
  async function list(w,name) {
    const r=await w.default.fetch(new Request('https://local.test/api/convs',{headers:{authorization:'Bearer '+name}}),env);
    assert.equal((await r.json()).convs.length,50);
  }
  const first=await worker('one');
  reset();
  for(const name of names) await list(first,name);
  console.log('100 lists including cold initialization',counters);
  const isolates=await Promise.all(Array.from({length:42},(_,i)=>worker(i)));
  reset();
  await Promise.all(isolates.map((w,i)=>list(w,names[i])));
  console.log('42 cold isolates',counters);
  reset();
  await Promise.all(isolates.map((w,i)=>list(w,names[i])));
  console.log('42 warm isolates',counters);
} finally {sql.close();await mf.dispose();}
