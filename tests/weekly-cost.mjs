import { loadWorker } from './worker-module.mjs';
// Run from the checkout root. Only synthetic accounts and a local D1 emulator.
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {siteAssets} from './site-assets.mjs';
const {Miniflare}=createRequire(import.meta.url)(process.env.MINIFLARE_MODULE || 'miniflare');
const after=readFileSync('_worker.js','utf8');
const main=after.includes('const ACCOUNT_SCHEMA');
const base=main?'76f1a1a':'9735ad0';
const before=execFileSync('git',['show',base+':_worker.js'],{encoding:'utf8'});
for(const [version,src] of [[base,before],['fixed',after]]){
  const mod = await loadWorker('ensureConvDb', version, src);
  const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response()}}',compatibilityDate:'2025-09-01',d1Databases:['DB']});
  const original=globalThis.fetch;
  try{
    const db=await mf.getD1Database('DB');
    const kv=new Map([['user_demo',JSON.stringify({g:'g',ph:'fixture'})],
      [main?'sess4_test':'sess_test',JSON.stringify({u:'demo',g:'g',sg:''})]]);
    const bytes=()=>[...kv].reduce((n,[k,v])=>n+Buffer.byteLength(k)+Buffer.byteLength(v),0);
    let stats,previous,storage;
    function reset(){stats={sql:0,read:0,written:0};previous=bytes();}
    function report(op){console.log(JSON.stringify({version,op,...stats,storage,kvDelta:bytes()-previous}));}
    function tally(r){
      stats.sql++;stats.read+=r.meta.rows_read;stats.written+=r.meta.rows_written;storage=r.meta.size_after;
      return r;
    }
    function wrap(stmt){
      return {stmt,bind:(...args)=>wrap(stmt.bind(...args)),run:async()=>tally(await stmt.run()),all:async()=>tally(await stmt.all())};
    }
    const env={DB:{prepare:q=>wrap(db.prepare(q)),batch:async ss=>(await db.batch(ss.map(s=>s.stmt))).map(tally)},
      FEEDBACK_KV:{get:async k=>kv.get(k)??null,put:async(k,v)=>kv.set(k,v),delete:async k=>kv.delete(k)},
      ASSETS:siteAssets,DEEPSEEK_API_KEY:'local-fixture'};
    reset();await mod.ensureConvDb(env.DB);report('schema');
    if(main)await db.batch([
      db.prepare('INSERT INTO account_inventory(id) VALUES(1)'),
      db.prepare("INSERT INTO account_generation(user_name,generation,epoch,pass_hash,state,legacy_key) VALUES('demo','g','','fixture','active',1)"),
      db.prepare("INSERT INTO conv_migration(user_name,generation,status,updated_at) VALUES('demo','g','verified',0)")]);
    globalThis.fetch=async url=>{
      assert.equal(url,'https://api.deepseek.com/chat/completions');
      return new Response('data: {"usage":{"prompt_tokens":30,"completion_tokens":9,"total_tokens":39}}\n\ndata: [DONE]\n\n');
    };
    async function call(chat,status=200){
      const pending=[];
      const r=await mod.default.fetch(new Request('https://local.test/api/'+(chat?'chat':'user/balance'),{
        method:chat?'POST':'GET',headers:{authorization:'Bearer test','content-type':'application/json'},
        body:chat?JSON.stringify({messages:[{role:'user',content:'hello'}]}):undefined
      }),env,{waitUntil:p=>pending.push(p)});
      const body=await r.text();assert.equal(r.status,status,body);await Promise.all(pending);
      if (!chat) {
        const balance = JSON.parse(body);
        assert.equal(balance.estimated, false);
        return balance.limitMicros;
      }
    }
    reset();const limit = await call(false);report('empty');
    reset();await call(true);report('success');
    if(!main)assert.ok(kv.has('tokens_demo'));
    for(const n of [100,500]){
      for(let start=n===100?0:100;start<n;start+=100)
        await db.batch(Array.from({length:100},(_,i)=>db.prepare(main?
          "INSERT INTO account_charge(user_name,generation,started,receipt,micros,searched,status) VALUES('demo','g',?,?,1,0,'actual')":
          "INSERT INTO chat_weekly_receipt VALUES('demo','g',?,?,1,'actual')").bind(Date.now(),'seed'+(start+i))));
      reset();await call(false);report('read+'+n);
    }
    await db.prepare("INSERT INTO chat_weekly_receipt VALUES('demo','g',?,'exhausted',?,'actual')").bind(Date.now(),limit).run();
    reset();await call(true,429);report('denied');
  }finally{globalThis.fetch=original;await mf.dispose();}
}
