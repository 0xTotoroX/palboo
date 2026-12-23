/* [INPUT]: Real side-chat modules and isolated synthetic native history/routing.
 * [OUTPUT]: Whole-chat promotion and per-answer cutoff/draft/identity/geometry regressions, including compact host exports and cloned actions.
 * [POS]: No real user conversations, model calls or messages are sent.
 * [PROTOCOL]: Keep tests/AGENTS.md in sync. */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { sideChatFixture } from './side-chat-fixture.mjs';

let browser;
before(async () => {
  browser = await chromium.launch({ headless: true });
});
after(async () => {
  await browser.close();
});
const fixture = (options) => sideChatFixture(browser, options);
const settle = (page) => page.waitForFunction(() => !window.composerActionBusy());
const result = (page) =>
  page.evaluate(() => ({
    text: window.rawComposerText(document.querySelector('main .ProseMirror')),
    log: window.log.filter(([kind]) => kind !== 'dispose'),
    source: window.rawComposerText(document.querySelector('aside .ProseMirror')),
    status: document.querySelector('[data-palboo-side-chat=status]')?.textContent || '',
    recovery: !!window.__palbooSideChat.recovery(),
    side: window.meta.sideConversation,
    title: window.meta.title,
    fork: window.forkSource,
    independent: window.newMeta,
    quote: window.quotes
      .get('new-cloud-id')
      ?.find((q) => q.id === 'palboo-side-transcript/new-cloud-id')?.text,
    parentQuote: window.quotes.get('parent')?.find((q) => q.id.startsWith('palboo-side-handoff/'))
      ?.text,
    cards: window.cards.map((card) => window.cardFiles[card.file.path]),
  }));
const noSend = (r) =>
  assert.equal(
    r.log.some(([kind]) => kind === 'send' || kind === 'optimize'),
    false,
  );

async function replies(page, keys = ['b-selected']) {
  await page.evaluate((keys) => {
    const texts = [
      ['z-first', 'opening question', 'opening answer'],
      ['b-selected', 'selected question', 'Repeated answer'],
      ['a-latest', 'excluded question', 'Repeated answer'],
    ];
    window.pages = [
      {
        data: texts.map(([id, q, a]) => ({
          id,
          itemsView: 'full',
          status: 'completed',
          items: [
            { type: 'userMessage', content: [{ type: 'text', text: q }] },
            { type: 'agentMessage', text: a },
          ],
        })),
        nextCursor: null,
      },
    ];
    window.cloudTurns = texts.map(([id, q, a]) => ({
      id,
      turn: {
        items: [
          { type: 'user-message', message: q, attachments: [], images: [] },
          { type: 'assistant-message', messageId: `answer-${id}`, content: a, completed: true },
        ],
      },
    }));
    const panel = document.querySelector('[role=tabpanel]');
    for (const key of keys) {
      const turn = document.createElement('div');
      turn.className = 'contents';
      turn.dataset.contentSearchTurnKey = key;
      turn.innerHTML =
        '<div class="group"><h4 class="sr-only" data-conversation-role="assistant">Assistant</h4><p>Repeated answer</p><div class="answer-actions" style="display:flex;gap:4px"><button class="native-reply" aria-label="Copy"></button><button class="native-reply" aria-label="Read aloud"></button><button class="native-reply" aria-label="Like"></button><button data-palboo-outline-reply="outline" aria-label="Outline"></button></div></div>';
      panel.prepend(turn);
    }
    window.__palbooSideChat.refresh();
  }, keys);
}
const clickReply = (page, mode) =>
  page.locator(`[data-palboo-side-chat=reply][data-side-action=${mode}]`).first().click();

test('each side-chat switch blocks new actions and preserves an operation already in flight', async () => {
  const actions = [
    { mode: 'parent', field: 'sideChatHandoffEnabled', command: 'bringToParent' },
    { mode: 'independent', field: 'sideChatIndependentEnabled', command: 'makeIndependent' },
  ];
  for (const off of actions) {
    const on = actions.find(({ mode }) => mode !== off.mode);
    const page = await fixture({ pastedCards: true });
    try {
      await replies(page);
      const row = page.locator('.answer-actions');
      const offButton = row.locator(`[data-side-action=${off.mode}]`);
      const onButton = row.locator(`[data-side-action=${on.mode}]`);
      const staleButton = await offButton.elementHandle();
      await page.evaluate((field) => window.setSideChatSettings({ [field]: false }), off.field);
      assert.equal(await offButton.count(), 0);
      assert.equal(await onButton.isEnabled(), true);
      assert.equal(await row.getByRole('button', { name: 'Outline' }).count(), 1);
      await staleButton.evaluate((button) => button.click());
      await page.evaluate((command) => window.__palbooSideChat[command](), off.command);
      assert.deepEqual((await result(page)).log, []);

      await page.evaluate(() => {
        window.hooks.history = () =>
          new Promise((resolve) => {
            delete window.hooks.history;
            window.resumeSideHistory = resolve;
          });
      });
      await onButton.click();
      await page.waitForFunction(() => !!window.resumeSideHistory);
      assert.equal((await result(page)).status, '');
      await page.evaluate((field) => window.setSideChatSettings({ [field]: false }), on.field);
      assert.equal(await row.locator('[data-side-action]').count(), 0);
      assert.equal(await page.evaluate(() => window.composerActionBusy()), true);
      await page.evaluate(() => window.resumeSideHistory());
      await settle(page);
      const r = await result(page);
      if (on.mode === 'parent') {
        assert.equal(r.cards.length, 1);
        assert.equal(r.text, 'parent draft');
      } else {
        assert.equal(r.independent?.id, 'independent-a');
        assert.ok(
          r.log.some(([kind, path]) => kind === 'navigate' && path === '/local/independent-a'),
        );
      }
      assert.equal(r.recovery, false);
      assert.equal(r.status, '');
      noSend(r);
    } finally {
      await page.close();
    }
  }
});

