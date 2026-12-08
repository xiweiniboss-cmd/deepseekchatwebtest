import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('在线反馈邀请会硬锁桌宠气泡，反馈打开时不再播放交互气泡', () => {
  const code = fs.readFileSync(new URL('../pet-feedback.js', import.meta.url), 'utf8');
  assert.match(code, /cl-pet-feedback-open/);
  assert.match(code, /setPromptOpen/);
  assert.match(code, /requestAnimationFrame\(tick\)/);
  assert.match(code, /hideBubble/);
  const css = fs.readFileSync(new URL('../pet-feedback.css', import.meta.url), 'utf8');
  assert.match(css, /body\.cl-pet-feedback-open #dsh-closure-pet-bubble/);
  const petJs = fs.readFileSync(new URL('../dsh-closure-pet.web.js', import.meta.url), 'utf8');
  assert.match(petJs, /feedbackPromptOpen/);
  assert.match(petJs, /bubbleEl\.style\.visibility = "hidden"/);
  assert.match(petJs, /if \(feedbackPromptOpen\(\)\)/);
  assert.match(petJs, /__dshPetBubbleMuteUntil/);
});
