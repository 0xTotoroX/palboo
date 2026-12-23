/* [INPUT]: Real side-chat controller, native adapter and composer helpers with a synthetic host runtime.
 * [OUTPUT]: Parent handoff guards, reply-only entries, empty composer action slot and disposal regressions.
 * [POS]: Isolated Chromium only; no real conversations, files, models or host processes are changed.
 * [PROTOCOL]: Keep tests/AGENTS.md in sync. */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { sideChatFixture, showSideReply } from './side-chat-fixture.mjs';
import { chromium } from 'playwright';

let browser;
before(async () => {
  browser = await chromium.launch({ headless: true });
});
after(async () => {
  await browser.close();
});

const fixture = (options) => sideChatFixture(browser, options);
const click = (page) => page.evaluate(() => void window.__palbooSideChat.bringToParent());
const settled = (page) => page.waitForFunction(() => !window.composerActionBusy());
const actions = (page) => page.evaluate(() => window.log.filter(([kind]) => kind !== 'dispose'));

test('title precedence, default labels, stored names and Unicode cap', async () => {
  const page = await fixture();
  try {
    assert.deepEqual(
      await page.evaluate(() => [
        window.side.sideChatTitle(' Actual tab ', 'question', 'stored'),
        window.side.sideChatTitle('侧边聊天 (2)', 'question', 'stored'),
        window.side.sideChatTitle('Side chat', 'question'),
        Array.from(window.side.sideChatTitle('', '🌿'.repeat(70))).length,
      ]),
      ['Actual tab', 'stored', 'question', 60],
    );
  } finally {
    await page.close();
  }
});

test('composer has no side-chat buttons or spacing; reply actions and optimizer remain after reinjection', async () => {
  const page = await fixture({ locale: 'en' });
  try {
    await showSideReply(page);
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
    const geometry = await page.evaluate(() => {
      document.querySelector('aside').style.width = '240px';
      window.__palbooSideChat.destroy();
      window.installOptimizer();
      const positions = () =>
        [window.promptButton, document.querySelector('[aria-label=Dictate]')].map((node) => {
          const r = node.getBoundingClientRect();
          return { x: r.x, y: r.y, width: r.width, height: r.height };
        });
      const before = positions();
      // Simulate an orphaned legacy input control before updating the runtime.
      const old = document.createElement('span');
      old.dataset.palbooSideChat = 'true';
      old.style.cssText = 'display:inline-flex;width:64px;height:32px';
      document.querySelector('aside .footer').prepend(old);
      window.setup();
      window.setup();
      window.__palbooSideChat.refresh();
      return { before, after: positions() };
    });
    assert.deepEqual(geometry.after, geometry.before);
    assert.equal(await page.locator('span[data-palboo-prompt]').count(), 1);
    assert.equal(await page.locator('[data-palboo-side-chat=true]').count(), 0);
    assert.equal(await page.locator('form [data-palboo-side-chat]').count(), 0);
    assert.equal(await page.locator('[data-palboo-side-chat=reply]').count(), 2);
    assert.equal(await page.locator('[data-palboo-outline-reply]').count(), 1);
    assert.equal(
      await page.getByRole('button', { name: 'Bring to original chat', exact: true }).count(),
      0,
    );
    for (const area of ['bottom-panel', 'right-panel']) {
      for (const hidden of [true, false, true]) {
        await page.evaluate(
          ({ area, hidden }) => {
            document.querySelector('aside').dataset.appShellFocusArea = area;
            document.querySelector('[role=tabpanel]').hidden = hidden;
            window.__palbooSideChat.refresh();
          },
          { area, hidden },
        );
        const expected = area === 'right-panel' && !hidden ? 2 : 0;
        const row = page.locator('aside .answer-actions [data-palboo-side-chat=reply]');
        assert.equal(await row.count(), expected, JSON.stringify({ area, hidden }));
        assert.equal(await page.locator('[data-palboo-side-chat]').count(), expected);
      }
    }
    assert.deepEqual(await actions(page), []);
  } finally {
    await page.close();
  }
});

