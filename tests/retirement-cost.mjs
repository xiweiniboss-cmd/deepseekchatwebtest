// From the compatibility worktree, Node 24 + local Miniflare 4. No service bindings.
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {siteAssets} from './site-assets.mjs';
const {Miniflare}=createRequire(import.meta.url)(process.env.MINIFLARE_MODULE || 'miniflare');
const origin='https://local.test';
for (const version of ['9735ad0','e596294','fixed','e90a7dd']) {
  const src=version==='fixed'?readFileSync('_worker.js','utf8'):execFileSync('git',['show',version+':_worker.js'],{encoding:'utf8'});
  const expose=version==='9735ad0'?'export {recordUsage};':version==='e90a7dd'?'':'export {finishWeekly};';
  const mod=await import('data:text/javascript;base64,'+Buffer.from(src+'\n'+expose).toString('base64'));
  const main=!!mod.ACCOUNT_SCHEMA;
  const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response()}}',
    compatibilityDate:'2025-09-01',d1Databases:['DB']});
  try {
    const db=await mf.getD1Database('DB'), values=new Map();
    if (main) {
      await db.batch([...mod.ACCOUNT_SCHEMA,...mod.CONVERSATION_TABLES].map(s=>db.prepare(s)));
      await db.prepare('INSERT INTO account_inventory(id) VALUES (1)').run();
    }
    let counts,token='',cookie='',fail=false;
    const reset=()=>counts={get:0,keys:0,put:0,delete:0,list:0,sql:0,read:0,written:0};
    const report=op=>console.log(JSON.stringify({version,op,...counts}));
    function tally(result) {
      counts.sql++;
      counts.read+=result.meta.rows_read;
      counts.written+=result.meta.rows_written;
      return result;
    }
    const wrap=stmt=>({stmt,bind:(...a)=>wrap(stmt.bind(...a)),run:async()=>tally(await stmt.run()),all:async()=>tally(await stmt.all())});
    const env={ASSETS:siteAssets,FEEDBACK_ADMIN_KEY:'fixture',
      DB:{prepare:q=>wrap(db.prepare(q)),batch:async ss=>(await db.batch(ss.map(s=>s.stmt))).map(tally)},
      FEEDBACK_KV:{
        async get(k){
          counts.get++; counts.keys+=Array.isArray(k)?k.length:1;
          return Array.isArray(k)?new Map(k.map(n=>[n,values.get(n)??null])):values.get(k)??null;
        },
        async put(k,v){counts.put++;values.set(k,v);},
        async delete(k){
          counts.delete++;
          if (fail && (main?k.startsWith('credential:'):k.startsWith('tokens_'))) throw Error('offline failure');
          values.delete(k);
        },
        async list({prefix}){
          counts.list++;
          return {keys:[...values.keys()].filter(n=>n.startsWith(prefix)).map(name=>({name})),list_complete:true};
        }
      }};
    async function call(path,body,status=200) {
      reset();
      const r=await mod.default.fetch(new Request(origin+'/api/'+path,{method:body?'POST':'GET',
        headers:{origin,cookie,authorization:'Bearer '+token,'content-type':'application/json','x-device-id':'tablet'},
        body:body && JSON.stringify(body)}),env);
      if (path==='admin/login') cookie=r.headers.get('set-cookie').split(';')[0];
      const data=await r.json();
      assert.equal(r.status,status,JSON.stringify({path,version,data}));
      return data;
    }
    await call('admin/login',{key:'fixture'});
    const auth=(username,action='register')=>call('auth',{action,username,password:'123'});
    const remove=username=>call('user/delete',{expectedUsername:username,confirmation:'DELETE MY ACCOUNT'},fail?503:200);
    token=(await auth('warm')).token;
    await remove('warm');
    token=(await auth('alice')).token; report('register');
    token=(await auth('alice','login')).token; report('login');
    const g=JSON.parse(values.get((main?'sess4_':'sess_')+token)).g;
    await call('user/balance'); report('balance');
    const target={user:'alice',generations:{alice:g},cleanupOnly:true};
    await call('admin/users'); report('users');
    fail=true; await remove('alice'); report('interrupted');
    fail=false;
    assert.equal((await call('user/balance',null,401)).ok,false);
    await call('admin/delete-user',target); report('resume');
    if (main || version==='fixed') {
      await call('admin/delete-user',target); report('replay');
    }
    token=(await auth('alice')).token;
    await remove('alice'); report('delete');
    token=(await auth('demo')).token;
    if (!main) {
      const gen=JSON.parse(values.get('sess_'+token)).g;
      const id='pend_demo_w-fixture', t=Date.now();
      values.set('tokens_demo',JSON.stringify({g:gen,v2:{c6:10000}}));
      values.set(id,JSON.stringify({g:gen,t,c6:7000}));
      await db.prepare("INSERT INTO chat_weekly_receipt VALUES('demo',?,?,?,7000,'pending')").bind(gen,t,id).run();
      await remove('demo'); report('delete-with-receipt');
      assert.equal((await call('admin/users')).deleted.cost,0.017);

      // Isolate the original failure in a separate synthetic account. Begin
      // with a known historical 17000 from the previous operation.
      token=(await auth('case')).token;
      const g=JSON.parse(values.get('sess_'+token)).g, key='pend_case_w-race';
      values.set('tokens_case',JSON.stringify({g,v2:{c6:10000}}));
      values.set(key,JSON.stringify({g,t,c6:7000}));
      await db.prepare("INSERT INTO chat_weekly_receipt VALUES('case',?,?,?,7000,'pending')").bind(g,t,key).run();
      fail=true; await remove('case'); fail=false;
      const view=await call('admin/users');
      const visible=Math.round(1e6*(view.deleted.cost+view.users.reduce((n,u)=>n+u.cost,0)))-17000;
      await call('admin/delete-user',{user:'case',generations:{case:g},cleanupOnly:true});
      if (version==='9735ad0') {
        await mod.recordUsage(env.FEEDBACK_KV,'case','deepseek-v4-flash',{prompt_tokens:11000},false,
          {flash_hit:0.02,flash_miss:1,flash_out:4,peak_mult:1,holidays:[]},t,{gen:g,pendKey:key,pendC6:7000});
      } else {
        const actual={charge:{costMicros:11000},estimate:7000,hasUsage:false,searched:false};
        await mod.finishWeekly(env,key,actual,{});
        await mod.finishWeekly(env,key,actual,{});
      }
      const final=Math.round(1e6*(await call('admin/users')).deleted.cost)-17000;
      console.log(JSON.stringify({version,op:'billing-reproduction',visible,final}));
      assert.equal(visible,version==='9735ad0'?27000:17000);
      assert.equal(final,version==='9735ad0'?28000:21000);
    }
  } finally {await mf.dispose();}
}