test('side-chat recovery remains available with both switches off', async () => {
  const page = await fixture({ pastedCards: true });
  try {
    await replies(page);
    await page.evaluate(() => {
      window.hooks.createAttachment = () => {
        throw Error('fixture attachment failure');
      };
    });
    await clickReply(page, 'parent');
    await settle(page);
    assert.equal((await result(page)).recovery, true);
    await page.evaluate(() =>
      window.setSideChatSettings({
        sideChatHandoffEnabled: false,
        sideChatIndependentEnabled: false,
      }),
    );
    assert.equal(await page.locator('[data-side-action]').count(), 0);
    await page.getByRole('button', { name: /^(复制保留的草稿|复制交接文本)$/ }).waitFor();
    await page.getByRole('button', { name: '放弃恢复副本' }).click();
    assert.equal((await result(page)).recovery, false);
    assert.equal((await result(page)).text, 'parent draft');
    await page.evaluate(() => window.setSideChatSettings({ sideChatHandoffEnabled: true }));
    assert.equal(await page.locator('[data-side-action=parent]').isEnabled(), true);
    assert.equal(await page.locator('[data-side-action=independent]').count(), 0);
  } finally {
    await page.close();
  }
});

test('whole local promotion opens an ordinary chat in the same project with visible turns, model context and exact draft', async () => {
  const page = await fixture({
    pastedCards: true,
    currentAttachment: true,
    staleSource: true,
    draft: '  local draft\n\n',
    destinationDraft: 'target saved draft',
  });
  try {
    await page.evaluate(() => void window.__palbooSideChat.makeIndependent());
    await settle(page);
    const r = await result(page);
    assert.equal(r.text, 'target saved draft\n\n  local draft\n\n');
    assert.equal(r.side, true);
    assert.equal(r.title, null);
    assert.deepEqual(r.fork, { parentId: 'parent', turnId: 'turn-1' });
    assert.equal(r.independent.title, 'first local question');
    assert.equal(r.independent.sideConversation, false);
    assert.deepEqual(r.log.find(([k]) => k === 'thread/start')[1], {
      cwd: '/fixture/project',
      projectId: 'project-a',
      ephemeral: false,
      historyMode: 'paginated',
      threadSource: 'user',
    });
    assert.equal(r.log.find(([k]) => k === 'navigate')[1], '/local/independent-a');
    assert.equal(r.cards.length, 0);
    const context = r.log.find(([k]) => k === 'thread/inject_items')[1].items[0].content[0].text;
    assert.ok(context.includes('first local answer'));
    assert.ok(!context.includes('local draft'));
    await page.locator('main .thread-scroll-container [data-speaker=assistant]').waitFor();
    assert.equal(r.source, '  local draft\n\n');
    assert.equal(r.recovery, false);
    noSend(r);
  } finally {
    await page.close();
  }
});

test('whole cloud promotion displays transcript rows and transfers only the unsent draft', async () => {
  const page = await fixture({ cloud: true, destinationDraft: 'existing new draft' });
  try {
    await page.evaluate(() => void window.__palbooSideChat.makeIndependent());
    await settle(page);
    const r = await result(page);
    assert.ok(r.text.startsWith('existing new draft\n\n'));
    assert.ok(r.quote.includes('first cloud answer'));
    assert.ok(!r.text.includes('first cloud answer'));
    assert.deepEqual(await page.locator('main [data-speaker]').allTextContents(), [
      'first cloud question',
      'first cloud answer',
    ]);
    assert.ok(r.text.endsWith('  unsent\n\nkeep $1 & <text>\n'));
    assert.deepEqual(r.log.find(([k]) => k === 'new-cloud').slice(1), [
      'new-cloud-id',
      { hideFromHistory: false, isDoNotRemember: false },
    ]);
    assert.equal(r.log.find(([k]) => k === 'navigate')[1], '/c/new-cloud-id');
    noSend(r);
  } finally {
    await page.close();
  }
});

test('an ambiguous parent editor stops independent promotion before renaming or closing the side tab', async () => {
  const page = await fixture();
  try {
    await page.evaluate(() => {
      const extra = document.querySelector('main form').cloneNode(true);
      document.querySelector('main').append(extra);
      void window.__palbooSideChat.makeIndependent();
    });
    await settle(page);
    const r = await result(page);
    assert.equal(r.text, 'parent draft');
    assert.equal(r.side, true);
    assert.equal(
      r.log.some(([kind]) => ['thread/start', 'close', 'navigate'].includes(kind)),
      false,
    );
    assert.ok(r.status.includes('确认原主聊天的输入框可用'));
  } finally {
    await page.close();
  }
});

test('cloud history refuses incomplete answers or ambiguous branch keys before creating a new chat', async () => {
  for (const duplicate of [false, true]) {
    const page = await fixture({ cloud: true });
    try {
      await replies(page);
      await page.evaluate((duplicate) => {
        if (duplicate) window.cloudTurns.push(window.cloudTurns[0]);
        else window.cloudTurns[1].turn.items[1].completed = false;
      }, duplicate);
      await clickReply(page, 'independent');
      await settle(page);
      const r = await result(page);
      assert.equal(r.text, 'parent draft');
      assert.equal(
        r.log.some(([kind]) => ['new-cloud', 'close', 'navigate'].includes(kind)),
        false,
      );
      assert.ok(r.status.includes('从已完成的回答重新交接'));
    } finally {
      await page.close();
    }
  }
});

