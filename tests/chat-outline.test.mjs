/* [INPUT]: Standalone Chat bundle, synthetic current Chat DOM and isolated Chromium.
 * [OUTPUT]: Single-speaker reply ownership and placement, remount continuity, streamed inline edits and structural rescans, stable browser-frame navigation, isolated leases and owned model-menu cleanup.
 * [POS]: Ordinary Chat behavior tests; no real conversations, model calls or composer writes.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import assert from 'node:assert/strict';
import { pausePageClock } from './browser-motion.mjs';
import { after, before, describe, it } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import {
  checkNestedSpeakers,
  nestedSpeakerCase,
  checkWrappedSpeakers,
  wrappedSpeakerCase,
} from './outline-speaker-fixture.mjs';
import { buildChatOutline } from '../scripts/build-panel.mjs';

const cases = [];
const test = (name, run) => cases.push([name, run]);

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
  script = await buildChatOutline(process.env.PALBOO_CHAT_TEST_ROOT);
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
      // Observe the rendered scroll on the browser clock. Driver scheduling can
      // delay collecting frames, but gaps between actual frames still break stability.
      const frames = [];
      let frame = 0;
      const observe = () => {
        frames.push(sample());
        frame = requestAnimationFrame(observe);
      };
      const start = () => {
        frame = requestAnimationFrame(observe);
      };
      row.addEventListener('click', start, { once: true, capture: true });
      const scrollends = [];
      const onScrollEnd = () => scrollends.push(sample());
      scroller.addEventListener('scrollend', onScrollEnd);
      window.outlineJumpProbe = {
        frames,
        scrollends,
        cleanup() {
          row.removeEventListener('click', start, true);
          cancelAnimationFrame(frame);
          scroller.removeEventListener('scrollend', onScrollEnd);
        },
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
      const frames = await page.evaluate(() => window.outlineJumpProbe.frames.splice(0));
      for (const sample of frames) {
        samples.push(sample);
        progress = advanceJumpStability(progress, sample, expected.scrollTop);
      }
      if (progress?.done && performance.now() - started < jumpTimeoutMs) return;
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

test(nestedSpeakerCase, async (t) => {
  const page = await setup(t, 'en', { virtualClock: true });
  await checkNestedSpeakers(page, page.locator(items));
});

test(wrappedSpeakerCase, async (t) => {
  const page = await setup(t, 'en', { virtualClock: true });
  await checkWrappedSpeakers(page, page.locator(items));
});

test('a direct speaker label stays inside its turn and hides controls for inseparable speakers', async (t) => {
  const page = await setup(t, 'en', { virtualClock: true });
  await page.evaluate(() => {
    const root = document.querySelector('.thread-scroll-container');
    const actions = root.querySelector('.native-actions').cloneNode(true);
    actions.querySelectorAll('[data-palboo-outline-reply]').forEach((node) => node.remove());
    root.innerHTML =
      '<section data-content-search-turn-key="direct"><h4 data-conversation-role="assistant">Assistant</h4><div class="markdown"><h2>Only this answer</h2><p>Synthetic response.</p></div></section>';
    actions.id = 'direct-controls';
    root.after(actions);
  });
  const controls = page.locator('[data-palboo-outline-reply="direct"]');
  await page.clock.runFor(500);
  assert.equal(await controls.count(), 0);
  await page.evaluate(() =>
    document
      .querySelector('[data-content-search-turn-key="direct"]')
      .append(document.querySelector('#direct-controls')),
  );
  await page.clock.runFor(500);
  assert.equal(await controls.count(), 1);
  await page.evaluate(() => {
    const user = document.createElement('h4');
    user.setAttribute('data-conversation-role', 'user');
    document.querySelector('[data-content-search-turn-key="direct"]').prepend(user);
  });
  await page.clock.runFor(500);
  assert.equal(await controls.count(), 0);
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
  await page.locator(surface).getByRole('button', { name: 'Resume auto-follow' }).waitFor();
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
    const blockingNotice = page.locator(
      `${surface} .feature-view > .palboo-feedback-center .palboo-feedback`,
    );
    await blockingNotice.getByRole('status').waitFor();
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
    await blockingNotice.waitFor({ state: 'detached' });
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
      await page.locator('.thread-scroll-container').evaluate((root) => {
        root.scrollTop = root.scrollHeight;
      });
      await page.locator(`${surface} [data-outline-latest]`).click();
      await page.waitForFunction(() => !window.__palbooChatOutline.status().historical);
    }
  });

test('Chat follows a settled reply, gives manual selection priority and resets on navigation', async (t) => {
  const page = await setup(t);
  await openLatest(page);
  const resume = page.locator(surface).getByRole('button', { name: 'Resume auto-follow' });
  const scroll = (end) =>
    page.locator('.thread-scroll-container').evaluate((root, end) => {
      root.scrollTop = end ? root.scrollHeight : 0;
    }, end);
  const first = page.locator(items).first();
  const expectTitle = (prefix) =>
    page
      .locator(surface)
      .getByRole('button', { name: prefix + ' section 1', exact: true })
      .waitFor();
  await scroll(false);
  await page.waitForTimeout(300);
  assert.equal(await first.getAttribute('aria-label'), 'Latest section 1');
  await resume.click();
  await expectTitle('Historical');
  assert.equal(await resume.count(), 0);
  await scroll(true);
  await expectTitle('Latest');
  await scroll(false);
  await expectTitle('Historical');
  await page.locator('[data-palboo-outline-reply="z-old"]').evaluate((button) => button.click());
  await resume.waitFor();
  await scroll(true);
  await page.waitForTimeout(300);
  assert.equal(await first.getAttribute('aria-label'), 'Historical section 1');
  await page.evaluate(
    (turn) => {
      history.pushState({}, '', '/c/other');
      document.querySelector('.thread-scroll-container').innerHTML = turn;
    },
    reply('b-latest', 'Other'),
  );
  await expectTitle('Other');
  assert.equal(await resume.count(), 0);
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

test('Chat rebinds cloned answer controls and reads only the selected reply', async (t) => {
  const page = await setup(t);
  for (const subtree of ['turn', 'row']) {
    for (const [key, title] of [
      ['z-old', 'Historical'],
      ['a-latest', 'Latest'],
    ]) {
      if (await page.evaluate(() => window.__palbooChatOutline.status().historical))
        await openLatest(page);
      const button = page.locator(`[data-palboo-outline-reply="${key}"]`);
      await button.evaluate((node, subtree) => {
        const original =
          subtree === 'turn' ? node.closest('[data-content-search-turn-key]') : node.parentElement;
        const clone = original.cloneNode(true);
        window.copiedButton = clone.querySelector('[data-palboo-outline-reply]');
        original.replaceWith(clone);
        window.historyReads = 0;
        const cloneNode = Node.prototype.cloneNode;
        Node.prototype.cloneNode = function (deep) {
          if (deep && this.closest?.('[data-content-search-turn-key="z-old"]'))
            window.historyReads++;
          return cloneNode.call(this, deep);
        };
        window.stopCountingClones = () => {
          Node.prototype.cloneNode = cloneNode;
        };
      }, subtree);
      await page.waitForFunction(() => !window.copiedButton.isConnected);
      await openLatest(page);
      assert.equal(await page.evaluate(() => window.historyReads), 0, subtree + '/' + key);
      await page.evaluate(() => window.stopCountingClones());
      assert.equal(await button.count(), 1);
      await button.click();
      await page.waitForFunction(
        ({ key, title }) =>
          window.__palbooChatOutline.status().historical === (key === 'z-old') &&
          document
            .querySelector('[data-palboo-chat-outline]')
            .shadowRoot.querySelector('.feature-body')
            .textContent.includes(title + ' section 1'),
        { key, title },
      );
    }
  }
});

// Both ways a native Stop ends use the same eligibility and no-rescan contract.
for (const finish of ['remove', 'hide'])
  test(`Chat streaming preserves drafts and history until Stop ends by ${finish}`, async (t) => {
    const page = await setup(t);
    await page.evaluate((finish) => {
      const stop = document.createElement('button');
      stop.id = 'stop-stream';
      stop.setAttribute('aria-label', finish === 'hide' ? 'Stop generating' : 'Stop streaming');
      document.querySelector('form').append(stop);
    }, finish);
    await page.waitForFunction(
      () => !document.querySelector('[data-palboo-outline-reply="a-latest"]'),
    );
    const reads = await page.evaluate(async () => {
      const history = document.querySelector('[data-content-search-turn-key="z-old"]');
      const editor = document.querySelector('.ProseMirror');
      // Append at the tail. Wrapping text above the viewport also sends a real scroll event.
      const answer = document.querySelector(
        '[data-content-search-turn-key="a-latest"] .markdownContent-fixture p:last-child',
      );
      const query = Document.prototype.querySelectorAll;
      const historicalQuery = history.querySelectorAll;
      let stops = 0,
        historical = 0;
      document.querySelectorAll = function (selector) {
        if (selector.includes('aria-label^="stop"')) stops++;
        return query.call(this, selector);
      };
      history.querySelectorAll = function (selector) {
        historical++;
        return historicalQuery.call(this, selector);
      };
      try {
        const prefix = [{ tokens: 0, stops, historical }];
        answer.firstChild.appendData(' token');
        await Promise.resolve(); // Deliver this one MutationObserver notification in isolation.
        prefix.push({ tokens: 1, stops, historical });
        let line = document.createElement('p');
        line.textContent = 'new draft line';
        editor.append(line);
        const trace = [];
        for (const draft of ['characterData', 'paragraph']) {
          for (const token of ['characterData', 'childList', 'inline']) {
            const previous = line.textContent;
            if (draft === 'characterData') line.firstChild.appendData('!');
            else {
              const next = line.cloneNode();
              next.textContent = previous + '!';
              line.replaceWith(next);
              line = next;
            }
            for (let i = 0; i < 12; i++) {
              if (token === 'characterData') answer.firstChild.appendData(' token');
              else if (token === 'childList') answer.append(' token');
              else {
                const strong = document.createElement('strong');
                const code = document.createElement('code');
                code.textContent = 'x';
                strong.append(code);
                answer.append(strong);
                if (i % 2) strong.replaceWith(code);
                if (i % 3 === 0) code.remove();
              }
              await new Promise(requestAnimationFrame);
            }
            trace.push({ draft, token, stops, historical, text: line.textContent });
          }
        }
        return { prefix, trace };
      } finally {
        delete document.querySelectorAll;
        delete history.querySelectorAll;
      }
    });
    for (const prefix of reads.prefix) {
      assert.equal(prefix.stops, 0, JSON.stringify({ finish, ...prefix }));
      assert.equal(prefix.historical, 0, JSON.stringify({ finish, ...prefix }));
    }
    for (const [index, sample] of reads.trace.entries()) {
      const replay = JSON.stringify({ finish, ...sample });
      assert.equal(sample.stops, 0, replay);
      assert.equal(sample.historical, 0, replay);
      assert.equal(sample.text, 'new draft line' + '!'.repeat(index + 1), replay);
    }
    assert.equal(await page.locator('[data-palboo-outline-reply="z-old"]').count(), 1);
    await page.locator('.ProseMirror p').evaluate((node) => node.remove());
    await page
      .locator('[data-content-search-turn-key="z-old"]')
      .evaluate((turn) => turn.scrollIntoView({ block: 'end' }));
    await page.locator('[data-palboo-outline-reply="z-old"]').click();
    await page.waitForFunction(
      () =>
        window.__palbooChatOutline.status().historical &&
        window.__palbooChatOutline.status().items === 24,
    );
    // Let the navigation's scroll scan finish before testing ResizeObserver alone.
    if (finish === 'hide') await delay(180);
    await page.evaluate((finish) => {
      const stop = document.querySelector('#stop-stream');
      if (finish === 'remove') {
        stop.remove();
        document.querySelector('.thread-scroll-container').scrollTop = 1e6;
      } else stop.style.display = 'none';
    }, finish);
    await page.locator('[data-palboo-outline-reply="a-latest"]').waitFor();
  });

test('an open Chat outline waits for the observed stop without polling verified historical actions', async (t) => {
  for (const finish of ['relabel', 'remove', 'collapse']) {
    const page = await setup(t, 'en', { virtualClock: true });
    // Isolate time-driven work. A native scroll legitimately asks for another scan.
    await page.addStyleTag({
      content:
        'html,body,.thread-scroll-container {overflow:clip;height:650px;overflow-anchor:none}',
    });
    await page
      .locator('[data-palboo-outline-reply="a-latest"]')
      .evaluate((button) => button.click());
    await page.waitForFunction(() => window.__palbooChatOutline.status().items === 24);
    await pausePageClock(page);
    await page.evaluate((finish) => {
      const stop = document.createElement('button');
      if (finish !== 'relabel')
        document.querySelector(
          '[data-content-search-turn-key="a-latest"] .markdownContent-fixture p:last-child',
        ).textContent = 'Starting a new answer';
      stop.id = 'observed-stop';
      stop.type = 'button';
      stop.setAttribute('aria-label', 'Stop generating');
      document.querySelector('form').append(stop);
    }, finish);
    await page.clock.runFor(400);
    assert.equal(await page.locator('[data-palboo-outline-reply="a-latest"]').count(), 0);
    assert.equal(await page.evaluate(() => window.__palbooChatOutline.status().status), 'pending');
    await page.evaluate(() => {
      const history = document.querySelector('[data-content-search-turn-key="z-old"]');
      const query = history.querySelectorAll;
      window.historyReads = 0;
      history.querySelectorAll = function (selector) {
        window.historyReads++;
        return query.call(this, selector);
      };
    });
    for (const fragment of ['text', 'strong', 'code']) {
      await page.evaluate((fragment) => {
        const answer = document.querySelector(
          '[data-content-search-turn-key="a-latest"] .markdownContent-fixture p:last-child',
        );
        if (fragment === 'text') answer.append(' Synthetic');
        else {
          const node = document.createElement(fragment);
          node.textContent = ' fragment';
          answer.append(node);
        }
      }, fragment);
      await page.clock.runFor(1400);
      assert.equal(await page.evaluate(() => window.historyReads), 0, `${finish}/${fragment}`);
      assert.equal(await page.locator('[data-palboo-outline-reply="z-old"]').count(), 1);
    }
    await page.clock.runFor(2200);
    assert.equal(await page.evaluate(() => window.historyReads), 0, `${finish}/idle`);
    if (finish === 'collapse') await page.clock.resume();
    await page.evaluate((finish) => {
      const stop = document.querySelector('#observed-stop');
      if (finish === 'relabel') stop.setAttribute('aria-label', 'Send reply');
      else if (finish === 'remove') stop.remove();
      else stop.style.display = 'none';
    }, finish);
    if (finish === 'collapse')
      await page.locator('[data-palboo-outline-reply="a-latest"]').waitFor();
    else await page.clock.runFor(240);
    assert.equal(await page.locator('[data-palboo-outline-reply="a-latest"]').count(), 1, finish);
    assert.equal(await page.evaluate(() => window.__palbooChatOutline.status().status), 'ready');
  }
});

test('following streaming text coalesces history checks while manual scrolls and host changes stay responsive', async (t) => {
  for (const interval of [20, 70]) {
    const page = await setup(t, 'en', { virtualClock: true });
    await pausePageClock(page);
    await page.evaluate(() => {
      const stop = document.createElement('button');
      stop.id = 'stop-follow';
      stop.ariaLabel = 'Stop generating';
      document.querySelector('form').append(stop);
      const root = document.querySelector('.thread-scroll-container');
      root.scrollTop = root.scrollHeight;
      window.followScans = 0;
      const query = root.querySelectorAll;
      root.querySelectorAll = function (selector) {
        if (selector === 'h4[data-conversation-role]') window.followScans++;
        return query.call(this, selector);
      };
    });
    await page.clock.runFor(400);
    const scans = () => page.evaluate(() => window.followScans);
    const reset = () =>
      page.evaluate(() => {
        window.followScans = 0;
      });
    const scroll = () => page.locator('.thread-scroll-container').dispatchEvent('scroll');
    const latest = page.locator('[data-palboo-outline-reply="a-latest"]');
    assert.equal(await latest.count(), 0);
    await reset();
    for (let elapsed = 0; elapsed < 1600; elapsed += interval) {
      await scroll();
      await page.clock.runFor(interval);
    }
    const continuous = await scans();
    assert.equal(continuous, 1, 'continuous scrolling still gets one bounded geometry check');
    await page.clock.runFor(150);
    assert.equal(await scans(), continuous + 1, 'the last scroll gets a settling check');
    await reset();
    await page.locator('.thread-scroll-container').evaluate((root) => {
      root.scrollTop = 0;
    });
    await scroll();
    await page.clock.runFor(145);
    assert.ok((await scans()) >= 1, 'manual history scrolling checks the visible host');
    await page.locator('.thread-scroll-container').evaluate((root) => {
      // A manual scroll can arrive just before auto-follow resumes.
      root.dispatchEvent(new Event('scroll'));
      root.scrollTop = root.scrollHeight;
    });
    await scroll();
    const history = page.locator('[data-palboo-outline-reply="z-old"]');
    await page.locator('[data-content-search-turn-key="z-old"] .native-actions').evaluate((row) => {
      row.parentElement.hidden = true;
    });
    await page.clock.runFor(105);
    assert.equal(await history.count(), 0, 'a historical row can disappear during follow');
    await scroll();
    await page.locator('#stop-follow').evaluate((stop) => stop.remove());
    await page.clock.runFor(105);
    assert.equal(await latest.count(), 1, 'ending generation preempts the pending scroll check');
  }
});

test('a streaming Chat rechecks historical actions whose hidden geometry cannot be observed', async (t) => {
  for (const panel of ['closed', 'historical', 'latest']) {
    const page = await setup(t, 'en', { virtualClock: true });
    if (panel === 'latest') await openLatest(page);
    else if (panel === 'historical') {
      await page
        .locator('[data-palboo-outline-reply="z-old"]')
        .evaluate((button) => button.click());
      await page.waitForFunction(() => window.__palbooChatOutline.status().historical);
    }
    await pausePageClock(page);
    await page.evaluate(() => {
      const css = document.createElement('style');
      css.id = 'hide-history';
      css.textContent =
        '[data-content-search-turn-key="z-old"] .turn-action-controls {display:none}';
      document.head.append(css);
      const stop = document.createElement('button');
      stop.setAttribute('aria-label', 'Stop generating');
      document.querySelector('form').append(stop);
    });
    await page.clock.runFor(350);
    const historical = page.locator('[data-palboo-outline-reply="z-old"]');
    assert.equal(await historical.count(), 0);
    // The stylesheet changes without producing a DOM mutation or resizing a watched row.
    await page.evaluate(() => document.querySelector('#hide-history').sheet.deleteRule(0));
    await page.clock.runFor(1500);
    assert.equal(await historical.count(), 1);
    assert.equal(await page.locator('[data-palboo-outline-reply="a-latest"]').count(), 0);
    await page.evaluate(() => {
      document.querySelector(
        '[data-content-search-turn-key="z-old"] .native-actions',
      ).parentElement.hidden = true;
    });
    await page.clock.runFor(240);
    assert.equal(await historical.count(), 0);
    await page.evaluate(() =>
      document
        .querySelector('button[aria-label="Stop generating"]')
        .setAttribute('aria-label', 'Send reply'),
    );
    await page.clock.runFor(240);
    assert.equal(
      await page.locator('[data-palboo-outline-reply="a-latest"]').count(),
      1,
      'a pending geometry retry cannot delay an observed stop change',
    );
    const status = await page.evaluate(() => window.__palbooChatOutline.status());
    assert.equal(status.open, panel !== 'closed');
    assert.equal(status.historical, panel === 'historical');
  }
});

test('streaming rechecks history for structural changes and retains it for plain inline markup', async (t) => {
  const page = await setup(t, 'en', { virtualClock: true });
  await pausePageClock(page);
  await page.evaluate(() => {
    const stop = document.createElement('button');
    stop.ariaLabel = 'Stop generating';
    document.querySelector('form').append(stop);
    const slot = document.createElement('div');
    slot.style.cssText = 'position:absolute;width:1px;height:1px;overflow:hidden';
    const body = (key) =>
      document.querySelector(`[data-content-search-turn-key="${key}"] .markdownContent-fixture`);
    const latest = slot.cloneNode();
    const history = slot.cloneNode();
    const button = document.createElement('button');
    const nested = document.createElement('span');
    nested.dataset.contentSearchTurnKey = 'nested';
    const direct = document.createElement('span');
    latest.append(button, nested, direct);
    body('a-latest').append(latest);
    body('z-old').append(history);
    window.streamSlots = { latest, history, button, nested, direct };
    window.historyReads = 0;
    const turn = history.closest('[data-content-search-turn-key]');
    const query = turn.querySelectorAll;
    turn.querySelectorAll = function (selector) {
      window.historyReads++;
      return query.call(this, selector);
    };
  });
  await page.clock.runFor(300);
  for (const [scope, shape, rescan] of [
    ['latest', 'plain', false],
    ['latest', '64 nodes', false],
    ['latest', '65 nodes', true],
    ['direct', '65 text', false],
    ['direct', '64 text and one element', true],
    ['latest', 'attribute', true],
    ['latest', 'control', true],
    ['latest', 'mixed', true],
    ['button', 'plain', true],
    ['nested', 'plain', true],
    ['history', 'plain', true],
  ]) {
    await page.evaluate(
      ({ scope, shape }) => {
        if (scope === 'direct') {
          const nodes = Array.from({ length: 65 }, () => document.createTextNode('x'));
          if (shape === '64 text and one element') nodes[64] = document.createElement('em');
          window.historyReads = 0;
          window.streamSlots.direct.replaceChildren(...nodes);
          window.removePacket = () => window.streamSlots.direct.replaceChildren();
          return;
        }
        const node = document.createElement('em');
        const span = document.createElement('span');
        node.append(span);
        if (shape.endsWith(' nodes')) {
          // Two elements and the remaining individual text nodes.
          for (let i = 2; i < parseInt(shape, 10); i++) span.append(document.createTextNode('x'));
        } else if (shape === 'attribute') span.dataset.turn = 'marked';
        else if (shape === 'control') span.append(document.createElement('button'));
        else span.textContent = 'x';
        window.historyReads = 0;
        const nodes = shape === 'mixed' ? [node, document.createElement('h3')] : [node];
        window.streamSlots[scope].append(...nodes);
        window.removePacket = () => nodes.forEach((n) => n.remove());
      },
      { scope, shape },
    );
    await page.clock.runFor(180);
    assert.equal(
      await page.evaluate(() => window.historyReads > 0),
      rescan,
      scope + '/' + shape + ' add',
    );
    await page.evaluate(() => {
      window.historyReads = 0;
      window.removePacket();
    });
    await page.clock.runFor(180);
    assert.equal(
      await page.evaluate(() => window.historyReads > 0),
      rescan,
      scope + '/' + shape + ' remove',
    );
  }
  assert.equal(await page.locator('[data-palboo-outline-reply="z-old"]').count(), 1);
  assert.equal(await page.locator('[data-palboo-outline-reply="a-latest"]').count(), 0);
  await page.clock.resume();
  // Pure inline markup may still hide a historical row through a host stylesheet.
  await page.addStyleTag({
    content:
      'body:has([data-content-search-turn-key="a-latest"] s) [data-content-search-turn-key="z-old"] .turn-action-controls{display:none}',
  });
  const historical = page.locator('[data-palboo-outline-reply="z-old"]');
  await page.evaluate(() => window.streamSlots.latest.append(document.createElement('s')));
  await historical.waitFor({ state: 'detached' });
  await page.evaluate(() => window.streamSlots.latest.querySelector('s').remove());
  await historical.waitFor();
});

test('a conflicting Chat address or transcript cannot select a different outline', async (t) => {
  for (const first of ['address', 'transcript', 'reparent']) {
    const page = await setup(t, 'en', { virtualClock: true });
    await openLatest(page);
    await pausePageClock(page);
    await page.evaluate((first) => {
      const root = document.querySelector('.thread-scroll-container');
      root.dataset.threadId = 'synthetic';
      root.lastElementChild.dataset.responseAnnotationConversation = 'synthetic';
      if (first === 'address') history.pushState(null, '', '/c/next');
      else if (first === 'transcript')
        root.lastElementChild.dataset.responseAnnotationConversation = 'next';
      else {
        const dialog = document.createElement('div');
        dialog.setAttribute('role', 'dialog');
        root.append(dialog);
        dialog.append(root.firstElementChild);
      }
      document.querySelector('[data-palboo-outline-reply="z-old"]').click();
    }, first);
    assert.equal(
      (await page.evaluate(() => window.__palbooChatOutline.status())).historical,
      false,
      first + ' synchronous click',
    );
    await page.clock.runFor(220);
    await page.evaluate(() =>
      document.querySelector('[data-palboo-outline-reply="z-old"]')?.click(),
    );
    assert.equal(
      (await page.evaluate(() => window.__palbooChatOutline.status())).historical,
      false,
      first + ' delayed click',
    );
    await page.evaluate(() => {
      history.replaceState(null, '', '/c/next');
      const root = document.querySelector('.thread-scroll-container');
      root.dataset.threadId = 'next';
      const dialog = root.querySelector('[role="dialog"]');
      if (dialog) {
        root.prepend(dialog.firstElementChild);
        dialog.remove();
      }
      for (const turn of root.children) turn.dataset.responseAnnotationConversation = 'next';
    });
    await page.clock.runFor(240);
    await page.locator('[data-palboo-outline-reply="z-old"]').evaluate((b) => b.click());
    assert.equal(
      (await page.evaluate(() => window.__palbooChatOutline.status())).historical,
      true,
      first + ' recovered',
    );
  }
});

test('unrelated or empty annotations do not stall a confirmed Chat switch', async (t) => {
  const page = await setup(t, 'en', { virtualClock: true });
  await openLatest(page);
  await pausePageClock(page);
  await page.clock.fastForward(150);
  for (const boundary of ['dialog', 'tab', 'hidden', 'inert', 'aria-hidden', 'toolbar', 'empty']) {
    const id = 'switched-' + boundary;
    await page.evaluate(
      ({ id, html, foreign, boundary }) => {
        const root = document.querySelector('.thread-scroll-container');
        history.pushState(null, '', '/c/' + id);
        root.dataset.threadId = id;
        root.innerHTML = html;
        const historical = root.firstElementChild;
        historical.dataset.responseAnnotationConversation = id;
        const query = historical.querySelectorAll;
        window.historicalSpeakerQueries = 0;
        historical.querySelectorAll = function (selector) {
          if (selector === 'h4[data-conversation-role]') window.historicalSpeakerQueries++;
          return query.call(this, selector);
        };
        const area = document.createElement('div');
        const mark = document.createElement('i');
        mark.dataset.responseAnnotationConversation = boundary === 'empty' ? '' : 'other';
        if (boundary === 'dialog') area.setAttribute('role', 'dialog');
        if (boundary === 'tab') area.setAttribute('data-app-shell-tab-panel-controller', '');
        if (boundary === 'aria-hidden') area.setAttribute('aria-hidden', 'true');
        if (boundary === 'hidden') area.hidden = true;
        if (boundary === 'inert') area.inert = true;
        if (boundary === 'toolbar') area.setAttribute('data-companion-stepwise-root', '');
        if (boundary !== 'empty') area.innerHTML = foreign;
        area.append(mark);
        root.append(area);
      },
      {
        id,
        html: reply(id + '-old', 'Earlier') + reply(id, id),
        foreign: reply('other', 'Foreign'),
        boundary,
      },
    );
    await page.clock.runFor(32);
    assert.equal(
      await page.locator('[data-palboo-outline-reply="' + id + '"]').count(),
      1,
      boundary,
    );
    assert.equal(
      await page.locator('[data-palboo-outline-reply="other"]').count(),
      0,
      boundary + ' foreign control',
    );
    assert.equal(
      await page.evaluate(() => window.historicalSpeakerQueries),
      0,
      boundary + ' repeated historical role lookup',
    );
    assert.match(
      await page.locator(items).first().textContent(),
      new RegExp(id + ' section'),
      boundary,
    );
  }
});

test('changing a mounted Chat boundary updates outline controls without replacing the transcript', async (t) => {
  const page = await setup(t, 'en', { virtualClock: true });
  await pausePageClock(page);
  await page.clock.fastForward(150);
  await page.evaluate(() => {
    const root = document.querySelector('.thread-scroll-container');
    const wrapper = document.createElement('section');
    const old = root.firstElementChild;
    root.prepend(wrapper);
    wrapper.append(old);
    window.historyWrapper = wrapper;
  });
  await page.clock.runFor(200);
  const controls = page.locator('[data-palboo-outline-reply="z-old"]');
  for (const [name, value] of [
    ['hidden', ''],
    ['inert', ''],
    ['aria-hidden', 'true'],
    ['data-app-shell-active-page', 'false'],
    ['role', 'dialog'],
    ['data-app-shell-tab-panel-controller', ''],
    ['data-companion-stepwise-root', ''],
    ['data-palboo-features-root', ''],
    ['data-palboo-launcher', ''],
    ['data-palboo-dock', ''],
    ['data-tab-id', 'sidechat:other'],
    ['data-state', 'inactive'],
  ]) {
    if (name === 'data-tab-id' || name === 'data-state') {
      await page.evaluate(() => window.historyWrapper.setAttribute('role', 'tabpanel'));
      await page.clock.runFor(200);
    }
    for (const inactive of [true, false]) {
      await page.evaluate(
        ({ name, value, inactive }) => {
          if (inactive) window.historyWrapper.setAttribute(name, value);
          else window.historyWrapper.removeAttribute(name);
        },
        { name, value, inactive },
      );
      await page.clock.runFor(200);
      assert.equal(await controls.count(), inactive ? 0 : 1, name + ' ' + inactive);
      assert.equal(await page.locator('[data-palboo-outline-reply="a-latest"]').count(), 1);
    }
  }
});

test('a route-confirmed transcript preempts a queued scroll scan in either event order', async (t) => {
  const page = await setup(t, 'en', { virtualClock: true });
  await openLatest(page);
  await pausePageClock(page);
  await page.clock.fastForward(150);
  const heading = () => page.locator(items).first().textContent();
  let owner = 'synthetic';
  let previous = await heading();
  await page.evaluate(() => {
    const root = document.querySelector('.thread-scroll-container');
    root.dataset.threadId = 'synthetic';
    root.lastElementChild.dataset.responseAnnotationConversation = 'synthetic';
  });
  for (const first of ['address', 'transcript']) {
    for (const method of ['pushState', 'replaceState']) {
      const next = first + '-' + method;
      await page.evaluate(() =>
        document.querySelector('.thread-scroll-container').dispatchEvent(new Event('scroll')),
      );
      for (const action of [first, first === 'address' ? 'transcript' : 'address']) {
        await page.evaluate(
          ({ action, method, next }) => {
            if (action === 'address') {
              history[method](null, '', '/c/' + next);
              window.dispatchEvent(new PopStateEvent('popstate'));
            } else {
              const root = document.querySelector('.thread-scroll-container');
              const turn = root.lastElementChild.cloneNode(true);
              turn.dataset.contentSearchTurnKey = next;
              turn.dataset.responseAnnotationConversation = root.dataset.threadId = next;
              turn.querySelector('h2').textContent = 'Heading ' + next;
              root.replaceChildren(turn);
            }
          },
          { action, method, next },
        );
        await page.clock.runFor(1);
        const title = await heading();
        const replay = JSON.stringify({ owner, first, method, action });
        if (action === first) assert.equal(title, previous, replay);
        else {
          assert.match(title, new RegExp('Heading ' + next), replay);
          assert.deepEqual(
            await page
              .locator('[data-palboo-outline-reply]')
              .evaluateAll((buttons) => buttons.map((b) => b.dataset.palbooOutlineReply)),
            [next],
            replay,
          );
          previous = title;
          owner = next;
        }
      }
    }
  }
});

test('fresh confirmed Chat routes yield a frame, retire stale controls and cancel pending mounts', async (t) => {
  const page = await setup(t, 'en', { virtualClock: true });
  await openLatest(page);
  await pausePageClock(page);
  await page.clock.fastForward(150);
  const controls = '[data-palboo-outline-reply]';
  const replace = (id) =>
    page.evaluate(
      async ({ id, html, controls }) => {
        const root = document.querySelector('.thread-scroll-container');
        const old = root.querySelector(controls);
        root.dispatchEvent(new Event('scroll'));
        history.pushState(null, '', '/c/' + id);
        root.dataset.threadId = id;
        root.innerHTML = html;
        for (const turn of root.children) turn.dataset.responseAnnotationConversation = id;
        await Promise.resolve(); // Let the route observer register its frame callback first.
        requestAnimationFrame(() => {
          window.firstFrameKeys = [...root.querySelectorAll(controls)].map(
            (button) => button.dataset.palbooOutlineReply,
          );
        });
        old?.click();
        return window.__palbooChatOutline.status();
      },
      { id, html: reply(id + '-old', 'Older') + reply(id, id), controls },
    );
  const state = await replace('fresh');
  const reader = page.getByRole('region', { name: 'Response outline' });
  assert.equal(await reader.locator('header strong').innerText(), 'Response outline');
  await page.clock.runFor(32);
  assert.deepEqual(
    {
      staleItems: state.items,
      historical: state.historical,
      firstFrameKeys: await page.evaluate(() => window.firstFrameKeys),
    },
    { staleItems: 0, historical: false, firstFrameKeys: [] },
    'invalidate the old reader immediately and leave the first native frame free of new buttons',
  );
  assert.equal(await page.locator(controls).count(), 2);
  assert.match(await page.locator(items).first().textContent(), /fresh section/);

  // The address can change again while the previous route is waiting to mount.
  await replace('superseded');
  await page.evaluate(() => history.pushState(null, '', '/c/later'));
  await page.clock.runFor(2200); // Even a lease watchdog scan must reject the old transcript.
  assert.equal(await page.locator(controls).count(), 0);
  assert.equal(await page.locator(items).count(), 0);
  await replace('later');
  await page.clock.runFor(32);
  assert.match(await page.locator(items).first().textContent(), /later section/);
  assert.deepEqual(
    await page
      .locator(controls)
      .evaluateAll((rows) => rows.map((b) => b.dataset.palbooOutlineReply)),
    ['later-old', 'later'],
  );

  await replace('background');
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.clock.runFor(1);
  assert.equal(
    await page.locator(controls).count(),
    2,
    'hidden pages can finish without another frame',
  );
  await page.evaluate(() => {
    delete document.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.clock.runFor(1);

  for (const action of ['disable', 'destroy']) {
    await replace(action);
    await page.evaluate((action) => {
      // Also cancel after the frame has already queued its immediate scan.
      if (action === 'destroy') requestAnimationFrame(() => window.__palbooChatOutline.destroy());
      else window.__palbooChatOutline.update({ enabled: false, language: 'en' });
    }, action);
    await page.clock.runFor(160);
    assert.equal(await page.locator(controls).count(), 0, action);
    assert.equal(await page.locator(surface).count(), 0, action);
    if (action === 'disable') {
      await page.evaluate(() =>
        window.__palbooChatOutline.update({ enabled: true, language: 'en' }),
      );
      await page.clock.runFor(1);
      assert.equal(await page.locator(controls).count(), 2, 'explicit re-enable scans immediately');
    }
  }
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
  for (const correction of [86_400_000, -86_400_000, 0]) {
    const page = await setup(t, 'en', { virtualClock: true });
    await pausePageClock(page);
    const wall = await page.evaluate(() => Date.now());
    const active = () => page.evaluate(() => Boolean(window.__palbooChatOutline));
    const renew = () =>
      page.evaluate(() => window.__palbooChatOutline.update({ enabled: true, language: 'en' }));
    await renew();
    await page.clock.setSystemTime(wall + correction);
    await page.clock.fastForward(6000);
    assert.ok(await active(), 'still within lease, clock correction ' + correction);
    await renew();
    await page.clock.setSystemTime(wall);
    await page.clock.fastForward(8000);
    assert.ok(await active(), 'renewed lease includes its deadline, correction ' + correction);
    await page.clock.fastForward(2001);
    assert.equal(
      await active(),
      false,
      'next watchdog expires the lease, correction ' + correction,
    );
    assert.equal(await page.locator('[data-palboo-outline-reply]').count(), 0);
    assert.equal(await page.locator(surface).count(), 0);
  }
});

test('Chat rejects old row identities for an identical new answer and respects reduced motion', async (t) => {
  const page = await setup(t);
  await openLatest(page);
  await page.locator(surface).getByRole('button', { name: 'Resume auto-follow' }).click();
  await page.locator(`${surface} [data-outline-latest]`).waitFor({ state: 'detached' });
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

test('Chat retains one model entry as navigation appears, hides, moves or is replaced', async (t) => {
  const page = await setupChatModels(t, [{ label: 'Instant' }, { label: 'Thinking' }]);
  const entry = page.locator('[data-palboo-chat-models]');
  await page.evaluate(() => {
    window.updateModel(false);
    document.querySelector('nav').remove();
    window.updateModel();
    window.originalEntry = document.querySelector('[data-palboo-chat-models]');
    window.originalEntry.focus();
  });
  const initial = await entry.evaluate((n) => n.previousElementSibling?.dataset.testid);
  assert.equal(initial, 'model-switcher-dropdown-button');
  const failures = await page.evaluate(() => {
    const current = window.originalEntry,
      failed = [];
    const main = document.querySelector('main'),
      outside = document.createElement('div');
    main.before(outside);
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    outside.prepend(dialog);
    function check(action, expected) {
      window.updateModel();
      const matches = document.querySelectorAll('[data-palboo-chat-models]');
      if (matches.length !== 1 || matches[0] !== current || current.parentElement !== expected)
        failed.push(action);
    }
    const toolbar = current.parentElement;
    for (const [tag, key] of [
      ['nav', 'aria-label'],
      ['div', 'data-testid'],
      ['section', 'aria-label'],
    ]) {
      const rail = document.createElement(tag);
      rail.setAttribute(key, 'sidebar');
      if (tag === 'section') rail.setAttribute('role', 'navigation');
      rail.style.width = '200px';
      outside.append(rail);
      check(tag + ' arrives', rail);
      if (document.activeElement !== current) failed.push(tag + ' keyboard focus');
      for (const mode of [
        'hidden',
        'inert',
        'aria-hidden',
        'visibility',
        'width',
        'offscreen',
        'opacity',
      ]) {
        if (mode === 'visibility') rail.style.visibility = 'hidden';
        else if (mode === 'width') rail.style.width = '0';
        else if (mode === 'offscreen') rail.style.transform = 'translateX(-200vw)';
        else if (mode === 'opacity') outside.style.opacity = '0';
        else outside.setAttribute(mode, mode === 'aria-hidden' ? 'true' : '');
        check(mode, toolbar);
        rail.style.transform = outside.style.opacity = rail.style.visibility = '';
        rail.style.width = '200px';
        outside.removeAttribute(mode);
        check(mode + ' cleared', rail);
      }
      dialog.append(rail);
      check('dialog takes rail', toolbar);
      main.prepend(rail);
      check('inside transcript', toolbar);
      outside.append(rail);
      check('rail returned', rail);
      const next = rail.cloneNode(true);
      rail.replaceWith(next);
      check('replacement', next);
      next.append(document.createElement('span'), current.cloneNode(true));
      check('copy in live navigation', next);
      next.remove();
      check('no rail', toolbar);
      current.focus();
    }
    const generic = document.createElement('nav');
    generic.setAttribute('aria-label', 'Navigation');
    outside.append(generic);
    check('generic navigation', generic);
    const aside = document.createElement('aside');
    const chat = document.createElement('nav');
    aside.append(chat);
    outside.append(aside);
    check('prefer chat sidebar over other navigation', chat);
    aside.remove();
    check('restore remaining navigation', generic);
    return failed;
  });
  assert.deepEqual(failures, []);
  await page.evaluate(() => {
    window.__palbooChatOutline.destroy();
    const old = window.originalEntry.cloneNode(true);
    old.removeAttribute('class');
    document.querySelector('nav').append(old);
    const textCopy = old.cloneNode(true);
    document.querySelector('[data-content-search-turn-key] p').append(textCopy);
    window.messageCopy = textCopy;
  });
  await page.evaluate(script);
  const restored = await page.evaluate(() => {
    window.updateModel();
    const nodes = [...document.querySelectorAll('button[data-palboo-chat-models]')];
    const kept = nodes.includes(window.messageCopy) && nodes.length === 2;
    window.messageCopy.remove();
    return kept;
  });
  assert.equal(restored, true, 'clear legacy controls on install and leave reply markup intact');
  await entry.click();
  await page.locator('.chat-model-view').getByRole('button', { name: 'Thinking' }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.modelWrites), []);
});

test('an open Chat model list follows its rail and closes when its composer becomes ambiguous', async (t) => {
  const page = await setupChatModels(t, [{ label: 'Instant' }, { label: 'Thinking' }]);
  const entry = page.locator('[data-palboo-chat-models]');
  const panel = page.locator('.chat-model-view');
  const option = panel.getByRole('button', { name: 'Thinking' });
  for (const route of ['/c/synthetic', '/', '/g/synthetic']) {
    await page.evaluate((route) => {
      history.replaceState(null, '', route);
      window.updateModel();
    }, route);
    for (const type of ['editor', 'trigger']) {
      await entry.click();
      await option.focus();
      const result = await page.evaluate((type) => {
        const entry = document.querySelector('[data-palboo-chat-models]');
        const shadow = document.querySelector('[data-palboo-chat-outline]').shadowRoot;
        const row = shadow.activeElement;
        const nav = entry.parentElement,
          newNav = nav.cloneNode(false);
        nav.replaceWith(newNav);
        window.updateModel();
        const kept = newNav.contains(entry) && row === shadow.activeElement;
        const selector =
          type === 'editor' ? '.ProseMirror' : '[data-testid="model-switcher-dropdown-button"]';
        const original = document.querySelector(selector);
        const extra = original.cloneNode(false);
        original.after(extra);
        extra.setAttribute('aria-hidden', 'true');
        window.updateModel();
        const hiddenIgnored = row === shadow.activeElement && entry.isConnected;
        extra.removeAttribute('aria-hidden');
        extra.style.opacity = '0';
        window.updateModel();
        const transparentIgnored = row === shadow.activeElement && entry.isConnected;
        extra.style.opacity = '';
        window.updateModel();
        const closed = !shadow.querySelector('.chat-model-view') && !entry.isConnected;
        row.click();
        extra.remove();
        window.updateModel();
        return { kept, hiddenIgnored, transparentIgnored, closed, returned: entry.isConnected };
      }, type);
      assert.deepEqual(
        result,
        { kept: true, hiddenIgnored: true, transparentIgnored: true, closed: true, returned: true },
        route + ' ' + type,
      );
    }
  }
  assert.deepEqual(await page.evaluate(() => window.modelWrites), []);
});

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

test('ordinary Chat releases the official root after reading or losing a model group', async (t) => {
  const group = {
    key: 'model-group',
    label: 'More models',
    children: [{ key: 'child', label: 'Thinking' }],
  };
  const page = await setupChatModels(t, [{ label: 'Instant' }, group]);
  await page.evaluate(() => {
    document.addEventListener(
      'keydown',
      (event) => {
        // Some hosts close the submenu on Escape, but toggle the root only from its trigger.
        if (event.key === 'Escape' && event.target.id === 'official-choices' && window.toggleOnly)
          event.stopImmediatePropagation();
      },
      true,
    );
  });
  const entry = page.locator('[data-palboo-chat-models]');
  const panel = page.locator('.chat-model-view');
  const more = panel.getByRole('button', { name: group.label });
  for (const toggleOnly of [false, true]) {
    for (const missing of [false, true]) {
      await entry.click();
      await more.waitFor();
      await page.evaluate(
        ({ toggleOnly, missing }) => {
          window.toggleOnly = toggleOnly;
          if (missing) window.modelOptions.pop();
        },
        { toggleOnly, missing },
      );
      await more.click();
      if (missing) {
        const card = panel.locator(':scope > .palboo-feedback-center > .palboo-feedback');
        await card
          .getByRole('alert')
          .filter({ hasText: /模型选项已变化|model options changed/i })
          .waitFor();
        await card.locator('.palboo-feedback-dismiss').click();
        assert.equal(await card.count(), 0);
        assert.equal(await more.getAttribute('aria-disabled'), 'true');
      } else await panel.getByRole('button', { name: 'Thinking' }).waitFor();
      assert.equal(
        await page.locator('#official-choices').count(),
        0,
        JSON.stringify({ toggleOnly, missing }),
      );
      await page.evaluate(
        ({ missing, group }) => {
          if (missing) window.modelOptions.push(group);
        },
        { missing, group },
      );
      await panel.locator(missing ? '[data-refresh]' : '[data-back]').click();
      await more.waitFor();
      assert.equal(await page.locator('#official-choices').count(), 0);
      await panel.locator('[data-close]').click();
    }
  }
  // The original trigger now controls another popup. Closing our menu must not toggle that one.
  await entry.click();
  await more.waitFor();
  await page.evaluate(() => {
    document.addEventListener(
      'keydown',
      (event) => {
        if (event.key !== 'Escape' || event.target.id !== 'nested-choices') return;
        const other = document.createElement('div');
        other.id = 'unrelated-popup';
        other.setAttribute('role', 'menu');
        other.textContent = 'Unrelated menu';
        document.body.append(other);
        const trigger = document.querySelector('[data-testid="model-switcher-dropdown-button"]');
        trigger.setAttribute('aria-controls', other.id);
        trigger.onclick = () => other.remove();
      },
      true,
    );
  });
  await more.click();
  await panel.getByRole('button', { name: 'Thinking' }).waitFor();
  assert.equal(await page.locator('#unrelated-popup').isVisible(), true);
  assert.deepEqual(await page.evaluate(() => window.modelWrites), []);
});

test('ordinary Chat checks an unconfirmed model change without clicking the option again', async (t) => {
  const page = await setupChatModels(t, [{ label: 'Instant' }, { label: 'Thinking' }]);
  await page.setViewportSize({ width: 300, height: 260 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(() => (window.holdMenu = true));
  await page.locator('[data-palboo-chat-models]').click();
  const panel = page.locator('.chat-model-view');
  await panel.locator(':scope > [data-model-notice][role="status"]:visible').waitFor();
  assert.equal(await panel.locator('.palboo-feedback').count(), 0);
  await page.waitForFunction(() => typeof window.releaseMenu === 'function');
  await page.evaluate(() => window.releaseMenu());
  const thinking = panel.getByRole('button', { name: 'Thinking' });
  await thinking.waitFor();
  await page.evaluate(() => {
    window.nativeOptions = window.modelOptions;
    window.modelOptions = window.modelOptions.map((option) => ({ ...option }));
    document.addEventListener(
      'click',
      function suppressReadback(event) {
        if (!event.target.closest('#official-choices [role="menuitemradio"]')) return;
        document.removeEventListener('click', suppressReadback, true);
        window.modelOptions = [];
      },
      true,
    );
  });
  await thinking.click();
  const alert = panel.getByRole('alert');
  await alert.filter({ hasText: /模型切换结果尚未确认|model change is unconfirmed/i }).waitFor();
  assert.equal(await alert.count(), 1);
  const card = panel.locator(':scope > .palboo-feedback-center > .palboo-feedback');
  assert.equal(await card.getByRole('alert').count(), 1);
  assert.equal(await card.locator('.palboo-feedback-dismiss').count(), 0);
  assert.equal(await thinking.getAttribute('aria-disabled'), 'true');
  assert.equal(await panel.locator('[aria-pressed="true"]').count(), 0);
  assert.equal(
    await alert.evaluate((node) => {
      const bounds = node.getBoundingClientRect();
      return bounds.width > 0 && bounds.right <= innerWidth && bounds.bottom <= innerHeight;
    }),
    true,
  );
  assert.equal(
    await panel
      .locator('[data-refresh]')
      .evaluate((node) => node.getRootNode().activeElement === node),
    true,
  );
  await thinking.evaluate((node) => node.click());
  await page.keyboard.press('Space');
  await alert
    .filter({ hasText: /仍无法确认当前模型|still could not confirm the current model/i })
    .waitFor();
  await panel.locator('[data-close]').click();
  await page.locator('[data-palboo-chat-models]').click();
  await alert
    .filter({ hasText: /仍无法确认当前模型|still could not confirm the current model/i })
    .waitFor();
  await page.evaluate(() => (window.modelOptions = window.nativeOptions));
  await page.keyboard.press('Space');
  await panel.locator('[data-model-key="Thinking"][aria-pressed="true"]').waitFor();
  assert.deepEqual(await page.evaluate(() => window.modelWrites), ['Thinking']);
  assert.equal(await panel.getByRole('alert').count(), 0);
});

test('ordinary Chat waits for the menu named by its trigger when another popup opens first', async (t) => {
  const page = await setupChatModels(t, [{ label: 'Instant' }, { label: 'Thinking' }]);
  const entry = page.locator('[data-palboo-chat-models]');
  const panel = page.locator('.chat-model-view');
  await entry.click();
  const thinking = panel.getByRole('button', { name: 'Thinking' });
  await thinking.waitFor();
  await page.evaluate(() => {
    const trigger = document.querySelector('[data-testid="model-switcher-dropdown-button"]');
    trigger.addEventListener(
      'click',
      () => trigger.setAttribute('aria-controls', 'official-choices'),
      true,
    );
  });
  for (const destination of ['menu', 'inner item', 'wrapper']) {
    await page.evaluate((destination) => {
      const trigger = document.querySelector('[data-testid="model-switcher-dropdown-button"]');
      window.holdMenu = true;
      window.foreignActions = [];
      trigger.addEventListener(
        'click',
        () => {
          const foreign = document.createElement('div');
          foreign.id = 'foreign';
          foreign.setAttribute('role', 'menu');
          foreign.innerHTML = '<button role="menuitemradio" aria-checked="false">Thinking</button>';
          foreign.firstChild.onclick = () => window.foreignActions.push('select');
          foreign.onkeydown = () => window.foreignActions.push('key');
          document.body.append(foreign);
          setTimeout(() => {
            window.releaseMenu();
            const root = document.getElementById('official-choices');
            if (destination === 'inner item') {
              root.firstElementChild.id = 'first-model';
              trigger.setAttribute('aria-controls', 'first-model');
            } else if (destination === 'wrapper') {
              const wrapper = document.createElement('section');
              wrapper.id = 'menu-wrapper';
              root.replaceWith(wrapper);
              wrapper.append(root);
              trigger.setAttribute('aria-controls', wrapper.id);
            }
          }, 45);
        },
        { once: true },
      );
    }, destination);
    await thinking.click();
    await page.waitForFunction(() => {
      const panel = document.querySelector('[data-palboo-chat-outline]').shadowRoot;
      return (
        !panel.querySelector('.feature-body[aria-busy]') && !!document.getElementById('foreign')
      );
    });
    assert.deepEqual(await page.evaluate(() => window.foreignActions), [], destination);
    assert.equal(await thinking.getAttribute('aria-pressed'), 'true', destination);
    await page.evaluate(() => {
      document.getElementById('foreign').remove();
      document.getElementById('menu-wrapper')?.remove();
      document
        .querySelector('[data-testid="model-switcher-dropdown-button"]')
        .setAttribute('aria-controls', 'official-choices');
    });
    await panel.getByRole('button', { name: 'Instant' }).click();
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-palboo-chat-outline]')
          .shadowRoot.querySelector('.chat-model-option[aria-pressed="true"]')
          ?.textContent.trim() === 'Instant',
    );
  }
  assert.deepEqual(await page.evaluate(() => window.modelWrites), [
    'Thinking',
    'Instant',
    'Thinking',
    'Instant',
    'Thinking',
    'Instant',
  ]);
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

// The outer Node worker owns one browser slot. Run its isolated pages one at a time.
describe('ordinary Chat', { concurrency: 1 }, () => {
  for (const [name, run] of cases) it(name, run);
});
