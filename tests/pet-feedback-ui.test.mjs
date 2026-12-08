import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('在线反馈邀请会隐藏桌宠气泡，并在拖动时跟随桌宠', () => {
  const code = fs.readFileSync(new URL('../pet-feedback.js', import.meta.url), 'utf8');
  assert.match(code, /cl-pet-feedback-open/);
  assert.match(code, /requestAnimationFrame\(tick\)/);
  assert.match(code, /hideBubble/);
  assert.match(code, /pet\.contains\(event\.target\)/);
  const css = fs.readFileSync(new URL('../pet-feedback.css', import.meta.url), 'utf8');
  assert.match(css, /body\.cl-pet-feedback-open #dsh-closure-pet-bubble/);
  const petJs = fs.readFileSync(new URL('../dsh-closure-pet.web.js', import.meta.url), 'utf8');
  assert.match(petJs, /clearTimeout\(bubbleHideTimer\)/);
  assert.match(petJs, /bubbleEl\.style\.visibility = "hidden"/);
});