for (const { cloud, unifiedPanels, dedicatedPanel } of [
  { cloud: false, dedicatedPanel: true },
  { cloud: true, dedicatedPanel: true },
  { cloud: false, unifiedPanels: false },
  { cloud: true, unifiedPanels: false },
  { cloud: false, unifiedPanels: true },
  { cloud: true, unifiedPanels: true },
])
  for (const mode of ['parent', 'independent']) {
    test(`${dedicatedPanel ? 'dedicated' : unifiedPanels ? 'unified' : 'split'} panel ${cloud ? 'cloud' : 'local'} ${mode} cutoff includes offscreen prefix, excludes later turns and current draft`, async () => {
      const page = await fixture({
        cloud,
        unifiedPanels,
        dedicatedPanel,
        currentAttachment: true,
        draft: 'EXCLUDED SIDE DRAFT',
        destinationDraft: cloud ? 'new saved draft' : '',
      });
      try {
        await replies(page);
        // Host redraws can clone the visible buttons without their listeners.
        await page.evaluate(() => {
          const turn = document.querySelector(
            '[role=tabpanel] [data-content-search-turn-key="b-selected"]',
          );
          turn.replaceWith(turn.cloneNode(true));
          window.__palbooSideChat.refresh();
        });
        // The host's internal boundary is a raw model item, outside the rendered question/answer API.
        if (mode === 'independent' && !cloud)
          await page.evaluate(() =>
            window.pages[0].data[0].items.unshift({
              type: 'message',
              role: 'user',
              content: [
                {
                  type: 'input_text',
                  text: 'Side conversation boundary. Sub-agents are off-limits.',
                },
              ],
            }),
          );
        await clickReply(page, mode);
        await settle(page);
        const r = await result(page);
        assert.equal(await page.evaluate(() => window.outstandingReads), 0);
        assert.equal(r.source, 'EXCLUDED SIDE DRAFT');
        assert.equal(
          r.log.some(([k]) => ['close', 'reload'].includes(k)),
          false,
        );
        assert.equal(r.recovery, false);
        if (mode === 'independent') {
          assert.equal(
            r.log.find(([k]) => k === 'navigate')[1],
            cloud ? '/c/new-cloud-id' : '/local/independent-a',
          );
          assert.equal(r.text, cloud ? 'new saved draft' : '');
          assert.equal(r.side, true);
          assert.equal(r.title, null);
          assert.equal(r.cards.length, 0);
          const context = cloud
            ? r.quote
            : r.log.find(([k]) => k === 'thread/inject_items')[1].items[0].content[0].text;
          const messages = page.locator('main .thread-scroll-container [data-speaker]');
          await messages.first().waitFor();
          assert.deepEqual(await messages.allTextContents(), [
            'opening question',
            'opening answer',
            'selected question',
            'Repeated answer',
          ]);
          assert.ok(context.includes('opening question'));
          assert.ok(context.includes('selected question'));
          assert.equal((context.match(/Repeated answer/g) || []).length, 1);
          assert.ok(!context.includes('excluded question'));
          assert.ok(!context.includes('EXCLUDED SIDE DRAFT'));
          assert.ok(!context.includes('Side conversation boundary.'));
          if (!cloud) assert.deepEqual(r.independent.turns, []);
        } else {
          assert.equal(r.text, 'parent draft');
          const context = cloud ? r.parentQuote : r.cards[0];
          assert.ok(context.includes('opening question'));
          assert.ok(context.includes('opening answer'));
          assert.ok(context.includes('selected question'));
          assert.equal((context.match(/Repeated answer/g) || []).length, 1);
          assert.equal(context.includes('excluded question'), false);
          assert.equal(context.includes('EXCLUDED SIDE DRAFT'), false);
          assert.equal(context.includes('侧聊未发送草稿：'), false);
        }
        noSend(r);
      } finally {
        await page.close();
      }
    });
  }

// ChatGPT 26.1212.21740 shortened the right-panel and composer exports together.
async function compactLocalPanel(page, change) {
  await page.evaluate((change) => {
    const { XXJV, ZU27, V3rO, Sd8U, I1cu } = window.runtime.c;
    const hide = XXJV.exports.W3;
    XXJV.exports = { W: (scope) => hide(scope, 'right') };
    ZU27.exports = { I: ZU27.exports.It };
    V3rO.exports = { z: V3rO.exports.zd };
    Sd8U.exports = { P: Sd8U.exports.PR };
    const { VH: V, kV: T, YH: Y, TQ: p, Rh: I2 } = I1cu.exports;
    I1cu.exports = { V, T, Y, p, I2 };
    if (change === 'host') V3rO.exports.z = () => 'remote';
    if (change === 'inactive') window.activeTab = { ...window.tab, contentInstance: Symbol() };
    if (change === 'mixed') I1cu.exports = { V, T, Y, p, Rh: I2 };
    if (change === 'submitting') window.cardSubmitting = true;
    if (change === 'generation') window.hooks.createAttachment = () => window.cardGeneration++;
    if (change === 'full-width') document.querySelector('main').hidden = true;
  }, change);
}

