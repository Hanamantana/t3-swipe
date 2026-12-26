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
    url: 't3-thread://v2/test/mcp:demo',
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
  const priorityUrl = 'https://priority.example.org/v1';
  const serverUrls = [url];
  const serverProviders = [
    { url: priorityUrl, model: 'jev-1', kind: 'decisions' },
    { url, model: 'small', kind: 'chat' },
  ];
  let lastSettingsPost = null;
  let settings = {
    enabled: false,
    model: 'test',
    url,
    limit: 180,
    urls: serverUrls,
    summaryInstructions: '',
    grouping: false,
    priority: {
      enabled: false,
      url: priorityUrl,
      model: 'jev-1',
      instructions: '',
      projects: { Legacy: 5 },
      providers: serverProviders,
    },
  };
  await page.route('**/api/settings', (r) => {
    if (r.request().method() === 'POST') {
      const body = r.request().postDataJSON();
      lastSettingsPost = body;
      assert.equal(Object.hasOwn(body, 'urls'), false);
      assert.equal(Object.hasOwn(body.priority, 'providers'), false);
      settings = {
        ...settings,
        ...body,
        urls: settings.urls,
        priority: {
          ...settings.priority,
          ...body.priority,
          providers: settings.priority.providers,
        },
      };
    }
    return r.fulfill({ json: settings });
  });
  await page.goto(host);
  await page.waitForFunction(() => {
    let el = document.querySelector('.card-media.is-loaded');
    return el && getComputedStyle(el).opacity === '1';
  });
  const thread = page.locator('.thread-link').first();
  assert.equal(await thread.getAttribute('href'), 'https://app.t3.codes/threads/test/mcp%3Ademo');
  assert.equal(await thread.getAttribute('target'), null);
  assert.equal(await page.locator('html').getAttribute('lang'), 'en');
  assert.equal(await page.locator('[data-control="primary"]').first().textContent(), 'Settle');
  const buttonGap = () =>
    page
      .locator('[data-control="primary"]')
      .first()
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
    const rule = [...sheet.cssRules].find((r) =>
      r.media?.mediaText.includes('display-mode: standalone'),
    );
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
  await page.click('#ai-details > summary');
  await page.fill('#ai-limit', '90');
  await page.fill('#ai-model', 'small');
  await page.fill('#ai-url', 'https://example.org/other');
  await page.click('#settings-save');
  assert.equal(settings.enabled, false);
  assert.ok(await page.isVisible('#ai-error'));
  await page.fill('#ai-url', url);
  await page.click('#settings-save');
  await page.waitForSelector('#settings-dialog', { state: 'hidden' });
  assert.deepEqual(lastSettingsPost, {
    enabled: true,
    url,
    model: 'small',
    limit: 90,
    summaryInstructions: '',
    grouping: false,
    priority: {
      enabled: false,
      url: priorityUrl,
      model: 'jev-1',
      instructions: '',
      projects: { Legacy: 5 },
    },
  });
  await page.click('#settings-toggle');
  await page.click('#ai-details > summary');
  await page.waitForSelector('#ai-limit:enabled');
  assert.equal(await page.inputValue('#ai-limit'), '90');
  await page.click('#settings-close');
  // Access sessions do not have the extra passcode sign-out row.
  await page.setViewportSize({ width: 320, height: 568 });
  await page.evaluate(() => sessionStorage.removeItem('t3_swipe_token'));
  await page.click('#refresh-button');
  await page.waitForSelector('#refresh-button:not(.is-spinning)');
  await page.click('#settings-toggle');
  await page.waitForSelector('#settings-save:enabled');
  await page.locator('#settings-dialog').evaluate(async (dialog) => {
    await Promise.allSettled(dialog.getAnimations().map((animation) => animation.finished));
  });
  assert.ok(await page.isHidden('#signout-row'));
  const bounds = await page.locator('#settings-dialog').evaluate((dialog) => ({
    overflow: dialog.scrollHeight - dialog.clientHeight,
    overflowX: dialog.scrollWidth - dialog.clientWidth,
    offset: dialog.scrollTop,
    bottom: dialog.querySelector('#settings-save').getBoundingClientRect().bottom,
  }));
  assert.equal(bounds.overflow, 0);
  assert.equal(bounds.overflowX, 0);
  assert.equal(bounds.offset, 0);
  assert.ok(bounds.bottom <= 568);
  if (process.env.UI_SCREENSHOT) await page.screenshot({ path: process.env.UI_SCREENSHOT });
  await page.click('#priority-details > summary');
  const expandedOverflowX = await page
    .locator('#settings-dialog')
    .evaluate((dialog) => dialog.scrollWidth - dialog.clientWidth);
  assert.equal(expandedOverflowX, 0);
  if (process.env.UI_SAMPLE_DIR) {
    await page.screenshot({ path: process.env.UI_SAMPLE_DIR + '/settings-320-expanded.png' });
  }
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
  assert.equal(await page.locator('#feed').evaluate((el) => getComputedStyle(el).outlineStyle), 'none');
  const measuredCard = () =>
    page
      .locator('.event-card')
      .first()
      .evaluate((root) => {
        const rect = (selector) => root.querySelector(selector)?.getBoundingClientRect();
        const media = rect('.card-media-wrap');
        const icon = rect('.delivery-mark svg');
        return {
          height: media.height,
          title: rect('.card-title').top,
          centered:
            !!icon &&
            Math.abs(icon.y + icon.height / 2 - media.y - media.height / 2) < 1 &&
            Math.abs(icon.x + icon.width / 2 - media.x - media.width / 2) < 1,
          dimmed:
            getComputedStyle(root.querySelector('.card-gesture-layer'), '::after').content !== 'none',
        };
      });
  const events = Array.from({ length: 42 }, (_, index) => ({
    ...card,
    id: String(index),
    status: 'turn_completed',
    title: 'Review mobile navigation',
    summary: 'Swipe decisions are ready for review.',
    decision_kind: 'approve',
  }));
  await page.route('**/api/events', (route) => route.fulfill({ json: { events } }));
  const refresh = async () => {
    await page.click('#refresh-button');
    await page.waitForSelector('#refresh-button:not(.is-spinning)');
    await page.evaluate(() => document.querySelector('#toast-region').replaceChildren());
  };
  await refresh();
  const original = await measuredCard();
  assert.equal(original.dimmed, false);
  for (const [delivery, icon] of Object.entries({
    queued: 'clock',
    delivered: 'check',
    skipped: 'close',
    dry_run: 'trial',
    failed: 'warning',
    uncertain: 'unknown',
  })) {
    events[0].delivery = delivery;
    await refresh();
    const badge = page.locator('.delivery-mark').first();
    assert.equal(await badge.getAttribute('data-icon'), icon);
    assert.deepEqual(await measuredCard(), { ...original, dimmed: true, centered: true });
    if (delivery === 'delivered' && process.env.UI_MARK_SCREENSHOT) {
      await page.screenshot({ path: process.env.UI_MARK_SCREENSHOT });
    }
  }
  assert.equal(await page.locator('.delivery-banner').count(), 0);
  await page.focus('#feed');
  for (const index of [12, 20, 32, 41, 0]) {
    await page.locator('#feed').evaluate((feed, i) => (feed.scrollTop = feed.clientHeight * i), index);
    await at(index);
    assert.equal(await page.locator('#feed').evaluate((el) => getComputedStyle(el).outlineWidth), '0px');
  }
  console.log('42 cards, focus, status overlays and stable card geometry OK');

  // The server ranks before pagination. A refresh should reveal the new head
  // when at the top and keep the reader on the same card further down.
  events.unshift({ ...card, id: 'urgent-error', status: 'error' });
  await refresh();
  await at(0);
  assert.equal(await page.locator('.event-card').first().getAttribute('data-event-id'), 'urgent-error');
  await page.keyboard.press('ArrowDown');
  await at(1);
  events.unshift({ ...card, id: 'urgent-question', status: 'pending_question' });
  await refresh();
  await at(2);
  assert.deepEqual(
    await page
      .locator('.event-card')
      .evaluateAll((cards) => cards.slice(0, 3).map((c) => c.dataset.eventId)),
    ['urgent-question', 'urgent-error', '0'],
  );
  console.log('Priority refresh and reading position OK');

  // Switch to a decision-only feed. Never issue an ordinary comment or settle
  // when the user picks a structured answer.
  const question = {
    id: '0',
    header: 'Navigation',
    question: 'Which navigation should we ship?',
    options: [
      { label: 'Bottom tabs', description: 'Quick thumb access' },
      { label: 'Sidebar', description: 'Room for more destinations' },
    ],
    multiSelect: false,
    required: true,
    allowCustomAnswer: true,
  };
  const decision = (id, type, questions, source = 'native') => ({
    ...card,
    title: 'Choose a layout',
    summary: 'Pick a version.',
    id,
    status: 'pending_question',
    media_urls: ['/api/media/demo'],
    interaction: { type, source, questions },
  });
  const binary = decision('binary', 'decision', [question]);
  const multi = decision('multi', 'choice', [
    { ...question, multiSelect: true },
    { ...question, id: '1', options: [], question: 'Why?' },
  ]);
  const compare = decision(
    'compare',
    'compare',
    [{ ...question, options: question.options.map((o, mediaIndex) => ({ ...o, mediaIndex })) }],
    'mcp',
  );
  compare.media_urls = ['/api/media/left', '/api/media/right'];
  compare.interaction.gallery = [0, 1];
  const review = decision(
    'review',
    'review',
    [
      {
        ...question,
        question: 'Approve the design?',
        options: [{ label: 'Approve' }, { label: 'Request changes' }],
      },
    ],
    'mcp',
  );
  review.media_urls = compare.media_urls;
  review.interaction.gallery = [0, 1];
  const info = {
    ...card,
    id: 'info',
    title: 'Deploy finished',
    status: 'turn_completed',
    interaction: { source: 'mcp', type: 'info', questions: [] },
  };
  const pr = {
    ...card,
    id: 'pr',
    title: 'Navigation',
    status: 'pr_ready',
    review: {
      state: 'open',
      number: 42,
      changedFiles: 7,
      checks: 'passing',
      additions: 40,
      deletions: 2,
    },
  };
  const batch = [binary, multi, compare, review, pr, info];
  await page.route('**/api/events', (route) => route.fulfill({ json: { events: batch } }));
  await page.route(/\/api\/media\/(left|right)$/, async (route) => {
    assert.equal(route.request().headers().authorization, 'Bearer ' + passcode);
    const icon = route.request().url().endsWith('left') ? 'icon-192.png' : 'icon-maskable-512.png';
    await route.fulfill({
      contentType: 'image/png',
      body: await readFile('worker/public/icons/' + icon),
    });
  });
  const sent = [];
  await page.route('**/api/actions', (route) => {
    const data = route.request().postDataJSON();
    sent.push(data);
    batch.find((e) => e.id === data.event_id).delivery = 'queued';
    return route.fulfill({ status: 201, json: { delivery: 'queued' } });
  });
  const byId = (id) => page.locator('[data-event-id="' + id + '"]');
  const shot = async (name) => {
    if (process.env.UI_SAMPLE_DIR)
      await page.screenshot({ path: process.env.UI_SAMPLE_DIR + '/' + name + '.png' });
  };
  await refresh();
  await page.click('#mode-decisions');
  assert.equal(await page.locator('.event-card').count(), 4);
  assert.equal(await page.textContent('#mode-count'), '4');
  await byId('binary').locator('.card-media.is-loaded').waitFor();
  await shot('binary');
  const flick = async (x, step) => {
    const point = (type, px) =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints: px ? [{ x: px, y: 185 }] : [] });
    await point('touchStart', x);
    for (let i = 1; i <= 6; i++) await point('touchMove', x + step * i);
    await point('touchEnd');
  };
  await flick(310, -36);
  await byId('binary').waitFor({ state: 'detached' });
  assert.equal(sent[0].kind, 'answer');
  assert.deepEqual(sent[0].answer.answers, [{ indices: [0], custom: '' }]);
  await byId('multi').locator('[data-control="primary"]').click();
  const dialog = page.locator('.decision-dialog[open]');
  await dialog.waitFor();
  await dialog.locator('input[type="checkbox"]').first().check();
  await dialog.locator('input[type="checkbox"]').last().check();
  await dialog.locator('.decision-custom-input').last().fill('Both formats.');
  await shot('multi');
  await dialog.locator('button[type="submit"]').click();
  await byId('multi').waitFor({ state: 'detached' });
  assert.deepEqual(sent[1].answer, {
    answers: [
      { indices: [0, 1], custom: '' },
      { indices: [], custom: 'Both formats.' },
    ],
    comment: '',
  });
  await byId('compare').locator('.decision-img.is-loaded').first().waitFor();
  await shot('compare');
  await byId('compare').locator('.decision-compare-image-btn').first().click();
  await page.waitForSelector('.decision-lightbox[open]');
  await page.keyboard.press('Escape');
  await byId('compare').locator('[data-control="primary"]').click();
  await byId('compare').waitFor({ state: 'detached' });
  assert.deepEqual(sent[2].answer.answers[0].indices, [1]);
  await byId('review').locator('[data-control="comment"]').click();
  await dialog.locator('input[value="1"]').check();
  await dialog.locator('.decision-comment-input').fill('Please increase contrast');
  await dialog.locator('button[type="submit"]').click();
  await byId('review').waitFor({ state: 'detached' });
  assert.deepEqual(sent[3].answer.answers[0].indices, [1]);
  assert.equal(sent[3].answer.comment, 'Please increase contrast');
  await page.click('#mode-all');
  await byId('pr').locator('.read-more').click();
  assert.match(await page.textContent('#reader-content .review-line'), /PR #42.*7 files/);
  await page.click('#reader-close');
  await byId('info').locator('[data-control="primary"]').click();
  await byId('info').locator('.delivery-mark').waitFor();
  assert.deepEqual(
    sent.map((a) => a.kind),
    ['answer', 'answer', 'answer', 'answer', 'skip'],
  );
  console.log('Binary, multi, custom, comparison, zoom, review notes, notification and PR OK');

  // Smart Priority score/reason, Smart Grouping history dialog, settings/boosts,
  // position-preserving refresh after save, and missing-provider graceful fallback.
  let smartEvents = [
    {
      ...card,
      id: 'smart-1',
      title: 'Fix payment retry',
      project: 'Atlas',
      status: 'error',
      summary:
        'Payment retries are still failing after the deploy. Pause the rollout and check the retry policy.',
      subtitle: 'Payment retries failed after the deploy. Pause the rollout.',
      priority: { score: 92, source: 'decisions', confidence: 0.91, reason: 'urgent' },
      historyCount: 2,
    },
    {
      ...card,
      id: 'smart-2',
      title: 'Review layout PR',
      project: 'Fixture',
      status: 'pr_ready',
      summary: 'Ready for review.',
      priority: { score: 64, source: 'chat', confidence: 0.72, reason: 'review' },
      historyCount: 0,
    },
  ];
  await page.route('**/api/events', (route) => route.fulfill({ json: { events: smartEvents } }));
  const historyRequests = [];
  await page.route('**/api/events/*/history', (route) => {
    assert.equal(route.request().headers().authorization, 'Bearer ' + passcode);
    historyRequests.push(new URL(route.request().url()).pathname);
    return route.fulfill({
      json: {
        events: [
          {
            title: 'Earlier retry check',
            summary:
              '**Retried.** [Log](https://example.org/log) [bad](javascript:alert(1))\n\n<script>bad()</script><img src=x onerror="bad()">',
            created_at: new Date(Date.now() - 3600_000).toISOString(),
            status: 'turn_completed',
            subtitle: 'Second attempt failed',
            delivery: 'delivered',
            url: 't3-thread://v2/test/mcp:demo',
          },
          {
            title: 'Initial run',
            summary: 'Timed out after 10s.',
            created_at: new Date(Date.now() - 7200_000).toISOString(),
            status: 'error',
            subtitle: null,
            delivery: null,
            url: 'javascript:bad()',
          },
        ],
      },
    });
  });

  await refresh();
  const checkPriority = async (id, label) => {
    await byId(id).locator('.read-more').click();
    assert.equal(await page.textContent('#reader-content .priority-meta'), label);
    await page.click('#reader-close');
  };
  await checkPriority('smart-1', '92 · Urgent');
  assert.ok((await byId('smart-2').locator('.priority-meta').count()) === 0);
  assert.equal(await byId('smart-1').locator('.history-btn').textContent(), 'History (2)');
  assert.ok(await byId('smart-2').locator('.history-btn').isHidden());
  await page.setViewportSize({ width: 320, height: 568 });
  assert.ok(
    await byId('smart-1')
      .locator('.card-link-row')
      .evaluate((el) => el.scrollWidth <= el.clientWidth),
  );
  await page.setViewportSize({ width: 390, height: 844 });
  if (process.env.UI_SAMPLE_DIR) {
    await byId('smart-1').locator('.card-media.is-loaded').waitFor();
    await page.evaluate(() => Promise.allSettled(document.getAnimations().map((a) => a.finished)));
    await page.screenshot({ path: process.env.UI_SAMPLE_DIR + '/smart-card.png' });
  }

  // History dialog: safe markdown, read-only, no actions.
  await at(0);
  assert.equal(await page.textContent('#position-counter'), '1 / 2');
  await byId('smart-1').locator('.history-btn').click();
  await page.waitForSelector('#history-dialog[open]');
  await page.locator('#history-content .history-item').first().waitFor();
  assert.deepEqual(historyRequests, ['/api/events/smart-1/history']);
  assert.equal(await page.locator('#history-content .history-item').count(), 2);
  const firstHistory = page.locator('#history-content .history-item').first();
  assert.equal(await firstHistory.locator('strong').textContent(), 'Retried.');
  assert.equal(await firstHistory.locator('script, img').count(), 0);
  assert.equal(
    await firstHistory.locator('a.thread-link').getAttribute('href'),
    'https://app.t3.codes/threads/test/mcp%3Ademo',
  );
  assert.equal(
    await page.locator('#history-content [data-control], #history-content button').count(),
    0,
  );
  assert.equal(await firstHistory.locator('.history-item-summary a').count(), 1);
  assert.equal(await page.locator('#history-content .history-item').last().locator('a').count(), 0);
  if (process.env.UI_SAMPLE_DIR) {
    await page.screenshot({ path: process.env.UI_SAMPLE_DIR + '/history.png' });
  }
  await page.click('#history-close');
  await page.waitForSelector('#history-dialog', { state: 'hidden' });

  // Scroll to second card, open Settings, validate priority URL error, edit summary
  // instructions, grouping, priority criteria and project boosts, then save and
  // confirm refresh updates priority/summary without losing position.
  await page.keyboard.press('ArrowDown');
  await at(1);
  await page.click('#settings-toggle');
  await page.waitForSelector('#settings-save:enabled');
  await page.click('#ai-details > summary');
  await page.fill('#ai-instructions', 'Focus on root cause.');
  await page.check('#grouping-enabled');
  await page.check('#priority-enabled');
  await page.click('#priority-details > summary');
  await page.fill('#priority-url', 'https://unapproved.example.org/v1');
  await page.click('#settings-save');
  assert.ok(await page.isVisible('#ai-error'));
  assert.equal(settings.priority.enabled, false);

  await page.fill('#priority-url', url);
  await page.dispatchEvent('#priority-url', 'change');
  assert.equal(await page.inputValue('#priority-model'), 'small');
  await page.fill('#priority-instructions', 'Elevate blockers.');
  await page
    .locator('#priority-projects .boost-row[data-project="Atlas"] .boost-step[data-step="1"]')
    .click();
  await page
    .locator('#priority-projects .boost-row[data-project="Atlas"] .boost-step[data-step="1"]')
    .click();
  await page.locator('#priority-projects .boost-row[data-project="Fixture"] .boost-input').fill('-5');
  await page.locator('#priority-projects .boost-row[data-project="Legacy"] .boost-input').fill('0');
  if (process.env.UI_SAMPLE_DIR) {
    await page.screenshot({ path: process.env.UI_SAMPLE_DIR + '/settings-priority.png' });
  }
  smartEvents = [
    {
      ...smartEvents[0],
      priority: { score: 98, source: 'chat', confidence: 0.95, reason: 'blocked' },
      subtitle: 'Updated urgent summary.',
    },
    {
      ...smartEvents[1],
      priority: { score: 52, source: 'chat', confidence: 0.8, reason: 'routine' },
      summary: 'Updated review summary.',
    },
  ];
  await page.click('#settings-save');
  await page.waitForSelector('#settings-dialog', { state: 'hidden' });
  assert.deepEqual(lastSettingsPost, {
    enabled: true,
    url,
    model: 'small',
    limit: 90,
    summaryInstructions: 'Focus on root cause.',
    grouping: true,
    priority: {
      enabled: true,
      url,
      model: 'small',
      instructions: 'Elevate blockers.',
      projects: { Atlas: 2, Fixture: -5 },
    },
  });
  await page.waitForFunction(
    () =>
      document.querySelector('[data-event-id="smart-2"] .card-summary')?.textContent ===
      'Updated review summary.',
  );
  // Position stays anchored on smart-2 after save+reload.
  await at(1);
  assert.ok((await byId('smart-1').locator('.priority-meta').count()) === 0);
  await checkPriority('smart-2', '52 · Routine');
  assert.equal(await byId('smart-1').locator('.card-summary').textContent(), 'Updated urgent summary.');

  // Graceful handling when no summary or priority providers are configured.
  settings = {
    enabled: false,
    url: '',
    model: '',
    limit: 180,
    urls: [],
    summaryInstructions: '',
    grouping: false,
    priority: {
      enabled: false,
      url: '',
      model: '',
      instructions: '',
      projects: {},
      providers: [],
    },
  };
  await page.click('#settings-toggle');
  await page.waitForSelector('#grouping-enabled:enabled');
  assert.ok(await page.isDisabled('#ai-enabled'));
  assert.ok(await page.isDisabled('#priority-enabled'));
  assert.ok(await page.isEnabled('#settings-save'));
  await page.check('#grouping-enabled');
  smartEvents = smartEvents.map((event) => ({ ...event, priority: undefined }));
  await page.click('#settings-save');
  await page.waitForSelector('#settings-dialog', { state: 'hidden' });
  assert.equal(lastSettingsPost.enabled, false);
  assert.equal(lastSettingsPost.priority.enabled, false);
  assert.equal(lastSettingsPost.grouping, true);
  await byId('smart-2').locator('.read-more').click();
  assert.equal(await page.locator('#reader-content .priority-meta').count(), 0);
  await page.click('#reader-close');
  console.log('Smart Priority, Smart Grouping history, Smart Summary and boost settings OK');
  const attempt = crypto.randomUUID();
  const recoveryCalls = [];
  await page.route('**/api/actions/recover', (route) => {
    const data = route.request().postDataJSON();
    recoveryCalls.push(data);
    const item = smartEvents.find((e) => e.id === data.event_id);
    if (item) {
      item.delivery = data.operation === 'retry' ? 'queued' : 'skipped';
      item.recovery = null;
    }
    return route.fulfill({ json: { delivery: item.delivery } });
  });
  const baseCard = {
    ...card,
    title: 'Navigation update',
    summary: 'The local fix is ready. Push the changes to restart checks.',
    status: 'turn_completed',
    project: 'Example',
    branch: 'topic/navigation',
    review: {
      number: 18,
      state: 'open',
      mergeability: 'conflicting',
      changedFiles: 78,
      additions: 3298,
      deletions: 1222,
    },
    priority: {
      score: 47,
      source: 'decisions',
      confidence: 0.8,
      reason: 'blocked',
      nextAction: 'fix',
      actionConfidence: 0.92,
    },
  };
  smartEvents = [
    { ...baseCard, id: 'action' },
    {
      ...baseCard,
      id: 'recovery',
      decision_kind: 'approve',
      delivery: 'failed',
      recovery: { attempt, canRetry: true, stale: false },
      review: { number: 5, state: 'open', checks: 'pending' },
      summary: 'Build is running.',
    },
    {
      ...baseCard,
      id: 'uncertain',
      delivery: 'uncertain',
      decision_kind: 'comment',
      recovery: { attempt, canRetry: false, stale: false },
    },
  ];
  await refresh();
  await byId('action').locator('.card-media.is-loaded').waitFor();
  const settleFrame = async () =>
    page.evaluate(() => Promise.allSettled(document.getAnimations().map((a) => a.finished)));
  await page.setViewportSize({ width: 440, height: 956 });
  await page.locator('#feed').evaluate((el) => (el.scrollTop = 0));
  await at(0);
  await settleFrame();
  assert.equal(await byId('action').locator('.owner-action').textContent(), 'Resolve conflict');
  assert.equal(await byId('action').locator('.pr-state').textContent(), 'PR #18 open');
  assert.doesNotMatch(await byId('action').innerText(), /3298|topic\/navigation|47 ·|Completed/);
  await shot('conflict');
  await byId('action').locator('.read-more').click();
  assert.match(await page.textContent('#reader-content'), /topic\/navigation/);
  assert.match(await page.textContent('#reader-content'), /3298/);
  assert.match(await page.textContent('#reader-content'), /47 · Blocked/);
  await settleFrame();
  await shot('details');
  await page.click('#reader-close');
  smartEvents[0] = {
    ...baseCard,
    id: 'action',
    summary: 'The navigation update has shipped.',
    priority: { ...baseCard.priority, nextAction: 'none' },
    review: { number: 18, state: 'merged' },
  };
  await refresh();
  assert.equal(await byId('action').locator('.owner-action').textContent(), 'No action needed');
  assert.equal(await byId('action').locator('.pr-state').textContent(), 'PR #18 merged');
  await shot('merged');
  await page.keyboard.press('ArrowDown');
  await at(1);
  await settleFrame();
  const broken = byId('recovery');
  assert.ok(await broken.locator('[data-recover=retry]').isVisible());
  assert.equal(await broken.locator('.owner-action').textContent(), 'Waiting for CI');
  await shot('failed');
  await broken.locator('[data-recover=retry]').click();
  await broken.locator('[data-delivery="queued"]').waitFor();
  assert.deepEqual(recoveryCalls, [{ event_id: 'recovery', attempt, operation: 'retry' }]);
  await page.keyboard.press('ArrowDown');
  await at(2);
  assert.ok(await byId('uncertain').locator('[data-recover=retry]').isHidden());
  await byId('uncertain').locator('[data-recover=dismiss]').click();
  await byId('uncertain').waitFor({ state: 'detached' });
  assert.equal(recoveryCalls[1].operation, 'dismiss');
  assert.equal(sent.length, 5);
  console.log('PR and action cues, metadata in Details and recovery controls OK');

  // A conditional refresh keeps the current card, including when a delta
  // changes order. A missing reference must trigger one full resync.
  const snapshots = [];
  const first = { ...baseCard, id: 'first', media_url: '' };
  const second = { ...first, id: 'second', title: 'Keep reading' };
  const changed = { ...first, title: 'Fresh title' };
  let full = [first, second];
  let delta;
  let etag = '"one"';
  await page.route('**/api/events', (route) => {
    const headers = route.request().headers();
    const tag = headers['if-none-match'];
    snapshots.push([tag, headers['x-t3-delta']]);
    if (!etag) return route.fulfill({ status: 401 });
    if (tag === etag) return route.fulfill({ status: 304, headers: { etag } });
    return route.fulfill({ headers: { etag }, json: { events: tag ? delta : full } });
  });
  await refresh();
  assert.deepEqual(snapshots.at(-1), [undefined, undefined]);
  await at(0);
  await page.keyboard.press('ArrowDown');
  await at(1);
  // Neither a 304 nor a reorder by ID should rewrite an unchanged card.
  const titleNode = await byId('second').locator('.card-title').evaluateHandle((el) => el.firstChild);
  await refresh();
  assert.deepEqual(snapshots.at(-1), ['"one"', '1']);
  await at(1);
  assert.ok(await titleNode.evaluate((node) => node.isConnected));
  etag = '"two"';
  full = [second, changed];
  delta = ['second', changed];
  await refresh();
  assert.deepEqual(snapshots.at(-1), ['"one"', '1']);
  await at(0);
  assert.equal(await byId('second').getAttribute('aria-label'), 'Keep reading');
  assert.equal(await byId('first').getAttribute('aria-label'), 'Fresh title');
  assert.ok(await titleNode.evaluate((node) => node.isConnected));
  await titleNode.dispose();
  etag = '"only"';
  delta = ['second'];
  await refresh();
  const later = byId('second').locator('[data-control="later"]');
  assert.ok(await later.isDisabled());
  etag = '"both"';
  delta = ['second', changed];
  await refresh();
  assert.ok(await later.isEnabled());

  // A slow local action and its queued result both override a 304.
  const action = Promise.withResolvers();
  await page.route('**/api/actions', async (route) => {
    await action.promise;
    await route.fulfill({ status: 201, json: { delivery: 'queued' } });
  }, { times: 1 });
  const primary = byId('second').locator('[data-control="primary"]');
  await primary.click();
  await refresh();
  assert.equal(await primary.textContent(), 'Sending…');
  assert.ok(await later.isDisabled());
  action.resolve();
  await at(1);
  await refresh();
  assert.equal(await primary.textContent(), 'Queued');
  assert.ok(await later.isDisabled());

  etag = '"three"';
  full = [{ ...first, id: 'missing' }];
  delta = ['missing'];
  await refresh();
  assert.deepEqual(snapshots.slice(-2), [['"both"', '1'], [undefined, undefined]]);
  assert.equal(await page.locator('.event-card').count(), 1);
  assert.ok(await byId('missing').isVisible());

  // A changed session and a new login after expiration both start fresh.
  await page.evaluate(() => sessionStorage.removeItem('t3_swipe_token'));
  await refresh();
  assert.deepEqual(snapshots.at(-1), [undefined, undefined]);
  etag = null;
  await page.click('#refresh-button');
  await page.waitForSelector('#auth-screen');
  etag = '"login"';
  await page.fill('#passcode-input', passcode);
  await page.click('#auth-submit');
  await page.waitForSelector('#feed');
  assert.deepEqual(snapshots.at(-1), [undefined, undefined]);
  console.log('Conditional refresh, ordered deltas, full resync and auth reset OK');
} finally {
  await b.close();
}
