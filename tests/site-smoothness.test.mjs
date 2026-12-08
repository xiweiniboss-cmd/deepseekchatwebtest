import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const start = html.indexOf('function assessSiteSmoothness(');
const end = html.indexOf('function renderSiteSmoothness(', start);
assert.ok(start >= 0 && end > start);
const assess = vm.runInNewContext(html.slice(start, end) + '\nassessSiteSmoothness');
const fast = { state:'ok', ms:100 };

test('稳定帧节奏可适配 30、60 和 120 FPS', () => {
  for (const fps of [30, 60, 120]) {
    const rating = assess(Array(fps * 2).fill(1000 / fps), fast);
    assert.equal(rating.fps, fps);
    assert.equal(rating.stalls, 0);
    assert.equal(rating.score, 100);
    assert.equal(rating.state, '流畅');
  }
  assert.equal(assess(Array(40).fill(50), fast).state, '卡顿明显');
});

test('帧卡顿与接口变慢分别扣分，评语指出对应现象', () => {
  const smoothFrames = Array(90).fill(1000 / 60);
  const slowFrames = [...smoothFrames.slice(0, 48), 80, 150, 350];
  const slow = { state:'ok', ms:1700 };
  const localRating = assess(slowFrames, fast);
  const remoteRating = assess(smoothFrames, slow);
  const combined = assess(slowFrames, slow);
  assert.equal(localRating.stalls, 3);
  assert.ok(localRating.score < 90);
  assert.match(localRating.review, /画面有几下跟不上/);
  assert.equal(remoteRating.stalls, 0);
  assert.equal(remoteRating.state, '轻微波动');
  assert.match(remoteRating.review, /接口回得慢/);
  assert.equal(combined.state, '卡顿明显');
  assert.ok(combined.score < Math.min(localRating.score, remoteRating.score));
  assert.match(combined.review, /画面有点卡，接口也慢/);
});

test('测量、等候接口、接口故障和登录过期均有明确状态', () => {
  const frames = Array(90).fill(1000 / 60);
  assert.equal(assess(null, fast).state, '正在测量');
  for (const [timing, expected] of [[null, '等待接口'], [{ state:'error' }, '接口异常'], [{ state:'auth' }, '需要登录']]) {
    const reading = assess(frames, timing);
    assert.equal(reading.fps, 60);
    assert.equal(reading.state, expected);
    assert.equal(reading.score, null);
  }
});