test('compact local panel brings back only the selected prefix and preserves both drafts', async () => {
  for (const change of [
    'visible',
    'full-width',
    'host',
    'inactive',
    'mixed',
    'submitting',
    'generation',
  ]) {
    const page = await fixture({ dedicatedPanel: true, draft: 'side draft' });
    try {
      await replies(page);
      await compactLocalPanel(page, change);
      await clickReply(page, 'parent');
      await settle(page);
      const r = await result(page);
      assert.equal(r.text, 'parent draft');
      assert.equal(r.source, 'side draft');
      assert.equal(await page.evaluate(() => window.outstandingReads), 0);
      noSend(r);
      if (change === 'visible' || change === 'full-width') {
        assert.equal(r.cards.length, 1, r.status || change);
        assert.match(r.cards[0], /opening question[\s\S]*selected question[\s\S]*Repeated answer/);
        assert.doesNotMatch(r.cards[0], /excluded question|side draft/);
        assert.equal(await page.locator('aside').isVisible(), false);
        assert.equal(r.recovery, false);
      } else {
        assert.deepEqual(r.cards, [], change);
        if (change === 'generation') {
          const created = r.log.find(([k]) => k === 'create-card-file');
          assert.ok(
            created && r.log.some(([k, path]) => k === 'remove-card-file' && path === created[1]),
          );
          assert.deepEqual(await page.evaluate(() => window.cardFiles), {});
        } else {
          assert.ok(!r.log.some(([k]) => k === 'create-card-file'), change);
        }
        assert.equal(r.recovery, !['host', 'inactive'].includes(change), change);
      }
    } finally {
      await page.close();
    }
  }
});

test('dedicated panel rejects wrong ownership, inactive tabs, foreign hosts and missing navigation before writing', async () => {
  for (const change of ['panel', 'inactive', 'moved', 'route', 'host', 'no-handler']) {
    const page = await fixture({ dedicatedPanel: true });
    try {
      await replies(page);
      await page.evaluate((change) => {
        const modules = window.runtime.c;
        if (change === 'panel') modules.ZU27.exports.It.panelId = 'bottom';
        if (change === 'inactive') window.activeTab = { ...window.tab, contentInstance: Symbol() };
        if (change === 'moved')
          window.hooks.history = () => {
            document.querySelector('[role=tabpanel]').dataset.appShellTabPanelController = 'bottom';
          };
        if (change === 'route') window.parentScope.pathname = '/local/other';
        if (change === 'host') modules.V3rO.exports.zd = () => 'remote';
        if (change === 'no-handler') modules.TL6G.exports.O1.handlers['navigate-to-route'].clear();
      }, change);
      await clickReply(page, change === 'moved' ? 'parent' : 'independent');
      await settle(page);
      const r = await result(page);
      assert.equal(r.text, 'parent draft');
      assert.equal(r.independent, null);
      assert.deepEqual(r.cards, []);
      assert.equal(await page.evaluate(() => window.outstandingReads), 0);
      assert.ok(r.status.includes(change === 'moved' ? '从已完成的回答重新交接' : '当前 ChatGPT'));
      assert.ok(
        !r.log.some(([k]) => ['create-card-file', 'thread/start', 'navigate', 'hide'].includes(k)),
      );
      noSend(r);
    } finally {
      await page.close();
    }
  }
});

test('unified panel requires right-side ownership before and during the handoff', async () => {
  for (const change of ['unknown', 'moved']) {
    const page = await fixture({ unifiedPanels: true });
    try {
      await replies(page);
      await page.evaluate((change) => {
        const panels = window.runtime.c.XXJV.exports;
        if (change === 'unknown') delete panels.KE;
        else window.hooks.history = () => (panels.KE = () => 'bottom');
      }, change);
      await clickReply(page, 'independent');
      await settle(page);
      const r = await result(page);
      assert.equal(r.text, 'parent draft');
      assert.equal(r.independent, null);
      assert.ok(r.status.includes(change === 'unknown' ? '手动复制' : '从已完成的回答重新交接'));
      noSend(r);
      if (change === 'unknown') {
        const card = page.locator('body > .palboo-feedback-center > .palboo-feedback');
        await card.locator('.palboo-feedback-dismiss').click();
        await page.evaluate(() => window.__palbooSideChat.refresh());
        assert.equal(await card.count(), 0);
        await clickReply(page, 'independent');
        await card.getByRole('alert').filter({ hasText: '手动复制' }).waitFor();
      }
    } finally {
      await page.close();
    }
  }
});

for (const dedicatedPanel of [false, true])
  test(`cloud cutoff uses the ${dedicatedPanel ? 'dedicated' : 'unified'} host model lookup and streaming order for cached history`, async () => {
    const page = await fixture({ cloud: true, unifiedPanels: !dedicatedPanel, dedicatedPanel });
    try {
      await replies(page);
      await page.evaluate(() => {
        const scope = window.native.nativeScope(document.querySelector('[role=tabpanel]'));
        const turns = window.cloudTurns;
        window.cloudTurns = null;
        const cache = {};
        const order = {};
        const modules = window.runtime.c;
        scope.query.getData = (key, id) => key === 'query' && id === 'side-a' && cache;
        const get = scope.get;
        scope.get = (key, id) => (key === 'orders' && id === 'side-a' ? order : get(key, id));
        modules[modules.ZU27 ? 'pio6' : 'CKur'] = {
          exports: { chatGptConversationQueryById$: 'query' },
        };
        modules.zbjM = { exports: { B: 'orders' } };
        modules.sQ4r = {
          exports: { Y: (get, id) => get === scope.get && id === 'side-a' && 'work' },
        };
        modules[modules.ZU27 ? 'hOMU' : 'oUDT'] = {
          exports: {
            hd: (data, options) =>
              data === cache && options.streamingOrders === order && options.modelLookup === 'work'
                ? turns
                : null,
          },
        };
      });
      await clickReply(page, 'parent');
      await settle(page);
      const r = await result(page);
      assert.equal(r.text, 'parent draft');
      assert.ok(r.parentQuote.includes('selected question'));
      assert.ok(!r.parentQuote.includes('excluded question'));
      noSend(r);
    } finally {
      await page.close();
    }
  });

