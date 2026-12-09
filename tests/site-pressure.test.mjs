import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const start = html.indexOf('var SITE_PRESSURE_TASK_REFERENCE');
const end = html.indexOf('function setSiteLoadOpen(', start);
assert.ok(start >= 0 && end > start);
const assess = vm.runInNewContext(html.slice(start, end) + '\nassessSitePressure');

test('并发任务在 10 和 16 个时升档', () => {
  for (const [tasks, score, level] of [
    [0, 0, 'low'], [9, 45, 'low'], [10, 50, 'medium'], [15, 75, 'medium'], [16, 80, 'high'], [25, 100, 'high'],
  ]) {
    assert.deepEqual({ ...assess(tasks, 0) }, { score, level, label: { low:'低', medium:'中', high:'高' }[level] });
  }
});

test('统计处理耗时独立升档，取两项中较高的分数且封顶 100', () => {
  for (const [ms, score, level] of [
    [499, 49, 'low'], [500, 50, 'medium'], [799, 79, 'medium'], [800, 80, 'high'], [1200, 100, 'high'],
  ]) {
    const reading = assess(1, ms);
    assert.equal(reading.score, score);
    assert.equal(reading.level, level);
  }
  assert.equal(assess(2, 120).score, 12);
  assert.equal(assess(18, 120).score, 90);
});

test('缺失和无效数据不生成分数', () => {
  for (const [tasks, ms] of [[undefined, 100], [2, null], [-1, 100], [1.5, 100], [2, -1], [2, Infinity], [2, '100']]) {
    assert.equal(assess(tasks, ms), null);
  }
});
