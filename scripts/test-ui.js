import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { coverSVG } from '../bridge/covers.js';
const b = await chromium.launch({ executablePath: process.env.CHROMIUM_BIN || '/usr/bin/chromium' });
try {
  const page = await b.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    serviceWorkers: 'block',
  });
  page.setDefaultTimeout(5500);
  const host = 'https://example.org';
  const card = {
    title: 'Check the feed',
    project: 'Fixture',
    branch: 'main',
    summary:
      '**Done.**\n\n- [Changes](https://example.org/pr)\n- Tests in `main`\n- [bad](javascript:bad)\n\n![inert](https://example.org/img)\n\n<img src=x onerror="bad()">\n\n' +
      'Details. '.repeat(32),
    media_url: '/api/media/demo',
    created_at: new Date().toISOString(),
    url: 't3-thread://v2/test/thread',
  };
  const passcode = crypto.randomUUID();
  await page.route('**/*', async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === '/api/media/demo') {
      assert.equal(route.request().headers().authorization, 'Bearer ' + passcode);
      return route.fulfill({ contentType: 'image/svg+xml', body: coverSVG(card) });
    }
    const asset = pathname === '/' ? '/index.html' : pathname;
    const type = { html: 'text/html', js: 'text/javascript', css: 'text/css' }[asset.split('.').pop()];
    if (!type) return route.abort();
    await route.fulfill({ contentType: type, body: await readFile('worker/public' + asset) });
  });
  const actions = [];
  await page.addInitScript((s) => sessionStorage.setItem('t3_swipe_token', s), passcode);
  await page.route('**/api/events', (r) =>
    r.fulfill({
      json: {
        events: ['turn_completed', 'pr_ready', 'pending_question', 'error'].map((status, i) => ({
          ...card,
          id: String(i),
          delivery: null,
          project: i === 2 ? 'Atlas' : card.project,
          subtitle: i === 3 ? 'Short' : null,
          status,
        })),
      },
    }),
  );
  await page.route('**/api/actions', (r) => {
    actions.push(r.request().postDataJSON().kind);
    return r.fulfill({ status: 201, json: { delivery: 'queued' } });
  });
  const url = 'https://example.org/v1';
  let settings = { enabled: false, model: 'test', url, limit: 180, urls: [url] };
  await page.route('**/api/settings', (r) => {
    if (r.request().method() === 'POST') settings = { ...settings, ...r.request().postDataJSON() };
    return r.fulfill({ json: settings });
  });
  await page.goto(host);
  await page.waitForFunction(() => {
    let el = document.querySelector('.card-media.is-loaded');
    return el && getComputedStyle(el).opacity === '1';
  });
  assert.equal(await page.locator('.thread-link').first().getAttribute('href'), card.url);
  const summary = page.locator('.card-summary').first();
  assert.equal(await summary.locator('strong').textContent(), 'Done.');
  assert.equal(await summary.locator('a').count(), 1);
  assert.equal(await summary.locator('li').count(), 3);
  assert.equal(await summary.locator('code').textContent(), 'main');
  assert.equal(await summary.locator('img,script').count(), 0);
  await page.locator('.read-more').first().click();
  assert.ok(await page.isVisible('#reader-content'));
  await page.click('#reader-close');
  await page.click('#filter-toggle');
  await page.selectOption('#project-filter', 'Atlas');
  assert.equal(await page.textContent('#filter-apply'), 'Показать 1 событие');
  await page.click('#filter-close');
  assert.equal(await page.locator('.event-card').count(), 4);
  await page.click('#filter-toggle');
  await page.check('input[value="pending_question"]');
  await page.click('#filter-apply');
  assert.equal(await page.locator('.event-card').count(), 1);
  await page.click('#filter-toggle');
  await page.click('#filter-reset');
  await page.click('#filter-apply');
  assert.equal(await page.locator('.event-card').count(), 4);
  await page.click('#settings-toggle');
  await page.check('#ai-enabled');
  await page.fill('#ai-limit', '90');
  await page.fill('#ai-model', 'small');
  await page.fill('#ai-url', 'https://example.org/other');
  await page.click('#settings-save');
  assert.equal(settings.enabled, false);
  assert.ok(await page.isVisible('#ai-error'));
  await page.fill('#ai-url', url);
  await page.click('#settings-save');
  await page.waitForSelector('#settings-dialog', { state: 'hidden' });
  assert.deepEqual(settings, { enabled: true, url, urls: [url], model: 'small', limit: 90 });
  await page.click('#settings-toggle');
  await page.waitForSelector('#ai-limit:enabled');
  assert.equal(await page.inputValue('#ai-limit'), '90');
  await page.click('#settings-close');
  console.log('Markdown, reader, filters and settings OK');
  assert.equal(await page.locator('#feed').evaluate((el) => el.scrollTop), 0);
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, x) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: x ? [{ x, y: 340 }] : [] });
  async function swipe(start, step) {
    await touch('touchStart', start);
    for (let i = 1; i <= 6; i++) await touch('touchMove', start + step * i);
    await touch('touchEnd');
  }
  const at = (i) =>
    page.waitForFunction(
      (i) => Math.abs(document.querySelector('.event-card').parentNode.scrollTop - i * innerHeight) < 2,
      i,
    );
  await swipe(85, 38);
  await at(1);
  await swipe(300, -38);
  await at(2);
  await swipe(85, 38);
  await page.waitForSelector('#comment-dialog[open]');
  assert.deepEqual(actions, ['approve', 'skip']);
  assert.ok(await page.isDisabled('#comment-submit'));
  await page.fill('#comment-input', 'test');
  await page.click('#comment-submit');
  await at(3);
  assert.deepEqual(actions, ['approve', 'skip', 'comment']);
  console.log('Touch gestures and pending input OK', actions);
} finally {
  await b.close();
}
