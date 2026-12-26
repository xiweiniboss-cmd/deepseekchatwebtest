import { siteAssets } from './site-assets.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs/promises';

const workerText = await fs.readFile(new URL('../_worker.js', import.meta.url), 'utf8');
const worker = (await import('data:text/javascript;base64,' + Buffer.from(workerText).toString('base64'))).default;
const origin = 'https://cola.example';
function request(path, init) { return new Request(origin + path, init); }
function makeKV() {
  const vals = new Map(), meta = new Map(), batches = [], singles = [];
  return { vals, meta, batches, singles, async list({prefix}) { return {keys: [...vals.keys()].filter(k => k.startsWith(prefix)).sort().map(name => ({name,metadata:meta.get(name)})), list_complete:true}; },
    async put(k, v, opts) { vals.set(k,v); meta.set(k,opts?.metadata); },
    async delete(k) { vals.delete(k); meta.delete(k); },
    async get(k) {
      if (!Array.isArray(k)) { singles.push(k); return vals.get(k) ?? null; }
      assert.ok(k.length && k.length <= 100); batches.push(k.slice());
      return new Map(k.map(n => [n,vals.get(n) ?? null]));
    }
  };
}
async function asAdmin(kv) {
  const env = {FEEDBACK_KV:kv, FEEDBACK_ADMIN_KEY:'unit-test-only'};
  const login = await worker.fetch(request('/api/admin/login', {method:'POST', headers:{origin,'content-type':'application/json'},body:JSON.stringify({key:env.FEEDBACK_ADMIN_KEY})}),env);
  assert.equal(login.status,200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  return path => worker.fetch(request(path,{headers:{cookie}}),env).then(r => r.json());
}
test('admin aggregates 100 users in four bulk reads without changing counts or field isolation', async () => {
  const kv=makeKV(), read=await asAdmin(kv);
  for(let i=0;i<100;i++) {
    const name='u'+i;kv.vals.set('user_'+name,i===0?'malformed':'{}');
    kv.vals.set('umodel_'+name,'m');kv.vals.set('convs_'+name,JSON.stringify(i===0?[{t:32},{t:45}]:[]));
  }
  const data=await read('/api/admin/users');assert.equal(data.ok,true);assert.equal(data.users.length,100);
  assert.deepEqual([data.users[0].username,data.users[0].lastT,data.users[0].model,data.users[0].convs],['u0',45,'m',2]);
  assert.deepEqual(kv.batches.map(a=>a.length),[100,100,100,100]);
  assert.equal(kv.singles.filter(k=>k.startsWith('convs_')).length,0);
});
test('a bulk-read failure preserves independently readable user rows', async () => {
  const kv=makeKV(), read=await asAdmin(kv);kv.vals.set('user_alice','{}');kv.vals.set('convs_alice','[{"t":8}]');
  const get=kv.get.bind(kv);kv.get=async k=>{if(Array.isArray(k)||k==='tokens_alice')throw new Error('fixture');return get(k)};
  const {users}=await read('/api/admin/users');assert.equal(users[0].lastT,8);
});
test('admin feedback top 100 and equivalent ties across indexed, legacy, unrelated sites', async () => {
  const kv=makeKV(), read=await asAdmin(kv);
  for(let i=0;i<260;i++) {
    const k='fb_'+String(i).padStart(4,'0'), t=Math.floor(i/4), site=i%3===0?'other':'ours';
    const rec={id:k,site,t,text:String(i)};kv.vals.set(k,JSON.stringify(rec));
    if(i%9!==0)kv.meta.set(k,{fbIndex:1,t,site});
  }
  const exp=[...kv.vals].filter(([k])=>k.startsWith('fb_')).map(([,v])=>JSON.parse(v)).filter(x=>x.site==='ours').sort((a,b)=>b.t-a.t).slice(0,100);
  const data=await read('/api/admin/feedbacks?site=ours');
  assert.deepEqual(data.feedbacks.map(i=>i.id),exp.map(i=>i.id));assert.ok(data.feedbacks.every(i=>!('order' in i)));
  assert.ok(kv.batches.flat().length<160);
});
test('word matcher and includes agree on raw/normalized channels; cache is reused', async () => {
  const words=['ZEBRA','zeb','零一','一零一','abab','baba','foo.bar','🐿️'];
  let loads=0;const env={ASSETS:{async fetch(){loads++;return new Response(words.join('\n'),{headers:{'content-type':'text/plain'}})}}};
  const fold=x=>x.replace(/[！-～]/g,c=>String.fromCharCode(c.charCodeAt(0)-65248)).replace(/　/g,' ').toLowerCase();
  const strip=x=>x.replace(/[ .-]/g,'');
  const raw=words.map(fold), folded=raw.map(strip);
  const texts=['ok','zebra','AZEB','xze','零零一','babab','🐿️','hello','xfoo.bar','foobar','foo bar','ｚｅｂ','一零一','ab'];
  for(const nickname of texts){
    const s=fold(nickname.trim().slice(0,12)),n=strip(s);
    const expected=raw.some(w=>s.includes(w)) || (n!==s&&folded.some(w=>n.includes(w)));
    const r=await worker.fetch(request('/api/check-nickname',{method:'POST',body:JSON.stringify({nickname})}),env);
    assert.equal(r.status,expected?400:200,nickname);
  }
  assert.equal(loads,1);
});
test('served admin loads only active panes and expands/copies exact text from a bounded preview', async () => {
  const html=await (await worker.fetch(request('/admin'),{ASSETS:siteAssets})).text();
  assert.ok(html.includes('src="/admin-console.js?'));
  const source=await fs.readFile(new URL('../admin-console.js',import.meta.url),'utf8');
  const ids=new Map(),urls=[];let copied='';
  const element=()=>{ const classes=new Set();return {style:{}, children:[],textContent:'',value:'',attrs:{},
    classList:{add(...names){for(const n of names)classes.add(n)},remove(n){classes.delete(n)},contains(n){return classes.has(n)},toggle(n,force){const val=force===undefined?!classes.has(n):force;val?classes.add(n):classes.delete(n);return val}},
    addEventListener(){},querySelectorAll(){return []},setAttribute(k,v){this.attrs[k]=v},appendChild(v){this.children.push(v);return v},append(...els){this.children.push(...els)},scrollIntoView(){} }; };
  const context={document:{createElement:element,getElementById(id){if(!ids.has(id))ids.set(id,element());return ids.get(id)},querySelectorAll(){return []}},window:{addEventListener(){}},navigator:{clipboard:{async writeText(value){copied=value}}},
    location:{search:''},sessionStorage:{getItem(){return null}},setTimeout(){},fetch:async path=>{urls.push(path);return Response.json(path==='/api/admin/users'?{ok:true,users:[]}:{ok:false})}};
  vm.createContext(context);vm.runInContext(source,context);await new Promise(r=>setImmediate(r));
  assert.ok(urls.includes('/api/admin/reconcile'));assert.ok(urls.includes('/api/admin/pricing'));assert.ok(!urls.includes('/api/admin/sysprompt'));assert.ok(!urls.includes('/api/admin/bans'));
  context.activatePane('sp');await new Promise(r=>setImmediate(r));assert.equal(urls.filter(u=>u==='/api/admin/sysprompt').length,1);
  const t='城市📚\n'.repeat(300);const card=context.renderAdminMessage({role:'assistant',content:t},4);
  const [head,body,toggle]=card.children;assert.ok(body.textContent.length < 128);await head.children[1].onclick();assert.equal(copied,t);
  toggle.onclick();assert.equal(body.textContent,t);toggle.onclick();assert.ok(body.textContent.length<128);

  // Recovery must use the displayed generation, the existing cookie and a
  // fresh summary. Never log in again with the already cleared password.
  const retry={getAttribute:()=>0};
  ids.get('ul').querySelectorAll=q=>q==='[data-clean]'?[retry]:[];
  const actions=[];
  context.fetch=async(path,init)=>{
    actions.push([path,init?.body && JSON.parse(init.body)]);
    return Response.json({ok:true,users:[],cleanup:[]});
  };
  context.showUsers([],[{username:'alice',generation:'old',state:'pending'}]);
  assert.match(ids.get('ul').innerHTML,/重试清理/);
  await retry.onclick();
  assert.deepEqual(actions,[
    ['/api/admin/delete-user',{user:'alice',generations:{alice:'old'},cleanupOnly:true}],
    ['/api/admin/users',undefined],
  ]);
  assert.doesNotMatch(ids.get('ul').innerHTML,/重试清理/);
});
