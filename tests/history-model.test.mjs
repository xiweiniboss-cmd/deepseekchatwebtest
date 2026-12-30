import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const worker = readFileSync(new URL('../_worker.js', import.meta.url), 'utf8');
const clean = vm.runInNewContext(worker.slice(worker.indexOf('function cleanMessages('), worker.indexOf('const CONV_ID_RE')) + '\ncleanMessages');
const saved = messages => JSON.parse(JSON.stringify(clean(messages)));

test('history keeps the model on individual replies, including incomplete ones, but never invents a model', () => {
  const messages = [
    { role:'user', content:'hi', t:1 },
    { role:'assistant', content:'legacy', t:2 },
    { role:'assistant', content:'partial', t:3, model:'deepseek-v4-pro' },
    { role:'assistant', content:'later', t:4, model:'deepseek-v4-flash', toks:17, ms:230, receipt:{ inputTokens:2, totalTokens:19, costMicros:7 } },
  ];
  assert.deepEqual(saved(messages), messages);
  assert.deepEqual(saved(saved(messages)), messages);
});

test('only supported assistant model IDs survive the conversation save boundary', () => {
  const invalid = [null, 'unknown', 'deepseek-v4-flash ', ['deepseek-v4-pro'], '<img src=x>', { name:'deepseek-v4-pro' }];
  const items = invalid.map(model=>({role:'assistant', content:'reply', t:1, model}));
  items.push({role:'user', content:'question', t:2, model:'deepseek-v4-pro'});
  for (const message of saved(items)) assert.ok(!('model' in message));
});