test('a retained side chat reply row mounts after becoming visible without a subtree mutation', async () => {
  const page = await fixture();
  try {
    await showSideReply(page);
    await page.evaluate(() => {
      window.__palbooSideChat.destroy();
      document.querySelector('aside').style.display = 'none';
      window.setup();
    });
    assert.equal(await page.locator('[data-palboo-side-chat=true]').count(), 0);
    // Allow the hidden initial layout to settle; reveal changes only an ancestor's style.
    await page.waitForTimeout(120);
    await page.evaluate(() => {
      document.querySelector('aside').style.display = '';
    });
    await page
      .getByRole('button', { name: '带回原主聊天（截至此处）', exact: true })
      .waitFor({ timeout: 2000 });
    await page.evaluate(() => {
      document.querySelector('aside').dataset.appShellActivePage = 'false';
    });
    await page.waitForFunction(() => !document.querySelector('[data-palboo-side-chat=reply]'));
    await page.evaluate(() => {
      document.querySelector('aside').dataset.appShellActivePage = 'true';
    });
    await page.getByRole('button', { name: '带回原主聊天（截至此处）', exact: true }).waitFor();
  } finally {
    await page.close();
  }
});

test('streamed main text never refreshes Side Chat; late panel and native controls do', async () => {
  const page = await fixture();
  try {
    await page.evaluate(() => {
      window.__palbooSideChat.destroy();
      window.detachedSide = document.querySelector('aside');
      detachedSide.remove();
      window.targetReads = 0;
      window.side.installSideChatSwitcher({
        getTarget: () => {
          window.targetReads++;
          return window.side.sideChatTarget();
        },
      });
    });
    const stream = () =>
      page.evaluate(async () => {
        const line = document.createElement('p');
        document.querySelector('main').append(line);
        for (let i = 0; i < 12; i++) {
          line.textContent += ' text';
          line.append(document.createElement('em'));
          await new Promise((resolve) => setTimeout(resolve, 12));
        }
        await new Promise((resolve) => setTimeout(resolve, 120));
      });
    await stream();
    assert.equal(await page.evaluate(() => targetReads), 1, 'only the install read');
    const replacement = await page.evaluate(async () => {
      const thread = document.querySelector('main .thread-scroll-container');
      let perTurnReads = 0;
      const turns = () =>
        Array.from({ length: 16 }, () => {
          const turn = document.createElement('article');
          turn.append(document.createElement('p'));
          const query = turn.querySelector;
          turn.querySelector = function (selector) {
            if (selector.includes('sidechat:')) perTurnReads++;
            return query.call(this, selector);
          };
          return turn;
        });
      thread.replaceChildren(...turns());
      await Promise.resolve();
      const before = perTurnReads;
      thread.replaceChildren(...turns());
      await Promise.resolve();
      return perTurnReads - before;
    });
    assert.equal(replacement, 0, 'a plain transcript replacement does not inspect each turn');
    assert.equal(await page.evaluate(() => targetReads), 1);
    await page.evaluate(() => {
      const thread = document.querySelector('main .thread-scroll-container');
      thread.replaceChildren(document.createElement('article'), detachedSide);
    });
    await page.waitForFunction(() => targetReads > 1);
    await page.evaluate(() => {
      const panel = document.querySelector('[role=tabpanel]');
      panel.insertAdjacentHTML(
        'afterbegin',
        '<div data-content-search-turn-key="one"><div class="group"><h4 class="sr-only">Assistant</h4><p>Answer</p><footer></footer></div></div>',
      );
    });
    await page.waitForTimeout(160);
    assert.equal(await page.locator('[data-palboo-side-chat=reply]').count(), 0);
    await page.evaluate(() => {
      document.querySelector('footer').innerHTML =
        '<button aria-label="复制"></button><button aria-label="反馈"></button><button aria-label="朗读"></button>';
    });
    await page.getByRole('button', { name: '带回原主聊天（截至此处）' }).waitFor();
    await page.evaluate(() =>
      document.querySelector('[aria-label=Dictate]').setAttribute('aria-label', 'Stop'),
    );
    await page.waitForFunction(
      () => document.querySelectorAll('[data-palboo-side-chat=reply]:disabled').length === 2,
    );
    await page.evaluate(() => (document.querySelector('[role=tabpanel]').dataset.tabId = 'files'));
    await page.waitForFunction(() => !document.querySelector('[data-palboo-side-chat=reply]'));
    const before = await page.evaluate(() => targetReads);
    await stream();
    assert.equal(await page.evaluate(() => targetReads), before);
  } finally {
    await page.close();
  }
});

