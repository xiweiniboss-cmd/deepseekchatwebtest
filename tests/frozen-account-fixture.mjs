// Synthetic freeze point. Construct the review before altering the archive or live KV.
import worker, {CONVERSATION_TABLES} from '../_worker.js';
import {digest,tableDigest} from '../scripts/frozen-history.mjs';
import {importInventory} from '../scripts/import-account-inventory.mjs';
import {makeD1,seedAccount} from './d1-shim.mjs';

export function reviewFor(sql, account, values, history, billing={}) {
  const tables={};
  for(const t of ['conv_index','conv_migration','conv_legacy_claim','conv_retired_generation','conv_body_gc'])
    tables[t]=tableDigest(sql,t);
  return {
    accountsSha256:digest(JSON.stringify([account])),tables,
    keys:Object.fromEntries(Object.entries(values).map(([k,v])=>[k,digest(v)])),
    owners:Object.fromEntries(Object.keys(values).map(k=>[k,account.generation])),
    history,billing:{[account.name]:{settled:0,baseMicros:0,pendingCount:0,pendingMicros:0,...billing}},
    deletedCount:0,deletedMicros:0
  };
}

// A prior account-only cutover has a sealed account registry and no verified history.
export function frozenAccount(entries,{summary=entries.map(r=>r.id),claim,db=makeD1()}={}) {
  const sql=db.sql, name='alice', generation='legacy';
  for(const query of CONVERSATION_TABLES) sql.exec(query);
  const ph=digest('synthetic fixture credential'), account={name,generation,epoch:'',passHash:ph};
  const values={user_alice:JSON.stringify({ph}),convs_alice:JSON.stringify(summary.map(id=>({id})))};
  const history=entries.map(({id,content=id,t=1,deleted=false})=>{
    const bodyKey=id==='legacyhist'?'hist_alice':'conv_alice_'+id;
    const body=JSON.stringify([{role:'user',content,t}]);
    values[bodyKey]=body;
    if(deleted) values['convdel_alice_'+id]='1';
    return {name,generation,id,t,deleted,quarantined:false,bodyKey,version:0,sha256:digest(body)};
  });
  seedAccount(sql,name,{ph});
  for(const key of Object.keys(values)) sql.prepare('INSERT INTO account_cleanup_key VALUES (?,?,?)').run(name,generation,key);
  sql.prepare("INSERT INTO conv_migration(user_name,generation,status,updated_at) VALUES(?,?,'done',0)").run(name,generation);
  if(claim) sql.prepare('INSERT INTO conv_legacy_claim VALUES(?,?)').run(name,claim);
  const review=reviewFor(sql,account,values,history);
  const live=new Map(Object.entries(values));
  live.set('sess4_test',JSON.stringify({u:name,g:generation,sg:''}));
  let lists=0;
  const kv={
    async get(k){return live.get(k)??null;},
    async put(k,v){live.set(k,v);},
    async delete(k){live.delete(k);},
    async list(){lists++;return {keys:[],list_complete:true};}
  };
  function call(path,method='GET',body) {
    return worker.fetch(new Request('https://local.test'+path,{method,
      headers:{authorization:'Bearer test','content-type':'application/json'},
      body:body && JSON.stringify(body)}),{DB:db,FEEDBACK_KV:kv});
  }
  return {db,values,review,live,kv,call,lists:()=>lists,
    run:()=>importInventory(sql,{accounts:[account],values},review)};
}
