// Public route checks shared by the compatibility and pending-cutover Workers.
// COMPARE_MAIN=1 reads the pinned main Worker directly from Git.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {makeD1} from './d1-shim.mjs';
import {siteAssets} from './site-assets.mjs';

const main=process.env.COMPARE_MAIN==='1';
const source=main?execFileSync('git',['show','e90a7dd:_worker.js']):readFileSync(new URL('../_worker.js',import.meta.url));
const worker=i=>import('data:text/javascript;base64,'+source.toString('base64')+'#'+i);
const [a,b]=await Promise.all([worker('initial'),worker('fresh')]);
const origin='https://local.test';
const session=main?'sess4_':'sess_';

for (const fault of ['session read','retirement rollback','retirement ack','unlink failure','unlink ack']) {
  test('public recovery contract: '+fault,async t=>{
    const db=makeD1(), values=new Map();
    t.after(()=>db.sql.close());
    if (main) {
      for (const q of a.ACCOUNT_SCHEMA) db.sql.exec(q);
      db.sql.exec('INSERT INTO account_inventory(id) VALUES (1)');
    }
    let armed=false,injected=false;
    function inject(){armed=false;injected=true;throw Error(fault);}
    const batch=db.batch;
    db.batch=async statements=>{
      if (armed && fault==='retirement rollback') return batch([...statements,db.prepare('INSERT INTO missing VALUES(0)')]).catch(inject);
      const result=await batch(statements);
      if (armed && fault==='retirement ack') inject();
      return result;
    };
    const kv={
      async get(k){
        if (armed && fault==='session read' && typeof k==='string' && k.startsWith(session)) inject();
        return Array.isArray(k)?new Map(k.map(n=>[n,values.get(n)??null])):values.get(k)??null;
      },
      async put(k,v){values.set(k,v);},
      async delete(k){
        const unlink=armed && (main?k.startsWith('credential:alice:'):k==='user_alice');
        if (unlink && fault==='unlink failure') inject();
        values.delete(k);
        if (unlink && fault==='unlink ack') inject();
      },
      async list({prefix}){
        assert.ok(!prefix.startsWith('sess'));
        return {keys:[...values.keys()].filter(k=>k.startsWith(prefix)).map(name=>({name})),list_complete:true};
      }
    };
    const env={DB:db,FEEDBACK_KV:kv,FEEDBACK_ADMIN_KEY:'fixture',ASSETS:siteAssets};
    const call=(w,path,body,token='',cookie='')=>w.default.fetch(new Request(origin+'/api/'+path,{
      method:body?'POST':'GET',body:body && JSON.stringify(body),headers:{origin,cookie,
        authorization:'Bearer '+token,'content-type':'application/json'}}),env);
    async function auth(w,username,action='register'){
      const r=await call(w,'auth',{username,password:'123',action});
      assert.equal(r.status,200);
      return (await r.json()).token;
    }
    const admin=await call(a,'admin/login',{key:'fixture'});
    const cookie=admin.headers.get('set-cookie').split(';')[0];
    const old=await auth(a,'Alice'), other=await auth(a,'Alice','login'), bob=await auth(a,'Bob');
    const {g}=JSON.parse(values.get(session+old));
    const remove=()=>call(a,'user/delete',{expectedUsername:'Alice',confirmation:'DELETE MY ACCOUNT'},old);
    const recover=()=>call(b,'admin/delete-user',{user:'alice',generations:{alice:g},cleanupOnly:true},'',cookie);
    const balance=async token=>(await call(b,'user/balance',null,token)).status;
    armed=true;
    assert.equal((await remove()).status,503);
    assert.ok(injected);
    if (['session read','retirement rollback'].includes(fault)) {
      assert.equal(await balance(other),200);
      assert.equal((await remove()).status,200);
    } else {
      assert.equal(await balance(other),401);
      assert.equal((await recover()).status,200);
    }
    const fresh=await auth(b,'Alice');
    assert.equal((await recover()).status,200);
    assert.equal((await remove()).status,401);
    assert.equal(await balance(old),401);
    assert.equal(await balance(other),401);
    assert.equal(await balance(fresh),200);
    assert.equal(await balance(bob),200);
  });
}