test('continuous mutations in another chat cannot starve side-chat mounting', async () => {
  const page = await fixture();
  try {
    await showSideReply(page);
    await page.evaluate(() => {
      window.__palbooSideChat.destroy();
      document.querySelector('aside').hidden = true;
      window.setup();
      const noise = document.createElement('span');
      document.querySelector('main').append(noise);
      window.noiseTimer = setInterval(() => noise.replaceChildren(document.createElement('i')), 20);
    });
    await page.waitForTimeout(120);
    await page.evaluate(() => {
      document.querySelector('aside').hidden = false;
    });
    await page
      .getByRole('button', { name: '带回原主聊天（截至此处）', exact: true })
      .waitFor({ timeout: 1500 });
  } finally {
    await page.evaluate(() => clearInterval(window.noiseTimer));
    await page.close();
  }
});

test('streaming, IME, backend busy, ephemeral and unknown execution never close the source', async () => {
  const page = await fixture();
  try {
    await showSideReply(page);
    await page.evaluate(() => {
      document.querySelector('[aria-label=Dictate]').setAttribute('aria-label', 'Stop');
      window.__palbooSideChat.refresh();
    });
    assert.equal(
      (await page.locator('[data-palboo-side-chat=reply]:disabled').count()) === 2,
      true,
    );
    await click(page);
    assert.deepEqual(await actions(page), []);
    await page.evaluate(() => {
      document.querySelector('[aria-label=Stop]').setAttribute('aria-label', 'Dictate');
      document
        .querySelector('aside .ProseMirror')
        .dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    });
    assert.equal(
      (await page.locator('[data-palboo-side-chat=reply]:disabled').count()) === 2,
      true,
    );
    await page.evaluate(() => {
      document
        .querySelector('aside .ProseMirror')
        .dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
      window.execution.inProgress = true;
    });
    await click(page);
    await settled(page);
    assert.deepEqual(await actions(page), []);
    await page.evaluate(() => {
      window.execution.inProgress = false;
      window.meta.ephemeral = true;
    });
    await click(page);
    await settled(page);
    assert.deepEqual(await actions(page), []);
    await page.evaluate(() => {
      window.meta.ephemeral = false;
      window.execution = {};
    });
    await click(page);
    await settled(page);
    assert.deepEqual(await actions(page), []);
    assert.equal(await page.locator('[role=tabpanel]').count(), 1);
  } finally {
    await page.close();
  }
});

test('unknown host, account changes, rich source draft and attachments fail without closing or writing', async () => {
  for (const change of ['unknown', 'account', 'rich', 'attachment']) {
    const page = await fixture({ cloud: true });
    try {
      await page.evaluate((change) => {
        if (change === 'unknown') delete window.runtime.c.XXJV;
        if (change === 'account') window.account = 'other';
        if (change === 'rich')
          document.querySelector('aside .ProseMirror').innerHTML =
            '<span contenteditable="false">reference</span>';
        if (change === 'attachment')
          document
            .querySelector('aside form')
            .insertAdjacentHTML('beforeend', '<div data-attachment-id="file-1"></div>');
      }, change);
      await click(page);
      await settled(page);
      assert.deepEqual(await actions(page), []);
      assert.equal(await page.locator('[role=tabpanel]').count(), 1);
    } finally {
      await page.close();
    }
  }
});

test('native scope follows committed alternate and rejects detached ancestry', async () => {
  const page = await fixture();
  try {
    assert.deepEqual(
      await page.evaluate(() => {
        const element = document.querySelector('main .ProseMirror');
        const old = element.parentElement.__reactFiber$test,
          root = old.return;
        const alternate = {
          ...old,
          memoizedState: {
            memoizedState: {
              current: {
                ...window.native.nativeScope(element),
                value: { conversationId: 'new', routeKind: 'local-thread' },
              },
            },
          },
        };
        old.alternate = alternate;
        root.child = alternate;
        let top = root;
        for (let i = 0; i < 320; i++) {
          const parent = { child: top };
          top.return = parent;
          top = parent;
        }
        top.stateNode = { current: top };
        const id = window.native.nativeScope(element)?.value.conversationId;
        root.child = null;
        return [id, window.native.nativeScope(element)];
      }),
      ['new', null],
    );
  } finally {
    await page.close();
  }
});

const mainText = (page) =>
  page.evaluate(() => window.rawComposerText(document.querySelector('main .ProseMirror')));