test('native reply controls align beside Outline, use distinct icons and disappear outside the side chat', async () => {
  const page = await fixture({ locale: 'en' });
  try {
    await replies(page);
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' });
    await page.evaluate(() => {
      document.querySelector('aside').style.width = '260px';
      window.installOptimizer();
    });
    const controls = await page.evaluate(() => {
      const nodes = [...document.querySelectorAll('[data-palboo-side-chat=reply]')];
      return nodes.map((n) => ({
        icon: n.querySelector('svg').dataset.icon,
        label: n.getAttribute('aria-label'),
        title: n.title,
        x: n.getBoundingClientRect().x,
        y: n.getBoundingClientRect().y,
        w: n.getBoundingClientRect().width,
        h: n.getBoundingClientRect().height,
        svg: n.querySelector('svg').getBoundingClientRect().width,
      }));
    });
    assert.equal(new Set(controls.map((c) => c.icon)).size, 2);
    assert.equal(await page.locator('form [data-palboo-side-chat]').count(), 0);
    assert.equal(await page.locator('span[data-palboo-prompt]').count(), 1);
    for (const c of controls) {
      assert.ok(c.w >= 28 && c.h >= 28);
      assert.equal(c.svg, 18);
      assert.equal(c.title, c.label);
      assert.equal(c.y, controls[0].y);
    }
    const sorted = [...controls].sort((a, b) => a.x - b.x);
    for (let i = 1; i < sorted.length; i++)
      assert.ok(sorted[i].x >= sorted[i - 1].x + sorted[i - 1].w);
    const actions = page.locator('[data-palboo-side-chat=reply]');
    assert.equal(await actions.count(), 2);
    assert.equal(
      await actions.first().getAttribute('title'),
      'Bring to original chat through this reply',
    );
    assert.equal(
      await actions.last().getAttribute('title'),
      'Create independent chat through this reply',
    );
    assert.ok(
      await actions
        .first()
        .evaluate((n) => n.parentElement.querySelector('[data-palboo-outline-reply]') !== null),
    );
    await actions.first().focus();
    await page.keyboard.press('Tab');
    assert.ok(await actions.last().evaluate((n) => n === document.activeElement));
    await page.evaluate(() => {
      document.querySelector('aside').hidden = true;
      window.__palbooSideChat.refresh();
    });
    assert.equal(await actions.count(), 0);
    assert.equal(await page.locator('[data-palboo-side-chat=true]').count(), 0);
  } finally {
    await page.close();
  }
});

test('changed answer identity, changed prefix, missing or duplicate cutoff cannot append or create a chat', async () => {
  for (const variant of ['answer-edit', 'prefix-edit', 'missing', 'duplicate', 'unknown-key']) {
    const page = await fixture();
    try {
      await replies(page, variant === 'unknown-key' ? ['turn-index-1'] : ['b-selected']);
      await page.evaluate((variant) => {
        if (variant === 'missing') window.pages[0].data.splice(1, 1);
        if (variant === 'duplicate') window.pages[0].data.push(window.pages[0].data[1]);
        let reads = 0;
        window.hooks.history = () => {
          reads++;
          if (variant === 'answer-edit')
            document.querySelector('aside .group p').textContent = 'regenerated';
          if (variant === 'prefix-edit' && reads === 2)
            window.pages[0].data[0].items[1].text = 'changed prefix';
        };
      }, variant);
      await clickReply(page, 'independent');
      await settle(page);
      const r = await result(page);
      assert.equal(r.text, 'parent draft', variant);
      assert.equal(
        r.log.some(([k]) => ['thread/start', 'navigate', 'close'].includes(k)),
        false,
        variant,
      );
      assert.ok(r.status, variant);
      noSend(r);
    } finally {
      await page.close();
    }
  }
});

test('an inherited thread is rejected before navigation and preserves source and recovery', async () => {
  const page = await fixture();
  try {
    await replies(page);
    await page.evaluate(() => {
      window.startOverrides = { forkedFromId: 'side-a' };
    });
    await clickReply(page, 'independent');
    await settle(page);
    const r = await result(page);
    assert.equal(r.text, 'parent draft');
    assert.equal(r.side, true);
    assert.equal(r.recovery, true);
    assert.ok(r.status.includes('创建结果未确认'));
    assert.equal(
      r.log.some(([k]) => ['navigate', 'close'].includes(k)),
      false,
    );
    noSend(r);
  } finally {
    await page.close();
  }
});

test('cloud plain-div turns and repeated markdown sub-keys resolve one answer; historical range leaves rich side drafts untouched', async () => {
  const page = await fixture({ cloud: true });
  try {
    await replies(page);
    await page.evaluate(() => {
      const turn = document.querySelector('aside [data-content-search-turn-key]');
      turn.className = '';
      const p = turn.querySelector('p');
      p.dataset.contentSearchTurnKey = 'b-selected';
      document.querySelector('aside .ProseMirror').innerHTML =
        '<p>keep <span contenteditable="false" data-mention="file">file reference</span></p>';
      window.__palbooSideChat.refresh();
    });
    assert.equal(await page.locator('[data-palboo-side-chat=reply]').count(), 2);
    await clickReply(page, 'parent');
    await settle(page);
    const r = await result(page);
    assert.equal(r.text, 'parent draft');
    assert.ok(r.parentQuote.includes('selected question'));
    assert.equal(r.parentQuote.includes('file reference'), false);
    assert.equal(await page.locator('aside [data-mention]').count(), 1);
    assert.equal(r.recovery, false);
  } finally {
    await page.close();
  }
});

