/* [INPUT]: Standalone Chat bundle, synthetic current Chat DOM and isolated Chromium.
 * [OUTPUT]: Chat reply-row placement, remount continuity, stable real-clock navigation and isolated lease regressions.
 * [POS]: Ordinary Chat behavior tests; no real conversations, model calls or composer writes.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { buildChatOutline } from '../scripts/build-panel.mjs';

let browser, script;
const reply = (key, prefix) => `<div data-content-search-turn-key="${key}">
<div class="group flex flex-col"><div class="shared-messages"><div class="user"><div class="block"><h4 class="sr-only" data-conversation-role="user">You said</h4><p>Question ${prefix}</p></div><div class="turn-action-controls"><button aria-label="Edit">Edit</button></div></div>
<div class="answer block"><div data-content-search-unit-key="unit-${key}"><h4 class="sr-only" data-conversation-role="assistant">ChatGPT said</h4><div class="markdownContent-fixture">${Array.from({ length: 24 }, (_, i) => `<h2>${prefix} section ${i + 1}</h2><p>${'Synthetic response paragraph. '.repeat(12)}</p>`).join('')}</div></div></div></div>
<div class="turn-action-controls"><div class="native-actions">${['Copy', 'Rate this response', 'Read aloud', 'More actions'].map((label) => `<button class="native-button" aria-label="${label}"><svg class="native-icon"></svg></button>`).join('')}</div></div></div></div>`;
const fixture = `<!doctype html><html lang="en"><head><style>
:root { --bg-primary:#fff;--text-primary:#222;--text-secondary:#777; }
body{margin:0;color:var(--text-primary);font:16px system-ui;background:var(--bg-primary)}
.thread-scroll-container{height:650px;overflow:auto;padding:30px 360px 30px 36px}
h2{margin:24px 0 8px}.sr-only{position:absolute;width:1px;height:1px;overflow:hidden}
.native-actions{display:flex;gap:2px;align-items:center}.native-button{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border:0;background:transparent;color:inherit;border-radius:6px;padding:5px}.native-button:hover{background:#8883}.native-icon{width:18px;height:18px}.ProseMirror{height:60px}
</style></head><body><main><div class="thread-scroll-container">${reply('z-old', 'Historical')}${reply('a-latest', 'Latest')}</div><form><div class="ProseMirror" contenteditable="true">Existing draft</div><button type="button" aria-label="Send">Send</button></form></main></body></html>`;
before(async () => {
  script = await buildChatOutline();
  browser = await chromium.launch({
    executablePath: process.env.PALBOO_CHROME_BIN || process.env.CHROME_PATH || undefined,
    headless: true,
  });
});
after(async () => browser?.close());
async function setup(t, language = 'en', { virtualClock = false } = {}) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body: fixture }));
  await page.goto('https://chatgpt.com/c/synthetic');
  await page.evaluate(() => {
    window.sends = 0;
    document.querySelector('[aria-label="Send"]').onclick = () => window.sends++;
    document.querySelector('.thread-scroll-container').scrollTop = 1e6;
  });
  if (virtualClock) await page.clock.install();
  await page.evaluate(script);
  await page.evaluate(
    (language) => window.__palbooChatOutline.update({ enabled: true, language }),
    language,
  );
  await page.locator('[data-palboo-outline-reply="a-latest"]').waitFor();
  t.after(async () => {
    if (!page.isClosed()) {
      try {
        assert.equal(await page.locator('.ProseMirror').textContent(), 'Existing draft');
        assert.equal(await page.evaluate(() => window.sends || 0), 0);
      } finally {
        await page.close();
      }
    }
  });
  return page;
}
const surface = '[data-palboo-chat-outline]';
const items = `${surface} [data-outline-id]`;
async function openLatest(page) {
  await page.locator('[data-palboo-outline-reply="a-latest"]').click();
  await page.waitForFunction(() => window.__palbooChatOutline.status().items === 24);
}

// Fixture: safe top 56 - margin 12 + heading offset 28; no scale or scroll-bound clamping.
const jumpTop = 72;
const jumpRecheckMs = 140;
const jumpStableMs = 2 * jumpRecheckMs;
const jumpTimeoutMs = 3000;

function advanceJumpStability(previous, sample, expectedScrollTop) {
  const matches =
    sample.identityMatches &&
    sample.visible &&
    Math.abs(sample.top - jumpTop) <= 1 &&
    Math.abs(sample.scrollTop - expectedScrollTop) <= 1;
  // A stalled sampler must not count its unobserved gap as stable geometry.
  const continuous = previous?.since != null && sample.elapsed - previous.lastAt <= jumpRecheckMs;
  const since = matches ? (continuous ? previous.since : sample.elapsed) : null;
  const flashSeen = Boolean(previous?.flashSeen || sample.flashMatches);
  return {
    since,
    lastAt: sample.elapsed,
    flashSeen,
    done: flashSeen && since !== null && sample.elapsed - since >= jumpStableMs,
  };
}

async function jumpToFourthSection(page, key) {
  const expected = await page.evaluate(
    ({ key, jumpTop }) => {
      const scroller = document.querySelector('.thread-scroll-container');
      const root = document.querySelector('[data-palboo-chat-outline]').shadowRoot;
      const row = root.querySelectorAll('[data-outline-id]')[3];
      const target = document
        .querySelector(`[data-content-search-turn-key="${key}"]`)
        .querySelectorAll('h2')[3];
      const started = performance.now();
      const wallStarted = Date.now();
      const expected = {
        key,
        title: `${key === 'z-old' ? 'Historical' : 'Latest'} section 4`,
        id: row.dataset.outlineId,
        startScrollTop: scroller.scrollTop,
        scrollTop: scroller.scrollTop + target.getBoundingClientRect().top - jumpTop,
        maxScrollTop: scroller.scrollHeight - scroller.clientHeight,
      };
      const sample = () => {
        const marked = scroller.querySelectorAll(
          `[data-companion-stepwise-outline-id="${expected.id}"]`,
        );
        const actual = marked[0];
        const actualKey = actual
          ?.closest('[data-content-search-turn-key]')
          ?.getAttribute('data-content-search-turn-key');
        const rect = target.getBoundingClientRect();
        const viewport = scroller.getBoundingClientRect();
        const status = window.__palbooChatOutline?.status();
        return {
          elapsed: performance.now() - started,
          wallElapsed: Date.now() - wallStarted,
          top: rect.top,
          scrollTop: scroller.scrollTop,
          key: actualKey,
          title: actual?.textContent,
          identityMatches:
            marked.length === 1 &&
            actual === target &&
            actualKey === key &&
            target.isConnected &&
            target.textContent === expected.title &&
            row.isConnected &&
            row.getAttribute('aria-current') === 'location' &&
            status?.status === 'ready' &&
            status.historical === (key === 'z-old'),
          visible:
            rect.height > 0 &&
            rect.top >= Math.max(0, viewport.top) &&
            rect.bottom <= Math.min(innerHeight, viewport.bottom),
          flashMatches:
            actual === target &&
            target.classList.contains('companion-stepwise-outline-target-flash'),
          status,
        };
      };
      const scrollends = [];
      const onScrollEnd = () => scrollends.push(sample());
      scroller.addEventListener('scrollend', onScrollEnd);
      window.outlineJumpProbe = {
        sample,
        scrollends,
        cleanup: () => scroller.removeEventListener('scrollend', onScrollEnd),
      };
      return expected;
    },
    { key, jumpTop },
  );
  const samples = [];
  let progress;
  const started = performance.now();
  try {
    assert.ok(expected.scrollTop > 0 && expected.scrollTop < expected.maxScrollTop);
    assert.ok(
      Math.abs(expected.startScrollTop - expected.scrollTop) > 1,
      'navigation must move the real conversation scroller',
    );
    await page.locator(items).nth(3).click({ timeout: jumpTimeoutMs });
    while (performance.now() - started < jumpTimeoutMs) {
      const sample = await page.evaluate(() => window.outlineJumpProbe.sample());
      samples.push(sample);
      progress = advanceJumpStability(progress, sample, expected.scrollTop);
      if (progress.done && performance.now() - started < jumpTimeoutMs) return;
      await delay(25);
    }
    const scrollends = await page.evaluate(() => window.outlineJumpProbe.scrollends);
    assert.fail(
      `Outline navigation did not stabilize: ${JSON.stringify({
        expected: { ...expected, top: jumpTop, stableMs: jumpStableMs },
        elapsed: performance.now() - started,
        progress,
        samples,
        scrollends,
      })}`,
    );
  } finally {
    await page.evaluate(() => {
      window.outlineJumpProbe.cleanup();
      delete window.outlineJumpProbe;
    });
  }
}

test('Chat navigation wait rejects transient alignment, wrong targets and incomplete observations', () => {
  const sample = (elapsed, top = 72, overrides = {}) => ({
    elapsed,
    top,
    scrollTop: 473 + 72 - top,
    identityMatches: true,
    visible: true,
    flashMatches: true,
    ...overrides,
  });
  let progress;
  // Recorded shape: first correction reaches 72, first scrollend drifts to 117,
  // then the 140ms recheck restores 72. Neither early alignment is completion.
  for (const [elapsed, top] of [
    [726, 72],
    [731, 117],
    [855, 117],
    [868, 72],
    [881, 72],
    [1000, 72],
    [1100, 72],
  ]) {
    progress = advanceJumpStability(progress, sample(elapsed, top), 473);
    assert.equal(progress.done, false, `premature completion at ${elapsed}ms`);
  }
  progress = advanceJumpStability(progress, sample(1150), 473);
  assert.equal(progress.done, true);
  for (const invalid of [
    { top: -10 },
    { top: 117 },
    { scrollTop: 480 },
    { identityMatches: false },
    { visible: false },
    { flashMatches: false },
  ]) {
    let rejected;
    for (const elapsed of [0, 100, 200, 300, jumpTimeoutMs]) {
      rejected = advanceJumpStability(rejected, sample(elapsed, 72, invalid), 473);
      assert.equal(rejected.done, false, JSON.stringify(invalid));
    }
  }
  const first = advanceJumpStability(undefined, sample(0), 473);
  assert.equal(advanceJumpStability(first, sample(300), 473).done, false);
});

test('Chat uses the native copy/read row, bilingual labels, theme, keyboard, and no composer actions', async (t) => {
  const page = await setup(t);
  const button = page.locator('[data-palboo-outline-reply="a-latest"]');
  assert.equal(await button.getAttribute('aria-label'), 'View outline for this reply');
  const geometry = await button.evaluate((button) => {
    const native = button.parentElement.querySelector('[aria-label="Copy"]');
    const a = button.getBoundingClientRect(),
      b = native.getBoundingClientRect(),
      icon = button.querySelector('svg').getBoundingClientRect();
    return {
      same: native.parentElement === button.parentElement,
      dy: a.y - b.y,
      width: a.width,
      height: a.height,
      icon: icon.width,
      classMatch: button.className === native.className,
    };
  });
  assert.deepEqual(geometry, {
    same: true,
    dy: 0,
    width: 28,
    height: 28,
    icon: 18,
    classMatch: true,
  });
  assert.equal(await page.locator('form [data-palboo-outline-reply]').count(), 0);
  await button.focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.__palbooChatOutline.status().items === 24);
  assert.equal(await page.locator(`${surface} [data-outline-latest]`).count(), 0);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator(surface).isVisible(), false);
  await page.evaluate(() => {
    document.documentElement.style.setProperty('--bg-primary', '#222');
    document.documentElement.style.setProperty('--text-primary', '#eee');
    window.__palbooChatOutline.update({ enabled: true, language: 'zh-CN' });
  });
  await page.waitForFunction(
    () => document.querySelector('[data-palboo-outline-reply]')?.title === '查看此回复的大纲',
  );
  await openLatest(page);
  assert.equal(
    await page
      .locator(`${surface} .feature-view`)
      .evaluate((n) => getComputedStyle(n).backgroundColor),
    'rgb(34, 34, 34)',
  );
  await page.setViewportSize({ width: 400, height: 300 });
  const box = await page.locator(surface).boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 400 && box.y + box.height <= 300);
});

for (const historical of [false, true])
  test(`Chat ${historical ? 'historical' : 'latest'} outline survives unmount/remount without replacing rows or reading position`, async (t) => {
    const page = await setup(t);
    await openLatest(page);
    if (historical) {
      await page.evaluate(() => {
        const turn = document.querySelector('[data-content-search-turn-key="z-old"]');
        turn.scrollIntoView({ block: 'end' });
      });
      await page.locator('[data-palboo-outline-reply="z-old"]').click();
      await page.waitForFunction(() => window.__palbooChatOutline.status().historical);
    }
    await page.waitForFunction(() => window.__palbooChatOutline.status().items === 24);
    await page.evaluate(
      (key) => {
        const root = document.querySelector('[data-palboo-chat-outline]').shadowRoot;
        window.savedRow = root.querySelector('[data-outline-id]');
        const body = root.querySelector('.feature-body');
        body.scrollTop = 120;
        window.savedScroll = body.scrollTop;
        window.savedTurn = document.querySelector(`[data-content-search-turn-key="${key}"]`);
        window.savedNext = window.savedTurn.nextSibling;
        window.savedTurn.remove();
      },
      historical ? 'z-old' : 'a-latest',
    );
    await page.waitForFunction(() => window.__palbooChatOutline.status().status === 'unavailable');
    assert.equal(await page.locator(items).count(), 24);
    assert.equal(
      await page.evaluate(() => {
        const root = document.querySelector('[data-palboo-chat-outline]').shadowRoot;
        return (
          root.querySelector('[data-outline-id]') === window.savedRow &&
          root.querySelector('.feature-body').scrollTop === window.savedScroll
        );
      }),
      true,
    );
    assert.equal(await page.locator(items).first().isDisabled(), true);
    await page.evaluate(() =>
      document
        .querySelector('.thread-scroll-container')
        .insertBefore(window.savedTurn, window.savedNext),
    );
    await page.waitForFunction(() => window.__palbooChatOutline.status().status === 'ready');
    assert.equal(
      await page.evaluate(() => {
        const root = document.querySelector('[data-palboo-chat-outline]').shadowRoot;
        return (
          root.querySelector('[data-outline-id]') === window.savedRow &&
          root.querySelector('.feature-body').scrollTop === window.savedScroll
        );
      }),
      true,
    );
    await jumpToFourthSection(page, historical ? 'z-old' : 'a-latest');
    if (historical) {
      await page.locator(`${surface} [data-outline-latest]`).click();
      await page.waitForFunction(() => !window.__palbooChatOutline.status().historical);
    }
  });

test('Chat rejects stale navigation after answer edits or route changes; duplicates never get controls', async (t) => {
  const page = await setup(t);
  await openLatest(page);
  const unchanged = await page.evaluate(() => {
    const row = document
      .querySelector('[data-palboo-chat-outline]')
      .shadowRoot.querySelector('[data-outline-id]');
    const root = document.querySelector('.thread-scroll-container');
    const before = root.scrollTop;
    document.querySelector('[data-content-search-turn-key="a-latest"] h2').textContent =
      'Changed heading';
    row.click();
    return root.scrollTop === before;
  });
  assert.equal(unchanged, true);
  await page.waitForFunction(() =>
    document
      .querySelector('[data-palboo-chat-outline]')
      .shadowRoot.querySelector('[data-outline-id]')
      ?.textContent.includes('Changed heading'),
  );
  await page.evaluate(() => {
    history.pushState({}, '', '/c/different');
    document.querySelector('.thread-scroll-container').replaceChildren();
  });
  await page.waitForFunction(() => window.__palbooChatOutline.status().items === 0);
  await page.evaluate(
    (html) => {
      document.querySelector('.thread-scroll-container').innerHTML = html + html;
    },
    reply('duplicate', 'Ambiguous'),
  );
  await page.waitForTimeout(200);
  assert.equal(await page.locator('[data-palboo-outline-reply]').count(), 0);
});

test('Chat restores a working answer button after the host clones a turn and only reads the selected text', async (t) => {
  const page = await setup(t);
  await page.evaluate(() => {
    const original = document.querySelector('[data-content-search-turn-key="z-old"]');
    const clone = original.cloneNode(true);
    window.copiedButton = clone.querySelector('[data-palboo-outline-reply]');
    original.replaceWith(clone);
    window.historyReads = 0;
    const cloneNode = Node.prototype.cloneNode;
    Node.prototype.cloneNode = function (deep) {
      if (deep && this.closest?.('[data-content-search-turn-key="z-old"]')) window.historyReads++;
      return cloneNode.call(this, deep);
    };
  });
  await page.waitForFunction(() => !window.copiedButton.isConnected);
  await openLatest(page);
  assert.equal(await page.evaluate(() => window.historyReads), 0);
  await page.locator('[data-palboo-outline-reply="z-old"]').click();
  await page.waitForFunction(
    () =>
      window.__palbooChatOutline.status().historical &&
      document
        .querySelector('[data-palboo-chat-outline]')
        .shadowRoot.querySelector('.feature-body')
        .textContent.includes('Historical section 1'),
  );
});

test('Chat retains completed reply buttons during streaming and waits for the newest reply', async (t) => {
  const page = await setup(t);
  await page.evaluate(() => {
    const stop = document.createElement('button');
    stop.setAttribute('aria-label', 'Stop streaming');
    document.querySelector('form').append(stop);
  });
  await page.waitForFunction(
    () => !document.querySelector('[data-palboo-outline-reply="a-latest"]'),
  );
  // While this answer is incomplete, neither a draft paragraph nor its text tokens
  // change the eligibility or style of the historical reply row.
  await page.evaluate(() => {
    const old = document.querySelector('[data-content-search-turn-key="z-old"]');
    window.historyReads = 0;
    const query = old.querySelectorAll.bind(old);
    old.querySelectorAll = (...args) => {
      window.historyReads++;
      return query(...args);
    };
    const editor = document.querySelector('.ProseMirror');
    const p = document.createElement('p');
    p.textContent = 'new draft line';
    editor.append(p);
    document
      .querySelector('[data-content-search-turn-key="a-latest"] .markdownContent-fixture p')
      .firstChild.appendData(' token');
  });
  await delay(180);
  assert.equal(await page.evaluate(() => window.historyReads), 0);
  const typedLine = page.locator('.ProseMirror p');
  assert.equal(await typedLine.textContent(), 'new draft line');
  await typedLine.evaluate((node) => node.remove());
  await page.evaluate(() =>
    document
      .querySelector('[data-content-search-turn-key="z-old"]')
      .scrollIntoView({ block: 'end' }),
  );
  await page.locator('[data-palboo-outline-reply="z-old"]').click();
  await page.waitForFunction(
    () =>
      window.__palbooChatOutline.status().historical &&
      window.__palbooChatOutline.status().items === 24,
  );
  await page.evaluate(() => {
    document.querySelector('[aria-label="Stop streaming"]').remove();
    document.querySelector('.thread-scroll-container').scrollTop = 1e6;
  });
  await page.locator('[data-palboo-outline-reply="a-latest"]').waitFor();
});

test('Chat streams without searching the document for Stop on each token and recovers a CSS-hidden stop', async (t) => {
  const page = await setup(t);
  await page.evaluate(() => {
    const stop = document.createElement('button');
    stop.id = 'stop-stream';
    stop.setAttribute('aria-label', 'Stop generating');
    document.querySelector('form').append(stop);
  });
  await page.waitForFunction(
    () => !document.querySelector('[data-palboo-outline-reply="a-latest"]'),
  );
  const reads = await page.evaluate(async () => {
    const query = Document.prototype.querySelectorAll;
    let searches = 0;
    document.querySelectorAll = function (selector) {
      if (selector.includes('aria-label^="stop"')) searches++;
      return query.call(this, selector);
    };
    try {
      const text = document.querySelector(
        '[data-content-search-turn-key="a-latest"] .markdownContent-fixture p',
      ).firstChild;
      for (let i = 0; i < 12; i++) {
        text.appendData(' token');
        await new Promise(requestAnimationFrame);
      }
      return searches;
    } finally {
      delete document.querySelectorAll;
    }
  });
  assert.equal(reads, 0);
  assert.equal(await page.locator('[data-palboo-outline-reply="z-old"]').count(), 1);
  await page.evaluate(() => {
    document.querySelector('#stop-stream').style.display = 'none';
  });
  await page.locator('[data-palboo-outline-reply="a-latest"]').waitFor();
});

test('a route-confirmed transcript preempts a queued scroll scan, while address-only navigation waits for its owner', async (t) => {
  const page = await setup(t);
  await openLatest(page);
  const result = await page.evaluate(async () => {
    const root = document.querySelector('.thread-scroll-container');
    const turn = root.lastElementChild;
    const heading = () =>
      document
        .querySelector('[data-palboo-chat-outline]')
        .shadowRoot.querySelector('[data-outline-id]')?.textContent;
    const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));
    root.dataset.threadId = 'synthetic';
    turn.dataset.responseAnnotationConversation = 'synthetic';
    root.dispatchEvent(new Event('scroll'));
    history.pushState(null, '', '/c/new-owner');
    window.dispatchEvent(new PopStateEvent('popstate'));
    await nextTask();
    const original = heading();
    const updated = turn.cloneNode(true);
    updated.dataset.contentSearchTurnKey = 'other-turn';
    updated.dataset.responseAnnotationConversation = 'new-owner';
    updated.querySelector('h2').textContent = 'New conversation heading';
    root.dataset.threadId = 'new-owner';
    root.replaceChildren(updated);
    // Flush the mutation callback, then run its immediate scan before the old scroll timer.
    await Promise.resolve();
    await nextTask();
    const second = heading();
    // The router can publish its new address after the transcript has already mounted.
    updated.dataset.responseAnnotationConversation = root.dataset.threadId = 'third-owner';
    updated.querySelector('h2').textContent = 'Back/forward heading';
    await Promise.resolve();
    history.replaceState(null, '', '/c/third-owner');
    window.dispatchEvent(new PopStateEvent('popstate'));
    await nextTask();
    return {
      original,
      updated: second,
      popstate: heading(),
      controls: [...root.querySelectorAll('[data-palboo-outline-reply]')].map(
        (b) => b.dataset.palbooOutlineReply,
      ),
    };
  });
  assert.match(result.original, /Latest section 1/);
  assert.match(result.updated, /New conversation heading/);
  assert.match(result.popstate, /Back\/forward heading/);
  assert.deepEqual(result.controls, ['other-turn']);
});

test('Chat hot reload, disable and foreign origins clean up without a Work runtime', async (t) => {
  const page = await setup(t);
  await openLatest(page);
  await page.evaluate(script);
  await page.evaluate(() => window.__palbooChatOutline.update({ enabled: true, language: 'en' }));
  await page.waitForFunction(() => window.__palbooChatOutline.status().items === 24);
  assert.equal(await page.locator(surface).count(), 1);
  assert.equal(
    await page.evaluate(() =>
      Boolean(window.__companionFloatingPanel || window.__companionHostRequest),
    ),
    false,
  );
  await page.evaluate(() => window.__palbooChatOutline.update({ enabled: false, language: 'en' }));
  assert.equal(await page.locator('[data-palboo-outline-reply]').count(), 0);
  assert.equal(await page.locator(surface).count(), 0);
  await page.evaluate(() => window.__palbooChatOutline.update({ enabled: true, language: 'en' }));
  await page.locator('[data-palboo-outline-reply="a-latest"]').waitFor();
  for (const url of ['https://example.test/c/synthetic', 'https://chatgpt.com/api/auth/session']) {
    await page.goto(url);
    await page.evaluate(script);
    assert.equal(await page.evaluate(() => Boolean(window.__palbooChatOutline)), false);
  }
});

test('Chat lease expiry removes the runtime and controls with an isolated virtual clock', async (t) => {
  const page = await setup(t, 'en', { virtualClock: true });
  await page.clock.fastForward(10001);
  assert.equal(await page.evaluate(() => Boolean(window.__palbooChatOutline)), false);
  assert.equal(await page.locator('[data-palboo-outline-reply]').count(), 0);
  assert.equal(await page.locator(surface).count(), 0);
});

test('Chat rejects old row identities for an identical new answer and respects reduced motion', async (t) => {
  const page = await setup(t);
  await openLatest(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(() => {
    const root = document.querySelector('[data-palboo-chat-outline]').shadowRoot;
    window.oldItem = root.querySelector('[data-outline-id]');
    const turn = document.querySelector('[data-content-search-turn-key="a-latest"]');
    turn.setAttribute('data-content-search-turn-key', 'new-answer-same-text');
    window.oldItem.click();
    window.scrollOptions = [];
    const scroller = document.querySelector('.thread-scroll-container');
    const original = scroller.scrollTo.bind(scroller);
    scroller.scrollTo = (options) => {
      window.scrollOptions.push(options.behavior);
      original(options);
    };
  });
  await page.waitForFunction(
    () =>
      document
        .querySelector('[data-palboo-chat-outline]')
        .shadowRoot.querySelector('[data-outline-id]') !== window.oldItem,
  );
  await page.locator(items).first().click();
  assert.deepEqual(await page.evaluate(() => window.scrollOptions), ['auto']);
  assert.equal(
    await page.evaluate(
      () =>
        getComputedStyle(document.querySelector('.companion-stepwise-outline-target-flash'))
          .outlineWidth,
    ),
    '2px',
  );
});

test('Chat queued document installs are replaced and cancellation prevents late controls', async (t) => {
  const page = await setup(t);
  await page.evaluate(() => {
    window.__palbooChatOutline.destroy();
    Object.defineProperty(document, 'readyState', { get: () => 'loading', configurable: true });
  });
  await page.evaluate(script);
  await page.evaluate(script);
  await page.evaluate(() => {
    window.__palbooChatOutlinePending();
    document.dispatchEvent(new Event('DOMContentLoaded'));
  });
  assert.equal(await page.evaluate(() => Boolean(window.__palbooChatOutline)), false);
  await page.evaluate(script);
  await page.evaluate(script);
  await page.evaluate(() => {
    document.dispatchEvent(new Event('DOMContentLoaded'));
    window.__palbooChatOutline.update({ enabled: true, language: 'en' });
  });
  await page.locator('[data-palboo-outline-reply="a-latest"]').waitFor();
  assert.equal(await page.locator('[data-palboo-outline-reply="a-latest"]').count(), 1);
  assert.equal(await page.evaluate(() => Boolean(window.__palbooChatOutlinePending)), false);
});

async function setupChatModels(t, options) {
  const page = await setup(t);
  await page.evaluate((options) => {
    const nav = document.createElement('nav');
    nav.setAttribute('aria-label', 'Sidebar');
    nav.style.width = '200px';
    document.body.prepend(nav);
    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.dataset.testid = 'model-switcher-dropdown-button';
    trigger.setAttribute('aria-controls', 'official-choices');
    trigger.setAttribute('aria-expanded', 'false');
    document.querySelector('main').prepend(trigger);
    window.modelOptions = options;
    window.modelWrites = [];
    window.nativeMenuOpens = 0;
    let selected = options[0].key || options[0].label;
    const close = () => {
      document.querySelector('#official-choices')?.remove();
      trigger.setAttribute('aria-expanded', 'false');
      if (window.officialFocus) trigger.focus();
    };
    function menuFor(options, id) {
      const menu = document.createElement('div');
      menu.id = id;
      menu.setAttribute('role', 'menu');
      for (const { key, label, children } of options) {
        const row = document.createElement('div');
        if (key) row.dataset.testid = key;
        row.setAttribute('role', children ? 'menuitem' : 'menuitemradio');
        row.textContent = label;
        if (children) {
          row.setAttribute('aria-haspopup', 'menu');
          row.setAttribute('aria-controls', 'nested-choices');
          row.onkeydown = (event) => {
            if (event.key === 'ArrowRight') menu.append(menuFor(children, 'nested-choices'));
          };
        } else {
          row.setAttribute('aria-checked', String(selected === (key || label)));
          row.onclick = () => {
            selected = key || label;
            trigger.textContent = label;
            window.modelWrites.push(selected);
            close();
          };
        }
        menu.append(row);
      }
      menu.onkeydown = (event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          if (id === 'official-choices') close();
          else menu.remove();
        }
      };
      return menu;
    }
    trigger.textContent = options[0].label;
    trigger.onclick = () => {
      if (document.querySelector('#official-choices')) return close();
      window.nativeMenuOpens++;
      if (window.officialFocus) trigger.focus();
      trigger.setAttribute('aria-expanded', 'true');
      const open = () => {
        const menu = menuFor(window.modelOptions, 'official-choices');
        const settings = document.createElement('button');
        settings.textContent = 'Settings';
        settings.setAttribute('role', 'menuitem');
        menu.append(settings);
        document.body.append(menu);
      };
      if (window.holdMenu) {
        window.holdMenu = false;
        window.releaseMenu = open;
      } else open();
    };
    window.updateModel = (enabled = true, newChat = true) =>
      window.__palbooChatOutline.update({
        enabled: false,
        modelSwitching: enabled,
        newChat,
        language: 'en',
      });
    window.updateModel();
  }, options);
  return page;
}

test('ordinary Chat panel keeps keyboard focus on the same model key and group', async (t) => {
  const page = await setupChatModels(t, [
    { key: 'instant', label: 'Instant' },
    { key: 'a', label: 'Thinking' },
    { key: 'b', label: 'Thinking' },
    {
      key: 'model-group',
      label: 'More models',
      children: [{ key: 'model-group', label: 'More models' }],
    },
  ]);
  await page.locator('[data-palboo-chat-models]').click();
  const panel = page.locator('.chat-model-view');
  const ready = () =>
    panel.locator('.feature-body:not([aria-busy]) .chat-model-option').first().waitFor();
  const thinking = panel.getByRole('button', { name: 'Thinking', exact: true });
  const writes = () => page.evaluate(() => window.modelWrites);
  async function repeatSpace(expectedIndex, expectedWrites) {
    await ready();
    const focus = await thinking.evaluateAll((rows) => {
      const active = rows[0].getRootNode().activeElement;
      return { index: rows.indexOf(active), pressed: active?.getAttribute('aria-pressed') };
    });
    await page.keyboard.press('Space');
    await ready();
    assert.deepEqual(
      { focus, writes: await writes() },
      {
        focus: { index: expectedIndex, pressed: 'true' },
        writes: expectedWrites,
      },
    );
  }
  await thinking.nth(1).click();
  await repeatSpace(1, ['b']);
  // The panel still shows A,B; the official readback now returns B,A.
  await page.evaluate(() => {
    window.modelOptions.reverse();
    window.officialFocus = true;
  });
  await thinking.nth(0).focus();
  await page.keyboard.press('Space');
  await repeatSpace(1, ['b', 'a']);

  const group = panel.getByRole('button', { name: 'More models', exact: true });
  await group.click();
  await ready();
  const back = panel.locator('[data-back]');
  const focused = (control) =>
    control.evaluate((node) => node.getRootNode().activeElement === node);
  assert.equal(await focused(back), true, 'entering a group must not focus a same-key child');
  await page.keyboard.press('Space');
  await ready();
  assert.equal(await focused(group), true, 'Back restores the parent group');
  assert.deepEqual(await writes(), ['b', 'a']);

  async function moveDuringRead(destination, removeFocusedKey = false) {
    await page.evaluate(() => {
      window.holdMenu = true;
    });
    await thinking.nth(1).click();
    await page.waitForFunction(() => typeof window.releaseMenu === 'function');
    await destination.focus();
    await page.evaluate((removeFocusedKey) => {
      if (removeFocusedKey)
        window.modelOptions = window.modelOptions.filter(({ key }) => key !== 'b');
      window.releaseMenu();
      delete window.releaseMenu;
    }, removeFocusedKey);
    await ready();
  }
  for (const destination of [
    page.locator('.ProseMirror'),
    panel.locator('[data-close]'),
    thinking.nth(0),
  ]) {
    await moveDuringRead(destination);
    assert.equal(await focused(destination), true, 'respect focus moved during the read');
  }
  await moveDuringRead(thinking.nth(0), true);
  assert.equal(
    await focused(panel.locator('[data-refresh]')),
    true,
    'a vanished key leaves focus on Refresh',
  );
  await page.keyboard.press('Space');
  await ready();
  assert.deepEqual(await writes(), ['b', 'a']);
});

test('ordinary Chat selects a ChatGPT model inside Palboo and verifies it without touching the draft', async (t) => {
  const page = await setupChatModels(t, [{ label: 'Instant' }, { label: 'Thinking' }]);
  const entry = page.locator('[data-palboo-chat-models]');
  assert.equal(await page.evaluate(() => window.nativeMenuOpens), 0);
  await entry.click();
  const picker = page.locator('.chat-model-view');
  assert.equal(
    await picker.getByRole('button', { name: 'Instant' }).getAttribute('aria-pressed'),
    'true',
  );
  assert.equal(await picker.getByRole('button', { name: 'Settings' }).count(), 0);
  await picker.getByRole('button', { name: 'Thinking' }).click();
  await page.waitForFunction(
    () =>
      document.querySelector('[data-testid="model-switcher-dropdown-button"]').textContent ===
      'Thinking',
  );
  await page.waitForFunction(
    () =>
      document
        .querySelector('[data-palboo-chat-outline]')
        .shadowRoot.querySelector('.chat-model-option[aria-pressed="true"]')
        ?.textContent.trim() === 'Thinking',
  );
  assert.equal(await page.locator('#official-choices').count(), 0);
  assert.equal(await page.evaluate(() => window.modelWrites.length), 1);
  // The old options must never apply to the next conversation.
  await page.evaluate(() => history.pushState(null, '', '/'));
  await picker.getByRole('button', { name: 'Instant' }).click();
  assert.equal(await page.evaluate(() => window.modelWrites.length), 1);
  await page.evaluate(() => window.updateModel(true, false));
  assert.equal(await entry.count(), 0);
  await page.evaluate(() => window.updateModel());
  await entry.click();
  await picker.getByRole('button', { name: 'Instant' }).waitFor();
  await page.evaluate(() => window.updateModel(false));
  assert.equal(await entry.count(), 0);
  assert.equal(await picker.isVisible(), false);
  assert.equal(
    await page.evaluate(() =>
      Boolean(window.__companionHostRequest || window.__companionFloatingPanel),
    ),
    false,
  );
});