const parentCards = (page) =>
  page.evaluate(() => window.cards.map(({ file }) => window.cardFiles[file.path]));
const noMigration = async (page) => {
  assert.equal(
    (await actions(page)).some(([kind]) =>
      ['thread/start', 'thread/name/set', 'close', 'navigate', 'new-cloud', 'send'].includes(kind),
    ),
    false,
  );
  assert.equal(await page.evaluate(() => window.parentScope.conversationId), 'parent');
  assert.equal(await page.evaluate(() => window.meta.sideConversation), true);
  assert.equal(await page.locator('[role=tabpanel]').count(), 1);
};

test('local handoff puts full paginated questions, answers and exact side draft in one card, never sends', async () => {
  const pages = Array.from({ length: 3 }, (_, i) => ({
    data: [
      {
        id: `turn-${i}`,
        itemsView: 'full',
        items: [
          { type: 'userMessage', content: [{ type: 'text', text: `question ${i}` }] },
          { type: 'agentMessage', text: `answer ${i}` },
          { type: 'commandExecution', aggregatedOutput: 'tool output must not become an answer' },
        ],
      },
    ],
    nextCursor: i === 2 ? null : String(i + 1),
  }));
  const page = await fixture({ pages });
  try {
    await click(page);
    await settled(page);
    const [text] = await parentCards(page);
    assert.equal(await mainText(page), 'parent draft');
    assert.ok(text.endsWith('  unsent\n\nkeep $1 & <text>\n'));
    for (let i = 0; i < 3; i++) {
      assert.ok(text.includes(`question ${i}`));
      assert.ok(text.includes(`answer ${i}`));
    }
    assert.ok(text.indexOf('answer 0') < text.indexOf('question 1'));
    assert.ok(!text.includes('tool output must not'));
    assert.equal((await actions(page)).filter(([kind]) => kind === 'turns').length, 3);
    assert.equal(await page.locator('aside').isVisible(), false);
    assert.equal(await page.evaluate(() => window.__palbooSideChat.recovery()), null);
    await noMigration(page);
    assert.deepEqual(await page.evaluate(() => window.forkSource), {
      parentId: 'parent',
      turnId: 'turn-1',
    });
    // Reopen the retained side tab after editing the parent draft.
    await page.evaluate(() => {
      document.querySelector('aside').hidden = false;
      document.querySelector('main .ProseMirror').append('\nmore parent draft');
      window.__palbooSideChat.refresh();
    });
    const edited = await mainText(page);
    await click(page);
    await settled(page);
    assert.equal(await mainText(page), edited);
    assert.deepEqual(await parentCards(page), [text]);
  } finally {
    await page.close();
  }
});

test('cloud handoff adds one native quote to the original parent and preserves existing quotes and draft', async () => {
  const history = Array.from({ length: 90 }, (_, i) => ({
    role: i % 2 ? 'assistant' : 'user',
    content: [{ content_type: 'text', text: `message ${i} ${'long '.repeat(80)}` }],
  }));
  const page = await fixture({
    cloud: true,
    history,
    title: 'Research',
    draft: '\n  side blank lines\n\n',
  });
  try {
    const userQuote = { id: 'existing-quote', text: 'existing user selection' };
    await page.evaluate((quote) => window.quotes.set('parent', [quote]), userQuote);
    await click(page);
    await settled(page);
    const references = await page.evaluate(() => window.quotes.get('parent'));
    const text = references[1].text;
    assert.equal(references.length, 2);
    assert.deepEqual(references[0], userQuote);
    assert.equal(await mainText(page), 'parent draft');
    assert.ok(text.includes(history[0].content[0].text));
    assert.ok(text.includes(history.at(-1).content[0].text));
    assert.ok(text.endsWith('\n  side blank lines\n\n'));
    assert.deepEqual(await actions(page), [
      ['history', {}],
      ['hide', 'right'],
    ]);
    await noMigration(page);
    await page.evaluate(() => {
      document.querySelector('aside').hidden = false;
      window.__palbooSideChat.refresh();
    });
    await click(page);
    await settled(page);
    assert.deepEqual(await page.evaluate(() => window.quotes.get('parent')), references);
  } finally {
    await page.close();
  }
});

