// Node 24, Miniflare 4, local SQLite and synthetic KV only. Run in the compatibility checkout.
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const {Miniflare}=createRequire(import.meta.url)(process.env.MINIFLARE_MODULE || 'miniflare');
const base='ecb684f';
const old=execFileSync('git',['show',base+':_worker.js'],{encoding:'utf8'});
const now=readFileSync('_worker.js','utf8');
const started=Date.parse('2027-01-03T23:59:59+08:00');
const original=Date.now;
for(const [version,src] of [[base,old],['fixed',now]]) {
  const load=i=>import('data:text/javascript;base64,'+Buffer.from(src+
    '\nexport {ensureConvDb,registrationDb,deleteAccounts,finishWeekly,projectWeekly,recoverWeekly};').toString('base64')+'#'+i);
  const w=await load(0);
  const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response()}}',
    compatibilityDate:'2025-09-01',d1Databases:['DB']});
  try {
    const db=await mf.getD1Database('DB');
    let stats,storage,time=started;
    Date.now=()=>time;
    function reset(){ stats={sql:0,read:0,written:0,get:0,put:0,del:0,list:0}; }
    function report(op){ console.log(JSON.stringify({version,op,...stats,storage})); }
    function count(r) {
      stats.sql++; stats.read+=r.meta.rows_read; stats.written+=r.meta.rows_written;
      storage=r.meta.size_after;return r;
    }
    const wrap=stmt=>({stmt,bind:(...a)=>wrap(stmt.bind(...a)),run:async()=>count(await stmt.run()),all:async()=>count(await stmt.all())});
    const data=new Map([['cost_deleted','{"c6":55,"n":1}']]);
    const env={DB:{prepare:q=>wrap(db.prepare(q)),batch:async a=>(await db.batch(a.map(x=>x.stmt))).map(count)},
      FEEDBACK_KV:{get:async k=>{stats.get++;return data.get(k)??null;},
        put:async(k,v)=>{stats.put++;data.set(k,v);},delete:async k=>{stats.del++;data.delete(k);},
        list:async({prefix,limit=1000})=>{stats.list++;
          return {keys:[...data.keys()].filter(k=>k.startsWith(prefix)).slice(0,limit).map(name=>({name,metadata:name.startsWith('pend_')?JSON.parse(data.get(name)):null})),list_complete:true};
        }}};
    const id=u=>'pend_'+u+'_w-test';
    async function seed(u) {
      data.set('user_'+u,'{"g":"g"}');
      data.set(id(u),JSON.stringify({c6:1000,t:started,g:'g'}));
      await db.prepare("INSERT INTO chat_weekly_receipt VALUES(?,'g',?,?,1000,'pending')").bind(u,started,id(u)).run();
    }
    async function retire(u,worker=w) {
      const response=await worker.deleteAccounts(env,[u],{username:u,generation:'g'});
      assert.ok(response.ok,await response.text());
    }
    const actual=(u,c,worker=w)=>worker.finishWeekly(env,id(u),{estimate:1000,charge:{costMicros:c},hasUsage:false,searched:false},{});
    const total=async()=>version===base?JSON.parse(data.get('cost_deleted')).c6:
      (await db.prepare('SELECT c6 FROM deleted_total').first()).c6;
    reset();await w.ensureConvDb(env.DB);report('schema');
    await w.registrationDb(env.DB);
    await seed('demo');
    reset();await retire('demo');report('retire-first');
    reset();await actual('demo',0);report('replace');
    assert.equal(await total(),version===base?1055:55);
    reset();await actual('demo',0);report('replay');
    await seed('more');
    reset();await retire('more');report('retire-warm');
    time+=3600001;
    reset();await w.projectWeekly(env,id('more'),{});report('promote');
    reset();await actual('more',1500);report('late');
    reset();await w.recoverWeekly(env,{});report('idle');
    await seed('live');
    reset();await actual('live',250);report('active');
    if (version==='fixed') {
      const modules=await Promise.all(Array.from({length:16},(_,i)=>load(i)));
      const users=modules.map((_,i)=>String.fromCharCode(97+i));
      await Promise.all(users.map(u=>seed(u)));
      await Promise.all(users.map((u,i)=>retire(u,modules[i])));
      await Promise.all(users.map((u,i)=>actual(u,i*150,modules[i])));
      assert.equal(await total(),1555+120*150);
      assert.equal((await db.prepare("SELECT count(*) n FROM deleted_entry WHERE source='pending' AND actual IS NOT NULL").first()).n,18);
      assert.equal((await db.prepare('SELECT count(*) n FROM weekly_job').first()).n,0);
      console.log('16 isolates OK');
    }
  } finally {Date.now=original;await mf.dispose();}
}
