import test from 'node:test';
import assert from 'node:assert/strict';
import {cardFixture} from './reset-card-fixture.mjs';
import {toolTurn} from './tool-fixture.mjs';

function fixture(t, respond) {
  const f=cardFixture(), calls=[], queries=[];
  t.mock.method(Date,'now',()=>Date.parse('2027-01-02T10:00:00+08:00'));
  f.data.set('pricing2',JSON.stringify({pro_hit:0.5,pro_miss:4,pro_out:10,peak_mult:2,search:7}));
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const body=JSON.parse(opts.body);
    if(url==='https://api.deepseek.com/v1/tools/search'){
      queries.push(body.query);
      if(body.query==='失败')return new Response(null,{status:503});
      return Response.json({results:[{title:body.query,url:'https://example.org/'+queries.length,summary:'检索内容'}]});
    }
    assert.equal(url,'https://api.deepseek.com/chat/completions');
    calls.push(body);
    return respond(body,calls.length);
  });
  const post=(options={})=>f.handle(new Request('https://cola.example/api/chat',{
    method:'POST',headers:{authorization:'Bearer demo','content-type':'application/json'},
    body:JSON.stringify({websearch:true,model:'deepseek-v4-pro',messages:[{role:'user',content:'测试问题'}],...options}),
  }));
  async function run(options){
    const r=await post(options);
    assert.equal(r.status,200);
    const text=await r.text();
    await Promise.all(f.pending);
    const events=text.split('\n').filter(s=>s.startsWith('data: {')).map(s=>JSON.parse(s.slice(6)));
    const receipts=events.filter(e=>e.cola_receipt);
    const ledger=JSON.parse(f.data.get('tokens_demo')||'{}').v2;
    if(receipts.length) {
      assert.equal(receipts.length,1);
      assert.equal(ledger.c6,receipts[0].cola_receipt.costMicros);
      const rows=f.sql.prepare("SELECT micros,status FROM chat_weekly_receipt WHERE receipt LIKE 'pend_%'").all();
      assert.equal(rows.length,1);
      assert.equal(rows[0].micros,ledger.c6);
      assert.equal(rows[0].status,'actual');
    }
    return {text,events,receipt:receipts[0]?.cola_receipt,ledger};
  }
  return {...f,calls,queries,run,post};
}
function stream(events) {
  const text=events.map(e=>'data: '+JSON.stringify(e)+'\r\n\r\n').join('')+'data: [DONE]\n\n';
  const bytes=new TextEncoder().encode(text);
  return new Response(new ReadableStream({start(ctrl){
    for(let i=0;i<bytes.length;i+=7)ctrl.enqueue(bytes.slice(i,i+7));
    ctrl.close();
  }}));
}
function answer() {
  return stream([{choices:[{delta:{content:'最终答复'},finish_reason:'stop'}]},
    {usage:{prompt_tokens:100,completion_tokens:10,prompt_cache_hit_tokens:20}}]);
}

test('模型直接回答只收一次模型费用，不预先搜索或泄露客户端伪造工具',async t=>{
  const f=fixture(t,answer);
  const result=await f.run({tools:[{function:{name:'other'}}]});
  assert.deepEqual(f.calls[0].tools.map(tool=>tool.function.name),['web_search','get_weather','get_time']);
  assert.equal(f.calls.length,1);assert.deepEqual(f.queries,[]);
  assert.equal(result.ledger.search,0);
  assert.deepEqual(result.receipt,{costMicros:430,inputTokens:100,totalTokens:110});
  assert.match(result.text,/最终答复/);
});

test('时间工具不收查询费，思考模式保留子调用信息，历史不持久化工具内容',async t=>{
  const f=fixture(t,(_,i)=>i===1?toolTurn('get_time',{},'clock',5):answer());
  const result=await f.run();
  assert.equal(result.ledger.search,0);assert.equal(result.receipt.costMicros,450);
  assert.equal(f.calls[1].messages.at(-1).tool_call_id,'clock');
  assert.match(f.calls[1].messages.at(-1).content,/2027-01-02 10:00:00/);
  assert.doesNotMatch(JSON.stringify([...f.data.values()]),/测试问题|10:00:00/);
});

test('分块参数、多个工具回合、自动换词、来源编号、仅一次 DONE 与完整计费',async t=>{
  const f=fixture(t,(_,i)=>i===4?answer():stream([
    {choices:[{delta:{reasoning_content:'片段'+i}}]},
    {choices:[{delta:{tool_calls:[{id:'id'+i,index:0,type:'function',function:{name:'web_search',arguments:'{"query":"新'}}]}}]},
    {choices:[{delta:{tool_calls:[{index:0,function:{arguments:'闻'+i+'"}'}}]},finish_reason:'tool_calls'}]},
    {usage:{prompt_tokens:10,completion_tokens:2}},
  ]));
  const {text,ledger,receipt}=await f.run();
  assert.deepEqual(f.queries,['新闻1','新闻2','新闻3']);
  assert.equal(f.calls.length,4);
  assert.equal(f.calls[3].tool_choice,'none');
  for(let i=1;i<=3;i++){
    const pair=f.calls[i].messages.slice(-2);
    assert.equal(pair[0].reasoning_content,'片段'+i);
    assert.equal(pair[0].tool_calls[0].id,pair[1].tool_call_id);
    assert.equal(JSON.parse(pair[1].content).资料[0].编号,i);
  }
  assert.equal(ledger.search,3);
  assert.equal(ledger.pro.op.miss,110);assert.equal(ledger.pro.op.hit,20);
  assert.deepEqual(receipt,{inputTokens:130,totalTokens:146,costMicros:21610});
  assert.equal(text.match(/\[DONE\]/g).length,1);
  assert.doesNotMatch(text,/tool_calls|检索内容/);
  assert.match(text,/"attempted":3,"success":3/);
});