test('full-width side panel reveals the same parent without closing its tab or losing either draft', async () => {
  const page = await fixture();
  try {
    await page.evaluate(() => (document.querySelector('main').hidden = true));
    await click(page);
    await settled(page);
    assert.equal(await mainText(page), 'parent draft');
    assert.equal((await parentCards(page)).length, 1);
    assert.equal(await page.locator('main').isVisible(), true);
    assert.ok(
      await page.evaluate(() =>
        window.rawComposerText(document.querySelector('aside .ProseMirror')).startsWith('  unsent'),
      ),
    );
    await noMigration(page);
  } finally {
    await page.close();
  }
});

test('a Work account change during card preparation cannot attach the reference', async () => {
  const page = await fixture({ cloud: true });
  try {
    await page.evaluate(() => {
      const digest = crypto.subtle.digest.bind(crypto.subtle);
      crypto.subtle.digest = async (...args) => {
        await new Promise((resolve) => (window.resumeDigest = resolve));
        return digest(...args);
      };
    });
    await click(page);
    await page.waitForFunction(() => !!window.resumeDigest);
    await page.evaluate(() => {
      window.account = 'other-account';
      window.resumeDigest();
    });
    await settled(page);
    assert.equal(await mainText(page), 'parent draft');
    assert.equal(await page.evaluate(() => window.quotes.size), 0);
    assert.equal(await page.locator('aside').isVisible(), true);
    assert.equal(await page.getByRole('button', { name: '复制交接文本' }).count(), 1);
  } finally {
    await page.close();
  }
});

test('source edits, replaced tabs, parent navigation, disabling and destruction during reads cancel without a late write', async () => {
  for (const change of ['source', 'tab', 'parent', 'disabled', 'destroy']) {
    const page = await fixture();
    try {
      await page.evaluate(
        () => (window.hooks.history = () => new Promise((resolve) => (window.release = resolve))),
      );
      await click(page);
      await page.waitForFunction(() => !!window.release);
      await click(page);
      assert.equal((await actions(page)).filter(([kind]) => kind === 'turns').length, 1);
      await page.evaluate((change) => {
        if (change === 'source')
          document.querySelector('aside .ProseMirror').textContent = 'new source';
        if (change === 'tab') window.tab.contentInstance = Symbol();
        if (change === 'parent') window.parentScope.conversationId = 'another';
        if (change === 'disabled') {
          window.enabled = false;
          window.__palbooSideChat.refresh();
        }
        if (change === 'destroy') window.__palbooSideChat.destroy();
        window.release();
      }, change);
      await page.waitForFunction(() => !window.composerActionBusy());
      await page.waitForTimeout(100);
      assert.equal(await mainText(page), 'parent draft');
      assert.equal(
        (await actions(page)).some(([kind]) => kind === 'hide'),
        false,
      );
    } finally {
      await page.close();
    }
  }
});

test('latest parent edits are preserved; parent IME, streaming, rich text or wrong identity is never overwritten', async () => {
  for (const change of ['draft', 'ime', 'streaming', 'rich', 'wrong', 'account', 'focus-source']) {
    const page = await fixture();
    try {
      await page.evaluate(
        () => (window.hooks.history = () => new Promise((resolve) => (window.release = resolve))),
      );
      await click(page);
      await page.waitForFunction(() => !!window.release);
      await page.evaluate((change) => {
        const editor = document.querySelector('main .ProseMirror');
        if (change === 'draft') editor.textContent = 'newest parent draft\n\n';
        if (change === 'focus-source') {
          const source = document.querySelector('aside .ProseMirror');
          source.focus();
          editor.addEventListener('focus', () => (source.textContent = 'edit on focus'), {
            once: true,
          });
        }
        if (change === 'ime')
          editor.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
        if (change === 'streaming')
          editor
            .closest('form')
            .insertAdjacentHTML('beforeend', '<button aria-label="Stop"></button>');
        if (change === 'rich')
          editor.innerHTML = '<span contenteditable="false">reference</span>draft';
        if (change === 'wrong')
          window.attachScope(editor, {
            routeKind: 'local-thread',
            conversationId: 'other',
            hostId: 'local',
          });
        if (change === 'account')
          window.attachScope(editor, {
            routeKind: 'local-thread',
            conversationId: 'parent',
            hostId: 'remote',
          });
        window.release();
        window.hooks.history = null;
      }, change);
      if (change === 'wrong' || change === 'account') {
        await page.clock.install();
        await page.clock.runFor(30100);
      }
      await settled(page);
      const text = await mainText(page);
      if (change === 'draft') {
        assert.equal(text, 'newest parent draft\n\n');
        assert.equal((await parentCards(page)).length, 1);
      } else if (change === 'focus-source') {
        assert.equal(await page.locator('aside .ProseMirror').textContent(), 'edit on focus');
        assert.equal(text, 'parent draft');
      } else {
        assert.equal(text, change === 'rich' ? 'referencedraft' : 'parent draft');
        assert.equal((await parentCards(page)).length, change === 'rich' ? 1 : 0);
      }
    } finally {
      await page.close();
    }
  }
});