test('promotion stops on failed naming or source change; all side actions share the optimizer lock', async () => {
  for (const variant of ['title', 'source', 'optimizer']) {
    const page = await fixture();
    try {
      await replies(page);
      await page.evaluate((variant) => {
        if (variant === 'title')
          window.hooks.rename = () => {
            throw Error('Naming failed');
          };
        if (variant === 'source')
          window.hooks.rename = () => {
            document.querySelector('aside .ProseMirror').textContent = 'new draft';
          };
        if (variant === 'optimizer') {
          window.installOptimizer();
          window.promptButton.click();
        }
        void window.__palbooSideChat.makeIndependent();
      }, variant);
      if (variant === 'optimizer') {
        assert.equal(await page.locator('[data-palboo-side-chat=reply]:disabled').count(), 2);
        await page.evaluate(() => window.promptButton.click());
      }
      await settle(page);
      const r = await result(page);
      assert.equal(
        r.log.some(([k]) => ['close', 'navigate'].includes(k)),
        false,
      );
      assert.equal(r.text, 'parent draft');
      if (variant !== 'optimizer') {
        assert.ok(r.status.includes('独立聊天已创建'));
        assert.ok(r.status.includes('ChatGPT 的聊天列表中打开并核对'));
        assert.equal(r.log.filter(([k]) => k === 'thread/start').length, 1);
      }
    } finally {
      await page.close();
    }
  }
});

test('Work attaches the bounded reference on explicit submit, preserves other quotes and restores rows under the server ID', async () => {
  const page = await fixture({ cloud: true });
  try {
    await replies(page);
    await page.evaluate(() => {
      const form = document.querySelector('main form');
      const tiles = document.createElement('div');
      form.prepend(tiles);
      for (const id of ['my-quote', 'palboo-side-transcript/new-cloud-id']) {
        const tile = document.createElement('span');
        tile.className = 'group/composer-attachment';
        tile.textContent = id;
        tile.__reactFiber$test = { return: { key: id } };
        tiles.append(tile);
      }
      window.quotes.set('new-cloud-id', [{ id: 'my-quote', text: 'user-selected passage' }]);
      window.attempts = [];
      form.addEventListener('submit', () => {
        const id = 'new-cloud-id';
        const quotes = window.quotes.get(id);
        window.attempts.push(quotes.map((q) => q.text));
        window.quotes.set(id, []);
        if (window.attempts.length === 1) window.quotes.set(id, quotes);
        else {
          window.cloudMapping[id] = { first: { message: { author: { role: 'user' } } } };
          window.cloudAliases.set(id, 'server-assigned');
          window.watchers.forEach((notify) => notify());
        }
      });
    });
    await clickReply(page, 'independent');
    await settle(page);
    assert.equal(await page.locator('[data-palboo-transcript-quote]').count(), 1);
    assert.ok(await page.getByText('my-quote', { exact: true }).isVisible());
    assert.ok(
      await page.getByText('palboo-side-transcript/new-cloud-id', { exact: true }).isHidden(),
    );
    assert.equal(await page.evaluate(() => window.attempts.length), 0);
    await page.evaluate(() => {
      document.querySelector('main form').requestSubmit();
      document.querySelector('main form').requestSubmit();
      document.querySelector('main form').requestSubmit();
    });
    const attempts = await page.evaluate(() => window.attempts);
    assert.deepEqual(attempts[0], attempts[1]);
    assert.equal(attempts[0].length, 2);
    assert.match(attempts[0][1], /selected question/);
    assert.doesNotMatch(attempts[0][1], /excluded question/);
    assert.deepEqual(attempts[2], []);
    await page.waitForFunction(async () => {
      const db = await new Promise((r) => {
        const q = indexedDB.open('palboo-side-transcripts-dev');
        q.onsuccess = () => r(q.result);
      });
      try {
        return await new Promise((r) => {
          const q = db
            .transaction('threads')
            .objectStore('threads')
            .get(JSON.stringify(['cloud', 'account', 'user', 'server-assigned']));
          q.onsuccess = () => r(!!q.result?.sourceKey);
        });
      } finally {
        db.close();
      }
    });
    await page.evaluate(() => {
      window.__palbooSideChat.destroy();
      window.cloudAliases.clear();
      window.quotes.clear();
      const target = { routeKind: 'chatgpt-thread', conversationId: 'server-assigned' };
      window.attachScope(document.querySelector('main .thread-scroll-container'), target);
      window.attachScope(document.querySelector('main .ProseMirror'), target);
      window.setup();
    });
    const rows = page.locator('main [data-speaker]');
    await rows.first().waitFor();
    assert.equal(await rows.count(), 4);
    assert.equal(await page.evaluate(() => window.quotes.size), 0);
    await page.evaluate(() => {
      window.account = 'other-account';
      window.watchers.forEach((fn) => fn());
    });
    await rows.first().waitFor({ state: 'detached' });
    await page.evaluate(() => {
      window.account = 'account';
      window.watchers.forEach((fn) => fn());
    });
    await rows.first().waitFor();
  } finally {
    await page.close();
  }
});

