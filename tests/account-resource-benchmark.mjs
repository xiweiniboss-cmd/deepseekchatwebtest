// Run from the repository root. MINIFLARE_MODULE can point to an external installation.
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { siteAssets } from './site-assets.mjs';
import { ACCOUNT_SCHEMA, CONVERSATION_TABLES } from '../_worker.js';
const { Miniflare } = createRequire(import.meta.url)(process.env.MINIFLARE_MODULE || 'miniflare');
const revision='5f8a59d24b0e7e9a580b7045fa97a7f2e6a7a117';
const baseline=execFileSync('git',['show',revision+':_worker.js'],{encoding:'utf8'});
const current=await readFile(new URL('../_worker.js',import.meta.url),'utf8');
for (const [label,source] of [['before',baseline],['after',current]]) {
  const worker=(await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'))).default;
  const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response()}}',compatibilityDate:'2025-09-01',d1Databases:['DB']});
  try {
    const db=await mf.getD1Database('DB');
    if(label==='after') {
      await db.batch([...ACCOUNT_SCHEMA,...CONVERSATION_TABLES].map(s=>db.prepare(s)));
      await db.prepare('INSERT INTO account_inventory(id) VALUES (1)').run();
    }
    const values=new Map();
    let counts;
    function tally(r) {
      counts.rows_read+=r.meta.rows_read;
      counts.rows_written+=r.meta.rows_written;
      counts.database_bytes=r.meta.size_after;
      return r;
    }
    function wrap(stmt) {
      return {stmt,bind:(...args)=>wrap(stmt.bind(...args)),run:async()=>tally(await stmt.run()),all:async()=>tally(await stmt.all())};
    }
    const env={DB:{prepare:q=>wrap(db.prepare(q)),batch:async ss=>(await db.batch(ss.map(s=>s.stmt))).map(tally)},
      FEEDBACK_KV:{
        async get(k){counts.get+=Array.isArray(k)?k.length:1;return Array.isArray(k)?new Map(k.map(n=>[n,values.get(n)??null])):values.get(k)??null;},
        async put(k,v){counts.put++;values.set(k,v);},
        async delete(k){counts.delete++;values.delete(k);},
        async list({prefix}){counts.list++;return {keys:[...values.keys()].filter(k=>k.startsWith(prefix)).map(name=>({name})),list_complete:true};}
      }};
    function reset(){counts={rows_read:0,rows_written:0,get:0,put:0,delete:0,list:0};}
    const bytes=()=>[...values].reduce((n,[k,v])=>n+Buffer.byteLength(k)+Buffer.byteLength(v),0);
    for(const [i,n] of [50,100,500,1000].entries()) {
      const name=['alice','betty','carol','doris'][i],g='g-fixture',u={ph:'fixture',g,sg:'epoch'};
      values.set((label==='before'?'sess_':'sess4_')+'token',JSON.stringify({u:name,g,sg:u.sg}));
      values.set('user_'+name,JSON.stringify(u));
      if (label==='after') {
        await db.batch([
          db.prepare("INSERT INTO account_generation(user_name,generation,epoch,pass_hash,state,legacy_key) VALUES(?,?,?,?,'active',1)").bind(name,g,u.sg,u.ph),
          db.prepare("INSERT INTO conv_migration(user_name,generation,status,updated_at) VALUES(?,?,'verified',0)").bind(name,g)
        ]);
      }
      const call=(path,body)=>worker.fetch(new Request('https://local.test'+path,{method:body?'POST':'GET',
        headers:{authorization:'Bearer token','content-type':'application/json'},body:body&&JSON.stringify(body)}),env);
      reset(); await call('/api/convs');
      for(let start=0;start<n;start+=100) {
        const batch=[];
        for(let j=start;j<Math.min(n,start+100);j++) {
          const id='conv'+String(j).padStart(5,'0'), key='convb_'+name+'_'+g+'_'+id+'_fixture';
          values.set(key,'[]');
          batch.push(db.prepare('INSERT INTO conv_index(user_name,generation,conv_id,updated_at,version,overflow,body_key) VALUES (?,?,?,?,1,?,?)')
            .bind(name,g,id,j,Number(j<n-50),key));
        }
        await db.batch(batch);
      }
      const query=source.match(/async function listIndexedConvs[^]*?prepare\(`([^`]+)`\)/)[1].replace('${CONV_KEEP}','50');
      const plan=(await db.prepare('EXPLAIN QUERY PLAN '+query).bind(name,g).all()).results.map(r=>r.detail);
      if(label==='after') {assert.ok(plan.some(s=>s.includes('conv_index_top50')));assert.ok(!plan.some(s=>s.includes('TEMP B-TREE')));}
      const result={label,n,plan};
      for(const op of ['list','save','read']) {
        reset();
        const r=op==='list'?await call('/api/convs'):op==='read'?await call('/api/conv?id=convextra'):await call('/api/conv',{id:'convextra',messages:[{role:'user',content:'hello'}]});
        assert.equal(r.status,200);
        if(op==='list') assert.equal((await r.json()).convs.length,50);
        result[op]={...counts,kv_bytes:bytes()};
        assert.equal(counts.list,0);
      }
      console.log(JSON.stringify(result));
    }
    const result={label,workload:'account'}, pending=[];
    Object.assign(env,{ASSETS:siteAssets,FEEDBACK_ADMIN_KEY:'fixture',DEEPSEEK_API_KEY:'local-mock'});
    const origin='https://fixture.test';
    let cookie='',token='';
    async function post(path,body) {
      return worker.fetch(new Request(origin+path,{method:'POST',headers:{
        origin,cookie,authorization:'Bearer '+token,'content-type':'application/json'
      },body:JSON.stringify(body)}),env,{waitUntil:p=>pending.push(p)});
    }
    const admin=await post('/api/admin/login',{key:'fixture'});
    cookie=admin.headers.get('set-cookie').split(';')[0];
    let generation;
    const network=globalThis.fetch;
    try {
      globalThis.fetch=async url=>{
        assert.equal(url,'https://api.deepseek.com/chat/completions');
        return new Response('data: {"usage":{"prompt_tokens":30,"completion_tokens":9,"total_tokens":39}}\n\ndata: [DONE]\n\n');
      };
      for(const op of ['register','login','chat','delete']) {
        reset(); const initial=bytes(); let response;
        if(op==='register' || op==='login') {
          response=await post('/api/auth',{action:op,username:'eva',password:'123'});
          assert.equal(response.status,200);
          token=(await response.json()).token;
          generation=JSON.parse(values.get((label==='before'?'sess_':'sess4_')+token)).g;
        } else if(op==='chat') {
          response=await post('/api/chat',{messages:[{role:'user',content:'hello'}]});
          assert.equal(response.status,200);
          await response.text(); await Promise.all(pending.splice(0));
        } else {
          response=await post('/api/admin/delete-user',{user:'eva',generations:{eva:generation}});
          assert.equal(response.status,200); assert.equal((await response.json()).deleted,1);
        }
        result[op]={...counts,kv_bytes_delta:bytes()-initial};
      }
    } finally { globalThis.fetch=network; }
    console.log(JSON.stringify(result));
  } finally { await mf.dispose(); }
}