test('malformed, repeating, incomplete or oversized history fails without truncating or hiding the source', async () => {
  for (const mode of ['cursor', 'partial', 'malformed', 'oversized', 'empty', 'error']) {
    const page = await fixture({ draft: mode === 'empty' ? '' : 'draft' });
    try {
      await page.evaluate((mode) => {
        if (mode === 'cursor') window.pages = [{ data: [], nextCursor: '0' }];
        if (mode === 'partial') window.pages[0].data[0].itemsView = 'summary';
        if (mode === 'malformed') window.pages[0].data[0].items[1].text = null;
        if (mode === 'oversized') window.pages[0].data[0].items[1].text = 'x'.repeat(2000001);
        if (mode === 'empty') window.pages = [{ data: [], nextCursor: null }];
        if (mode === 'error')
          window.hooks.history = () => {
            throw Error('read failed');
          };
      }, mode);
      await click(page);
      await settled(page);
      assert.equal(await mainText(page), 'parent draft');
      assert.equal(await page.locator('aside').isVisible(), true);
      assert.equal(await page.evaluate(() => window.outstandingReads), 0);
      if (mode === 'oversized')
        assert.match(await page.locator('[role=alert]').innerText(), /过长/);
      assert.equal(await page.evaluate(() => window.composerActionBusy()), false);
    } finally {
      await page.close();
    }
  }
});

test('optimizer cancel/restore and handoff share an immediate lock; late optimization cannot unlock or overwrite a handoff', async () => {
  const page = await fixture();
  try {
    await showSideReply(page);
    await page.evaluate(() => {
      window.installOptimizer();
      window.promptButton.click();
    });
    await page.waitForFunction(() => !!window.resolvePrompt);
    assert.equal(
      (await page.locator('[data-palboo-side-chat=reply]:disabled').count()) === 2,
      true,
    );
    assert.equal(await page.evaluate(() => window.promptButton.disabled), false); // cancel remains usable
    await click(page);
    assert.equal(
      (await actions(page)).some(([kind]) => kind === 'turns'),
      false,
    );
    await page.evaluate(() => {
      window.promptButton.click();
      window.hooks.history = () => new Promise((resolve) => (window.release = resolve));
      void window.__palbooSideChat.bringToParent();
    });
    await page.waitForFunction(() => !!window.release);
    assert.equal(await page.evaluate(() => window.promptButton.disabled), true);
    await page.evaluate(() => {
      window.resolvePrompt({ prompt: 'late replacement' });
      window.promptButton.click();
    });
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(() => window.composerActionBusy()), true);
    assert.equal(await page.evaluate(() => window.promptButton.disabled), true);
    await page.evaluate(() => {
      window.hooks.history = null;
      window.release();
    });
    await settled(page);
    assert.match((await parentCards(page))[0], /unsent/);
    assert.equal(await mainText(page), 'parent draft');
    assert.equal((await actions(page)).filter(([kind]) => kind === 'optimize').length, 1);
    assert.equal(await page.evaluate(() => window.composerActionBusy()), false);
  } finally {
    await page.close();
  }
});

