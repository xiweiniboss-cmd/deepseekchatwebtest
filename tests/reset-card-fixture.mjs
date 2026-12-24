import worker from '../_worker.js';
import { siteAssets } from './site-assets.mjs';
import { makeD1, seedAccount } from './d1-shim.mjs';

// Both the browser and API suites use a fresh local account database and KV.
export function cardFixture() {
  const data = new Map(), DB = makeD1(), {sql} = DB;
  const env = {
    DB, ASSETS:siteAssets, FEEDBACK_ADMIN_KEY:'local-test-only', DEEPSEEK_API_KEY:'local-test-only',
    FEEDBACK_KV:{
      async get(k){ return Array.isArray(k) ? new Map(k.map(x=>[x,data.get(x) ?? null])) : data.get(k) ?? null; },
      async put(k,v){ data.set(k,v); },
      async delete(k){ data.delete(k); },
      async list({prefix}){ return {keys:[...data.keys()].filter(k=>k.startsWith(prefix)).map(name=>({name})),list_complete:true}; }
    }
  };
  function account(name,g){
    const user = {g,ph:'fixture'};
    seedAccount(sql,name,user,{verified:true});
    data.set('user_'+name,JSON.stringify(user));
    const session = JSON.stringify({u:name,g,sg:''});
    data.set('sess4_'+name,session);
    data.set('sess4_'+name+'other',session);
  }
  account('demo','test-generation');
  account('alice','alice-generation');
  let receipt = 0;
  function charge(micros=2500000, status='actual', name='demo', generation='test-generation'){
    const id = 'local-'+(++receipt);
    sql.prepare('INSERT INTO chat_weekly_receipt (user_name,generation,started,receipt,micros,status) VALUES(?,?,?,?,?,?)')
      .run(name,generation,Date.now(),id,micros,status);
    return id;
  }
  const pending = [];
  const handle = req => worker.fetch(req, env, {waitUntil(p){ pending.push(p); }});
  return {data,env,sql,handle,account,charge,pending};
}