test('Work pending reference follows its own account and resources, not another chat or a side panel', async () => {
  const page = await fixture({ cloud: true });
  try {
    await replies(page);
    await clickReply(page, 'independent');
    await settle(page);
    await page.evaluate(() => {
      window.account = 'other';
      window.watchers.forEach((fn) => fn());
    });
    await page.locator('main [data-speaker]').first().waitFor({ state: 'detached' });
    assert.deepEqual(await page.evaluate(() => window.quotes.get('new-cloud-id')), []);
    await page.evaluate(() => {
      window.account = 'account';
      window.watchers.forEach((fn) => fn());
    });
    await page.locator('main [data-speaker]').first().waitFor();
    assert.equal(await page.evaluate(() => window.quotes.get('new-cloud-id').length), 1);
    await page.evaluate(() => {
      const target = { routeKind: 'chatgpt-thread', conversationId: 'unrelated' };
      const scroll = document.querySelector('main .thread-scroll-container');
      window.attachScope(scroll, target);
      window.attachScope(document.querySelector('main .ProseMirror'), target);
      scroll.dataset.threadId = 'unrelated';
    });
    await page.locator('[data-speaker]').first().waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => window.quotes.has('unrelated')), false);
  } finally {
    await page.close();
  }
});

test('empty layout uses a scrollable history above the composer and moves it ahead of native turns when the transcript arrives', async () => {
  const page = await fixture();
  try {
    await replies(page);
    await page.evaluate(() => {
      document.querySelector('main .thread-scroll-container').remove();
    });
    await clickReply(page, 'independent');
    await settle(page);
    const section = page.locator('main [data-palboo-side-chat=transcript]');
    assert.equal(await section.count(), 1);
    assert.ok(
      await section.evaluate(
        (n) => n.nextElementSibling.matches('form') && getComputedStyle(n).overflowY === 'auto',
      ),
    );
    await page.evaluate(() => {
      const scroll = document.createElement('div');
      scroll.className = 'thread-scroll-container';
      scroll.innerHTML =
        '<div data-thread-user-message-navigation-content><div data-turn-key="native">new reply</div></div>';
      document.querySelector('main').prepend(scroll);
      window.attachScope(scroll, {
        routeKind: 'local-thread',
        conversationId: 'independent-a',
        hostId: 'local',
      });
    });
    await page.locator('.thread-scroll-container [data-speaker]').first().waitFor();
    assert.equal(await section.count(), 1);
    assert.ok(await section.evaluate((n) => n.nextElementSibling?.dataset.turnKey === 'native'));
    await page.evaluate(() => window.setup());
    await page.locator('.thread-scroll-container [data-speaker]').first().waitFor();
    assert.equal(await section.count(), 1);
    assert.equal(await page.locator('main form [data-speaker]').count(), 0);
    assert.equal((await result(page)).text, '');
  } finally {
    await page.close();
  }
});

test('a host-opened independent chat receives its history without navigating back through the parent', async () => {
  for (const stage of ['start', 'inject', 'rename']) {
    const page = await fixture();
    try {
      await replies(page);
      await page.evaluate((stage) => {
        window.hooks[stage] = () => {
          const aside = document.querySelector('aside');
          aside.hidden = true;
          const editor = document.querySelector('main .ProseMirror');
          editor.textContent = 'saved on destination';
          const route = {
            routeKind: 'local-thread',
            conversationId: 'independent-a',
            hostId: 'local',
          };
          const scroll = document.querySelector('main .thread-scroll-container');
          window.attachScope(scroll, route);
          window.attachScope(editor, route);
          if (stage === 'inject') {
            editor.hidden = true;
            setTimeout(() => {
              editor.hidden = false;
            }, 120);
          }
        };
      }, stage);
      await clickReply(page, 'independent');
      await settle(page);
      const r = await result(page);
      assert.equal(r.recovery, false, stage);
      assert.equal(r.text, 'saved on destination', stage);
      assert.equal(r.independent.title, 'opening question', stage);
      assert.equal(r.log.filter(([k]) => k === 'thread/start').length, 1);
      assert.equal(r.log.filter(([k]) => k === 'thread/inject_items').length, 1);
      assert.equal(
        r.log.some(([k]) => ['navigate', 'close', 'hide'].includes(k)),
        false,
      );
      assert.deepEqual(await page.locator('main [data-speaker]').allTextContents(), [
        'opening question',
        'opening answer',
        'selected question',
        'Repeated answer',
      ]);
      noSend(r);
    } finally {
      await page.close();
    }
  }
});

test('automatic navigation to an unrelated chat, wrong host or ambiguous editor cannot claim a promotion', async () => {
  for (const stage of ['start', 'inject']) {
    for (const change of ['id', 'host', 'ambiguous']) {
      const page = await fixture();
      try {
        await replies(page);
        await page.evaluate(
          ({ change, stage }) => {
            window.hooks[stage] = () => {
              document.querySelector('aside').hidden = true;
              const editor = document.querySelector('main .ProseMirror');
              const route = {
                conversationId: change === 'id' ? 'unrelated' : 'independent-a',
                hostId: change === 'host' ? 'remote' : 'local',
                routeKind: 'local-thread',
              };
              window.attachScope(editor, route);
              if (change === 'ambiguous')
                editor.closest('form').after(editor.closest('form').cloneNode(true));
            };
          },
          { change, stage },
        );
        await clickReply(page, 'independent');
        await settle(page);
        const r = await result(page);
        assert.equal(r.recovery, true, [change, stage]);
        assert.ok(r.status.includes('独立聊天已创建'));
        assert.equal(
          r.log.some(([k]) => ['thread/name/set', 'navigate', 'close', 'hide'].includes(k)),
          false,
        );
        assert.equal(await page.locator('[data-palboo-side-chat=transcript]').count(), 0);
        noSend(r);
        if (stage === 'start' && change === 'id') {
          const open = (conversationId) =>
            page.evaluate((conversationId) => {
              window.attachScope(document.querySelector('main .ProseMirror'), {
                conversationId,
                hostId: 'local',
                routeKind: 'local-thread',
              });
              window.__palbooSideChat.refresh();
            }, conversationId);
          await open('other-main-chat');
          assert.equal(await page.locator('[data-palboo-side-chat=status]').count(), 0);
          assert.equal((await result(page)).recovery, true);
          await open('unrelated');
        }
        await page.getByRole('button', { name: '放弃恢复副本' }).click();
        assert.equal((await result(page)).recovery, false);
        assert.equal((await result(page)).text, 'parent draft');
      } finally {
        await page.close();
      }
    }
  }
});