test('restore stays in the composer while side-chat actions stay in the reply row; reinjection releases pending locks', async () => {
  const page = await fixture();
  try {
    await showSideReply(page);
    await page.evaluate(() => {
      window.installOptimizer();
      window.promptButton.click();
      window.resolvePrompt({ prompt: 'optimized text' });
    });
    await page.waitForFunction(
      () => window.promptButton.getAttribute('aria-label') === '恢复原提示词',
    );
    const controls = await page.evaluate(() => ({
      icons: [
        document.querySelector('[data-palboo-side-chat=reply] svg').dataset.icon,
        window.promptButton.querySelector('svg').dataset.icon,
      ],
      replyOutsideComposer: !document
        .querySelector('[data-palboo-side-chat=reply]')
        .closest('form'),
      optimizerInComposer: !!document.querySelector('[data-palboo-prompt]').closest('form'),
      composerSideActions: document.querySelectorAll('form [data-palboo-side-chat]').length,
    }));
    assert.deepEqual(controls, {
      icons: ['side-chat-handoff', 'return'],
      replyOutsideComposer: true,
      optimizerInComposer: true,
      composerSideActions: 0,
    });
    await page.evaluate(() => {
      window.hooks.history = () => new Promise((resolve) => (window.release = resolve));
      void window.__palbooSideChat.bringToParent();
    });
    await page.waitForFunction(() => !!window.release);
    assert.equal(await page.evaluate(() => window.promptButton.disabled), true);
    await page.evaluate(() => {
      window.setup();
      window.promptButton.click();
      window.release();
    });
    await page.waitForFunction(() => !window.composerActionBusy());
    assert.equal(
      await page.evaluate(() =>
        window.rawComposerText(document.querySelector('aside .ProseMirror')),
      ),
      '  unsent\n\nkeep $1 & <text>\n',
    );
    assert.equal(await mainText(page), 'parent draft');
    await page.evaluate(() => {
      window.promptButton.click();
      window.prompt.destroy();
    });
    assert.equal(await page.evaluate(() => window.composerActionBusy()), false);
  } finally {
    await page.close();
  }
});

test('failed parent writes retain a copyable snapshot across reinjection without touching the side draft', async () => {
  const page = await fixture();
  try {
    await page.evaluate(() => {
      window.hooks.attachCard = () => {
        throw Error('attachment registration unconfirmed');
      };
    });
    await click(page);
    await settled(page);
    const recovery = await page.evaluate(() => window.__palbooSideChat.recovery());
    assert.ok(recovery.text.includes('first local answer'));
    const card = page.locator('body > .palboo-feedback-center > .palboo-feedback');
    await card.getByRole('alert').filter({ hasText: '核对原主聊天的草稿和附件' }).waitFor();
    assert.equal(await card.locator('.palboo-feedback-dismiss').count(), 0);
    assert.equal(await card.getByRole('button', { name: '重试交接' }).count(), 0);
    await page.evaluate(() => {
      window.setup();
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          async writeText(text) {
            if (!window.copyAttempted) {
              window.copyAttempted = true;
              throw Error('fixture clipboard failure');
            }
            window.copied = text;
          },
        },
      });
    });
    await page.getByRole('alert').filter({ hasText: '核对原主聊天的草稿和附件' }).waitFor();
    const copy = page.getByRole('button', { name: '复制交接文本' });
    await copy.click();
    await page.getByRole('alert').filter({ hasText: '请再点「复制交接文本」' }).waitFor();
    await copy.click();
    assert.equal(await page.evaluate(() => window.copied), recovery.text);
    assert.equal(await mainText(page), 'parent draft');
    assert.equal(await page.locator('aside').isVisible(), true);
    assert.equal(await page.evaluate(() => window.__palbooSideChat.recovery()), null);
    assert.equal(await page.locator('[data-palboo-side-chat=status]:visible').count(), 0);
  } finally {
    await page.close();
  }
});

test('cloud server/client aliases resolve the original parent, while reparented tabs fail closed', async () => {
  for (const valid of [true, false]) {
    const page = await fixture({ cloud: true });
    try {
      await page.evaluate((valid) => {
        delete window.runtime.c.LVH0;
        window.runtime.c.Ow2S = { exports: { Qc: 'quotes' } };
        window.tab.props.content.sideChat.parentConversationId = valid
          ? 'server-parent'
          : 'unrelated';
        window.runtime.c.aFoA = {
          exports: { kc: (_get, id) => (id === 'parent' ? 'server-parent' : id) },
        };
      }, valid);
      await click(page);
      await settled(page);
      assert.equal(await mainText(page), 'parent draft');
      if (valid) {
        const quotes = await page.evaluate(() => window.quotes.get('parent'));
        assert.match(quotes[0].text, /first cloud answer/);
      } else {
        assert.equal(await page.evaluate(() => window.quotes.size), 0);
        assert.deepEqual(await actions(page), []);
      }
    } finally {
      await page.close();
    }
  }
});
