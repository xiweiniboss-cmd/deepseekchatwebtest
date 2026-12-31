import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const src=readFileSync(new URL('../_worker.js',import.meta.url),'utf8');
const {chatUsageCharge,DEFAULT_PRICING}=await import('data:text/javascript;base64,'+
  Buffer.from(src+'\nexport {chatUsageCharge,DEFAULT_PRICING};').toString('base64'));
const pricing={...DEFAULT_PRICING,holidays:['2027-01-01']};
function charge(model,hit,miss,out,at,search=false,p=pricing){
  return chatUsageCharge(model,{prompt_tokens:hit+miss,prompt_cache_hit_tokens:hit,
    completion_tokens:out},search,p,Date.parse(at+':00+08:00')).costMicros;
}
test('Pro 半微元按合计金额四舍五入，支持自定义单价',()=>{
  assert.equal(charge('deepseek-v4-pro',0,139,100,'2027-01-04T12:00'),1976);
  assert.equal(charge('deepseek-flash',1000,0,0,'2027-01-04T09:00',false,
    {...pricing,flash_hit:0.025,peak_mult:1.5}),38);
});
test('官方价按北京时间切换，独立搜索不受高峰倍率影响',()=>{
  const times=['08:59','09:00','11:59','12:00','13:59','14:00','17:59','18:00'];
  for(const [model,h,m,o] of [['deepseek-flash',2,100,400],['deepseek-v4-pro',15,450,1350]]){
    for(const day of ['01','02','03','04']) for(const [i,time] of times.entries()){
      const mult=day==='04' && [1,2,5,6].includes(i)?2:1;
      for(let n=0;n<500;n++){
        const hit=n*128,miss=499-n,out=n%121;
        const expected=Math.floor(((hit*h+miss*m+out*o)*mult+50)/100)+(n%2?5000:0);
        assert.equal(charge(model,hit,miss,out,'2027-01-'+day+'T'+time,!!(n%2)),expected);
      }
    }
  }
});
