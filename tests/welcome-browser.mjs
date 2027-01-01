// Optional real-engine regression check. Run from the repository root with Playwright:
//   node tests/welcome-browser.mjs firefox chromium webkit
// Use COLA_CHROMIUM for a system Chromium. All requests stay in local fixtures.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildPages } from '../scripts/build-pages.mjs';

const playwright = createRequire(import.meta.url)(process.env.COLA_PLAYWRIGHT || 'playwright');
const origin = 'https://welcome.test';
const engines = process.argv.slice(2);
const out = mkdtempSync(join(tmpdir(), 'cola-welcome-'));

async function check(browser) {
  const page = await browser.newPage({ viewport: {width:1366, height:768}, reducedMotion:'no-preference' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => {
    const request = route.request();
    const { origin: host, pathname } = new URL(request.url());
    if (host !== origin || request.method() !== 'GET') return route.abort();
    // Keep the normal/compact verification slot in the form, without loading the SDK.
    if (pathname === '/api/turnstile-key') return route.fulfill({json:{ok:false}});
    if (pathname.startsWith('/api/')) return route.fulfill({json:{}});
    return route.fulfill({path:join(out, pathname === '/' ? 'index.html' : pathname)});
  });
  await page.goto(origin);
  const steps = page.locator('#entrySteps button');
  const at = async index => {
    await page.waitForFunction(i => {
      const pages = document.getElementById('entryPages');
      const section = pages.children[i];
      return section.hasAttribute('data-current') &&
        document.querySelectorAll('#entrySteps button')[i].getAttribute('aria-current') === 'step' &&
        Number(document.getElementById('entryCount').textContent) === i + 1 &&
        Math.abs(pages.scrollTop - section.offsetTop) < 2 &&
        (matchMedia('(prefers-reduced-motion: reduce)').matches || section.querySelector('.entry-frame canvas'));
    }, index, {timeout:8000});
  };
  await at(0);
  await page.locator('.entry-next').first().click();
  await at(1);
  await page.keyboard.press('PageDown');
  await at(2);
  await page.keyboard.press('Home');
  await at(0);
  // A late scrollend from the last navigation must not consume a new request.
  await page.locator('#entryPages').evaluate(pages => {
    pages.querySelector('.entry-next').click();
    pages.dispatchEvent(new Event('scrollend'));
    pages.scrollTo({top:0, behavior:'instant'});
  });
  await at(1);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await at(3);
  await page.keyboard.press('Home');
  await at(0);
  await page.locator('#entryPricing').press('Enter');
  await at(3);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'entryModels');
  for (const index of [4, 0, 2, 1, 0]) {
    await steps.nth(index).click();
    await at(index);
  }
  await page.mouse.move(200, 300);
  await page.mouse.wheel(0, 680);
  await at(1);
  await page.keyboard.press('Home');
  await at(0);

  await page.emulateMedia({reducedMotion:'reduce'});
  await page.keyboard.press('End');
  await at(4);
  await page.locator('#entryJoin').click();
  await page.locator('#loginTsRetry:enabled').waitFor();
  for (const [width, height] of [[568,320], [667,375], [844,390], [896,480], [320,568], [390,844]]) {
    await page.setViewportSize({width,height});
    const layout = await page.locator('#entryAuth').evaluate(scroller => {
      const rect = selector => document.querySelector(selector).getBoundingClientRect();
      const viewport = scroller.getBoundingClientRect();
      scroller.scrollTop = 0;
      const heading = rect('#entryFormTitle');
      scroller.scrollTop = scroller.scrollHeight;
      const buttons = rect('.entry-actions');
      return {
        headerClear: rect('.entry-top').bottom <= viewport.top && heading.top >= viewport.top,
        buttonsVisible: buttons.top >= viewport.top && buttons.bottom <= viewport.bottom,
        fitsWidth: scroller.scrollWidth === scroller.clientWidth,
      };
    });
    assert.deepEqual(layout, {headerClear:true, buttonsVisible:true, fitsWidth:true}, width + '×' + height);
  }
  await page.locator('#entryBack').click();
  await at(4);
  assert.deepEqual(errors, []);
}

try {
  buildPages(out);
  for (const name of engines.length ? engines : ['firefox']) {
    const browser = await playwright[name].launch(name === 'chromium' ? {executablePath:process.env.COLA_CHROMIUM} : {});
    try {
      await check(browser);
      console.log('PASS', name, 'welcome navigation, animated scenes, focus and login scroll area');
    } finally { await browser.close(); }
  }
} finally { rmSync(out, {recursive:true, force:true}); }
