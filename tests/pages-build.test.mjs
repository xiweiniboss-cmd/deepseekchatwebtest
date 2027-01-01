import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Script } from 'node:vm';
import { buildPages } from '../scripts/build-pages.mjs';

test('Pages 发布目录只包含运行文件，静态依赖与后端模块可用', async t => {
  const out = mkdtempSync(join(tmpdir(), 'cola-pages-'));
  t.after(() => rmSync(out, {recursive:true, force:true}));
  buildPages(out);
  const read = name => readFileSync(join(out, name), 'utf8');
  const present = name => assert.ok(existsSync(join(out, name)), name);
  for (const item of ['tests', 'docs', 'client', 'scripts', 'server', 'workers', '.github', 'admin-base.css']) {
    assert.ok(!existsSync(join(out, item)), item);
  }

  const home = read('index.html');
  const script = home.match(/<script src="(\/chat-app\.js\?v=[a-f0-9]+)"/);
  assert.ok(script && home.includes('as="script" href="' + script[1] + '"'));
  assert.doesNotMatch(home, /src="\/client\//);
  const app = read('chat-app.js');
  new Script(app);
  for (const file of ['messages', 'chat', 'weekly-quota', 'account', 'history']) {
    assert.ok(app.includes(readFileSync(new URL('../client/' + file + '.js', import.meta.url), 'utf8')), file);
  }
  present('welcome/closure-quota.svg');
  const html = home + read('admin.html');
  for (const [,file] of html.matchAll(/<(?:script|link)\b[^>]*?(?:src|href)="\/([^"?]+)/g)) present(file);
  for (const [,file] of (app + read('welcome/entry.js')).matchAll(/import\(['"]\/([^"'?]+)/g)) present(file);
  for (const [,art] of home.matchAll(/data-art="(\w+)"/g)) present('welcome/' + art + '.webp');
  for (const entry of Object.values(JSON.parse(read('dsh-closure/assets/voice/manifest.json')))) {
    for (const lang of ['zh','ja']) present('dsh-closure/assets/voice/' + entry[lang]);
  }
  const video = 'dsh-closure/assets/video/';
  for (const [,name,options] of read('dsh-closure-pet.web.js').matchAll(/src: "(\w+)\.webm"([^}]+)/g)) {
    for (const ext of ['.webm', '.mp4', '.a.mp4']) present(video + name + ext);
    present(video + 'sprites/' + name + (options.includes('loop: true') ? '.loop.webp' : '.webp'));
  }
  const worker = (await import(pathToFileURL(join(out,'_worker.js/index.js')))).default;
  const get = path => worker.fetch(new Request('https://site.test' + path), {});
  for (const path of ['/tests/x.mjs','/scripts/build-pages.mjs','/docs/x.md','/workers/x','/server/pricing.js',
    '/_worker.js/server/pricing.js','/admin-base.css','/brake-sensitive-words.txt']) {
    assert.equal((await get(path)).status, 404, path);
  }
  const res = await get('/api/pricing-period?rates=1');
  assert.equal(res.status, 200);
  assert.equal((await res.json()).rates.pro_out, 13.5);
  present('brake-sensitive-words.txt');
});