test('returning to a promoted chat keeps the latest reply or the previous reading position, including after page eviction', async () => {
  const page = await fixture();
  try {
    await page.addStyleTag({
      content: `
      main[data-app-shell-active-page="false"] {display:none}
      main .thread-scroll-container {height:200px; overflow-y:auto; overflow-anchor:none}
      main [data-speaker] {min-height:180px}
      main [data-turn-key] {height:260px}
    `,
    });
    await replies(page);
    await clickReply(page, 'independent');
    await settle(page);
    await page.evaluate(() => {
      const main = document.querySelector('main');
      const scroll = () => main.querySelector('.thread-scroll-container');
      const section = () => scroll().querySelector('[data-palboo-side-chat=transcript]');
      const body = () => scroll().querySelector('[data-thread-user-message-navigation-content]');
      const nativeReply = () => {
        const el = document.createElement('article');
        el.dataset.turnKey = 'new-' + body().childElementCount;
        el.textContent = 'new native reply';
        body().append(el);
      };
      const painted = () =>
        new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      window.scrollFixture = { main, scroll, section, body, nativeReply, painted };
      main.querySelector('form').addEventListener('submit', nativeReply);
      main.querySelector('form').requestSubmit();
    });
    for (const evict of [false, true]) {
      for (const bottom of [true, false]) {
        const before = await page.evaluate(async (bottom) => {
          const { main, scroll, section, painted } = window.scrollFixture;
          const root = scroll();
          root.scrollTop = bottom ? root.scrollHeight : 260;
          await painted();
          window.oldTranscript = section();
          const top = root.scrollTop;
          main.dataset.appShellActivePage = 'false';
          await painted();
          return top;
        }, bottom);
        assert.ok(before > 0);
        assert.equal(await page.evaluate(() => window.oldTranscript.isConnected), true);
        await page.evaluate(async (evict) => {
          const { main, scroll, nativeReply, painted } = window.scrollFixture;
          if (evict) {
            const old = scroll(),
              replacement = old.cloneNode(true);
            replacement.querySelector('[data-palboo-side-chat=transcript]').remove();
            old.replaceWith(replacement);
            window.attachScope(replacement, {
              routeKind: 'local-thread',
              hostId: 'local',
              conversationId: 'independent-a',
            });
          }
          nativeReply(); // The host receives more output while this chat is in the background.
          await painted();
          main.dataset.appShellActivePage = 'true';
        }, evict);
        const section = page.locator('main [data-palboo-side-chat=transcript]');
        await section.waitFor();
        await page.waitForFunction(
          ({ bottom, before }) => {
            const r = window.scrollFixture.scroll();
            return (
              Math.abs(
                bottom ? r.scrollHeight - r.clientHeight - r.scrollTop : r.scrollTop - before,
              ) <= 1
            );
          },
          { bottom, before },
        );
        assert.equal(await section.evaluate((n) => n === window.oldTranscript), !evict);
        assert.equal(await page.locator('main [data-speaker]').count(), 4);
      }
    }
    // If only native scroll state exists at cold mount, keep the same native reply in view.
    const before = await page.evaluate(() => {
      window.__palbooSideChat.destroy();
      const { scroll, body } = window.scrollFixture;
      scroll().scrollTop = 150;
      const y = body().querySelector('[data-turn-key]').getBoundingClientRect().top;
      window.setup();
      return y;
    });
    await page.locator('main [data-speaker]').first().waitFor();
    assert.ok(
      Math.abs(
        (await page
          .locator('main [data-turn-key]')
          .first()
          .evaluate((n) => n.getBoundingClientRect().top)) - before,
      ) <= 1,
    );
  } finally {
    await page.close();
  }
});

test('a hidden Work page drops its retained history when its account changes', async () => {
  const page = await fixture({ cloud: true });
  try {
    await replies(page);
    await clickReply(page, 'independent');
    await settle(page);
    const section = page.locator('main [data-palboo-side-chat=transcript]');
    await section.waitFor();
    await page.evaluate(async () => {
      const main = document.querySelector('main');
      main.hidden = true;
      main.dataset.appShellActivePage = 'false';
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    });
    assert.equal(await section.count(), 1);
    await page.evaluate(() => {
      window.account = 'another-account';
      window.watchers.forEach((notify) => notify());
    });
    await section.waitFor({ state: 'detached' });
    await page.evaluate(() => {
      const m = document.querySelector('main');
      m.hidden = false;
      m.dataset.appShellActivePage = 'true';
    });
    assert.equal(await section.count(), 0);
  } finally {
    await page.close();
  }
});
