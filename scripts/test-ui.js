import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { coverSVG } from '../bridge/covers.js';
const b = await chromium.launch({ executablePath: process.env.CHROMIUM_BIN || '/usr/bin/chromium' });
try {
  const page = await b.newPage({
    viewport: { width: 390, height: 844 },
    locale: 'en-US',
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
  assert.equal(await page.locator('html').getAttribute('lang'), 'en');
  assert.equal(await page.locator('[data-control="primary"]').first().textContent(), 'Settle');
  const buttonGap = () => page.locator('[data-control="primary"]').first()
    .evaluate((button) => window.innerHeight - button.getBoundingClientRect().bottom);
  assert.equal(await buttonGap(), 10);
  await page.setViewportSize({ width: 440, height: 956 });
  // Chromium does not reproduce WebKit's initial short containing block.
  // Model it explicitly, keeping vh at the physical viewport height.
  const measured = await page.evaluate(() => {
    const root = document.documentElement;
    root.style.setProperty('--safe-top', '62px');
    root.style.setProperty('--safe-bottom', '34px');
    const sheet = document.querySelector('link[rel="stylesheet"]').sheet;
    const rule = [...sheet.cssRules].find((r) => r.media?.mediaText.includes('display-mode: standalone'));
    const query = rule.media.mediaText;
    const index = [...sheet.cssRules].indexOf(rule);
    sheet.insertRule('html { height: calc(100vh - var(--safe-top)); transform: translateZ(0); }', index);
    const before = root.getBoundingClientRect().height;
    // Activate the same CSS declarations as a Home Screen launch.
    rule.media.mediaText = 'all';
    const after = root.getBoundingClientRect().height;
    return { before, after, query };
  });
  assert.match(measured.query, /display-mode: fullscreen/);
  assert.equal(measured.before, 894);
  assert.equal(measured.after, 956);
  assert.equal(await buttonGap(), 34);
  if (process.env.UI_GAP_SCREENSHOT) await page.screenshot({ path: process.env.UI_GAP_SCREENSHOT });
  await page.setViewportSize({ width: 956, height: 440 });
  await page.evaluate(() => {
    document.documentElement.style.setProperty('--safe-top', '0px');
    document.documentElement.style.setProperty('--safe-bottom', '21px');
  });
  assert.equal(await buttonGap(), 21);
  await page.setViewportSize({ width: 440, height: 956 });
  await page.evaluate(() => {
    document.documentElement.style.setProperty('--safe-top', '62px');
    document.documentElement.style.setProperty('--safe-bottom', '34px');
  });
  assert.equal(await buttonGap(), 34);
  console.log('Button gaps: browser 10, simulated Home Screen 34, landscape 21, portrait again 34');
  await page.click('#settings-toggle');
  assert.equal(await page.textContent('#settings-heading'), 'Settings');
  await Promise.all([page.waitForEvent('load'), page.selectOption('#language', 'ru')]);
  await page.waitForSelector('.card-summary');
  assert.equal(await page.locator('html').getAttribute('lang'), 'ru');
  assert.equal(await page.locator('[data-control="primary"]').first().textContent(), 'Принять');
  assert.equal(await page.locator('.card-title').first().textContent(), card.title);
  await page.setViewportSize({ width: 390, height: 844 });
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
  // Access sessions do not have the extra passcode sign-out row.
  await page.setViewportSize({ width: 320, height: 568 });
  await page.evaluate(() => sessionStorage.removeItem('t3_swipe_token'));
  await page.click('#refresh-button');
  await page.waitForSelector('#refresh-button:not(.is-spinning)');
  await page.click('#settings-toggle');
  await page.waitForSelector('#ai-limit:enabled');
  await page.locator('#settings-dialog').evaluate(async (dialog) => {
    await Promise.allSettled(dialog.getAnimations().map((animation) => animation.finished));
  });
  assert.ok(await page.isHidden('#signout-row'));
  const bounds = await page.locator('#settings-dialog').evaluate((dialog) => ({
    overflow: dialog.scrollHeight - dialog.clientHeight,
    offset: dialog.scrollTop,
    bottom: dialog.querySelector('#settings-save').getBoundingClientRect().bottom,
  }));
  assert.equal(bounds.overflow, 0);
  assert.equal(bounds.offset, 0);
  assert.ok(bounds.bottom <= 568);
  if (process.env.UI_SCREENSHOT) await page.screenshot({ path: process.env.UI_SCREENSHOT });
  console.log('320×568 settings fit without scrolling', bounds);
  await page.click('#settings-close');
  await page.evaluate((token) => sessionStorage.setItem('t3_swipe_token', token), passcode);
  await page.setViewportSize({ width: 390, height: 844 });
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
      (i) =>
        Math.abs(
          document.querySelector('.event-card').parentNode.scrollTop -
            i * document.querySelector('.event-card').clientHeight,
        ) < 2,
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
  await page.locator('[data-control="primary"]').last().click();
  await page.waitForSelector('#comment-dialog[open]');
  assert.deepEqual(actions, ['approve', 'skip', 'comment']);
  await page.click('#comment-close');
  await page.click('#settings-toggle');
  await Promise.all([page.waitForEvent('load'), page.selectOption('#language', 'en')]);
  await page.waitForSelector('.card-summary');
  assert.equal(await page.locator('html').getAttribute('lang'), 'en');
  console.log('Touch gestures and pending input OK', actions);
  // A keyboard focus ring on the scroller used to show as white seams between cards.
  await page.keyboard.press('Tab');
  await page.focus('#feed');
  assert.equal(await page.locator('#feed').evaluate(el => getComputedStyle(el).outlineStyle), 'none');
  const measuredCard = () => page.locator('.event-card').first().evaluate(root => {
    const rect = selector => root.querySelector(selector)?.getBoundingClientRect();
    const media = rect('.card-media-wrap');
    const icon = rect('.delivery-mark svg');
    return {
      height: media.height,
      title: rect('.card-title').top,
      centered: !!icon && Math.abs(icon.y + icon.height / 2 - media.y - media.height / 2) < 1 &&
        Math.abs(icon.x + icon.width / 2 - media.x - media.width / 2) < 1,
      dimmed: getComputedStyle(root.querySelector('.card-gesture-layer'), '::after').content !== 'none',
    };
  });
  const events = Array.from({length: 42}, (_,index)=>({...card,id:String(index),status:'turn_completed',
    title:'Review mobile navigation', summary:'Swipe decisions are ready for review.', decision_kind:'approve'}));
  await page.route('**/api/events', route=>route.fulfill({json:{events}}));
  const refresh = async () => {
    await page.click('#refresh-button');
    await page.waitForSelector('#refresh-button:not(.is-spinning)');
    await page.evaluate(()=>document.querySelector('#toast-region').replaceChildren());
  };
  await refresh();
  const original = await measuredCard();
  assert.equal(original.dimmed, false);
  for (const [delivery, icon] of Object.entries({
    queued:'clock', delivered:'check', skipped:'close', dry_run:'trial', failed:'warning', uncertain:'unknown',
  })) {
    events[0].delivery = delivery;
    await refresh();
    const badge = page.locator('.delivery-mark').first();
    assert.equal(await badge.getAttribute('data-icon'), icon);
    assert.deepEqual(await measuredCard(),{...original, dimmed:true, centered:true});
    if (delivery === 'delivered' && process.env.UI_MARK_SCREENSHOT) {
      await page.screenshot({path:process.env.UI_MARK_SCREENSHOT});
    }
  }
  assert.equal(await page.locator('.delivery-banner').count(),0);
  await page.focus('#feed');
  for (const index of [12, 20, 32, 41, 0]) {
    await page.locator('#feed').evaluate((feed, i) => feed.scrollTop = feed.clientHeight * i,index);
    await at(index);
    assert.equal(await page.locator('#feed').evaluate(el => getComputedStyle(el).outlineWidth),'0px');
  }
  console.log('42 cards, focus, status overlays and stable card geometry OK');
} finally {
  await b.close();
}