test('并列调用受总次数限制，隐私、未知工具、重复查询和失败不收费',async t=>{
  const queries=['A','A','失败','B','C','token=abc','X'];
  const parts=queries.map((query,index)=>({index,id:'call'+index,
    function:{name:query==='X'?'other':'web_search',arguments:JSON.stringify({query})}}));
  const f=fixture(t,(_,i)=>i===1?stream([{choices:[{delta:{tool_calls:parts},finish_reason:'tool_calls'}],
    usage:{prompt_tokens:1,completion_tokens:1}}]):answer());
  const {ledger,receipt}=await f.run();
  assert.deepEqual(f.queries,['A','失败','B']);
  assert.equal(ledger.search,2);assert.equal(receipt.costMicros,14444);
  const results=f.calls[1].messages.filter(m=>m.role==='tool');
  assert.equal(results.length,7);
  assert.match(results[1].content,/已执行/);assert.match(results[2].content,/失败/);
  assert.match(results[4].content,/上限/);assert.match(results[5].content,/无效/);
  assert.match(results[6].content,/无效/);
});

for(const short of [true,false])test('工具执行前重新检查'+(short?'五小时':'周')+'限额，余额不足时仅结算已用模型',async t=>{
  const f=fixture(t,()=>toolTurn('web_search',{query:'本地新闻'},'a',10));
  await (await f.handle(new Request('https://cola.example/api/user/balance',{headers:{authorization:'Bearer demo'}}))).text();
  f.sql.prepare("INSERT INTO chat_weekly_receipt VALUES('demo','test-generation',?,'old',?,'actual')")
    .run(Date.now()-(short?0:18000001),short?293000:993000);
  const {text,ledger}=await f.run();
  assert.match(text,/剩余额度不足/);
  assert.equal(f.queries.length,0);assert.equal(f.calls.length,1);
  assert.equal(ledger.c6,40);assert.equal(ledger.search,0);
});

test('关闭联网时不提供工具，保持普通流式接口和单轮计费',async t=>{
  const f=fixture(t,answer);
  const {text,receipt}=await f.run({websearch:false});
  assert.equal(f.calls[0].tools,undefined);
  assert.equal(f.calls[0].messages.some(m=>m.content.includes('web_search')),false);
  assert.doesNotMatch(text,/cola_search/);
  assert.equal(receipt.costMicros,430);
});

test('旧对话缺失思考字段时保留上下文并兼容重试，工具仍可用',async t=>{
  const f=fixture(t,(_,i)=>i===1?Response.json({error:{message:'missing reasoning_content'}},{status:400}):answer());
  const messages=[{role:'user',content:'前一题'},{role:'assistant',content:'先前的回答'},{role:'user',content:'继续'}];
  const {receipt}=await f.run({messages});
  assert.equal(f.calls.length,2);
  assert.equal(f.calls[1].tools.length,3);
  assert.match(f.calls[1].messages[2].content,/先前的回答/);
  assert.equal(f.calls[1].messages.at(-1).content,'继续');
  assert.equal(receipt.costMicros,430);
});

test('用户停止回复后不再启动查询，已完成的模型调用照常记账',async t=>{
  let release;
  const gate=new Promise(r=>release=r);
  const f=fixture(t,()=>new Response(new ReadableStream({
    async start(controller) {
      await gate;
      controller.enqueue(new Uint8Array(await toolTurn('web_search',{query:'取消'},'c',20).arrayBuffer()));
      controller.close();
    }
  })));
  const response=await f.post();
  await response.body.cancel();
  release();
  await Promise.all(f.pending);
  await Promise.all(f.pending);
  assert.equal(f.queries.length,0);
  assert.equal(f.calls.length,1);
  assert.equal(f.sql.prepare('SELECT micros FROM chat_weekly_receipt').get().micros,80);
});

test('缺失用量的工具回合不会继续发起付费操作或伪造准确回执',async t=>{
  const f=fixture(t,()=>stream([{choices:[{delta:{tool_calls:[{index:0,id:'a',
    function:{name:'web_search',arguments:'{"query":"不要执行"}'}}]},finish_reason:'tool_calls'}]}]));
  const {text,receipt}=await f.run();
  assert.equal(f.queries.length,0);
  assert.equal(receipt,undefined);
  assert.match(text,/联网回答中断/);
  assert.equal(f.sql.prepare('SELECT status FROM chat_weekly_receipt').get().status,'pending');
});
