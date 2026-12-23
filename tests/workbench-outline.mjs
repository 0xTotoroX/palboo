/*
 * [INPUT]: 工作台真实浏览器夹具、合成回答与 outline-cache 的卸载缓存回归。
 * [OUTPUT]: App 普通 Chat 嵌套角色/正文外操作栏与 Work 切换、新回答完成时合并重绘、Work 正文替换时提前核验的正反例、容器先换身份后的正式读取、写入与恢复，相邻输入框先切换时旧正文的保留、克隆、重挂载、仅剩历史末行与恢复，历史缓存/定位/草稿保护；跟随生成中末轮时追加文字与行内格式均不重读历史角色，核验历史大纲入口的归属、克隆、隐藏恢复及锁定来源，云端轮次和侧聊双操作共存、操作栏同排/样式/键盘入口、乱序 UUID 的跟随/手选/缓存与浮窗命令、角色兼容、标题分级回退、去重与原文定位回归。
 * [POS]: 由 workbench.mjs 执行；不读取真实聊天，不调用模型或外部服务。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
 */
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { pausePageClock } from './browser-motion.mjs';
import {
  checkNestedSpeakers,
  nestedSpeakerCase,
  checkWrappedSpeakers,
  wrappedSpeakerCase,
} from './outline-speaker-fixture.mjs';
import { outlineCacheCases } from './workbench-outline-cache.mjs';
import { outlineReadingCases } from './workbench-outline-reading.mjs';

const body = '这里使用合成材料说明当前段落，保留自然段边界与完整的原文定位。'.repeat(9);
const paragraphs = (count = 12, english = false) =>
  Array.from({ length: count }, (_, index) => {
    const label = english ? `Reading point ${index + 1}.` : `这是第 ${index + 1} 个阅读位置。`;
    const detail = english
      ? 'This synthetic paragraph explains the current example without contacting any service. '.repeat(
          6,
        )
      : body;
    return `<div><p data-outline-fixture="${index}" style="min-height:180px"><strong>${label}</strong> ${detail}</p></div>`;
  }).join('');

async function setAnswer(page, html, advanceClock = false) {
  await page.evaluate((html) => {
    document.querySelector('#answer').innerHTML = html;
    window.__companionFloatingPanel.scan();
  }, html);
  if (advanceClock) await page.clock.runFor(1500);
  await page.waitForFunction(() => {
    const state = window.__companionFloatingPanel.state;
    return (
      state.outlineSourceHash === state.lastAssistantHash &&
      ['ready', 'empty'].includes(state.outlineStatus)
    );
  });
}

const replyKeys = [
  'ffffffff-ffff-4fff-8fff-ffffffffffff',
  '11111111-1111-4111-8111-111111111111',
  '00000000-0000-4000-8000-000000000000',
];

async function setReplyTimeline(
  page,
  count,
  { keys = replyKeys, session = 'outline-order-fixture' } = {},
) {
  await page.evaluate(
    ({ keys, session }) => {
      const root = document.querySelector('.thread-scroll-container');
      const template = root.querySelector('[data-content-search-turn-key]').cloneNode(true);
      root.dataset.threadId = session;
      const turns = keys.map((key, index) => {
        const turn = template.cloneNode(true);
        turn.setAttribute('data-content-search-turn-key', key);
        turn.querySelectorAll('[data-palboo-outline-reply]').forEach((node) => node.remove());
        turn
          .querySelector('[data-response-annotation-conversation]')
          .setAttribute('data-response-annotation-conversation', session);
        const answer = turn.querySelector('[data-markdown-text-style="assistant-message"]');
        answer.id = index ? `answer-${index}` : 'answer';
        answer.innerHTML = `<h2>第 ${index + 1} 条合成回复</h2><p>回答标识只用于身份校验，不代表回答出现的先后顺序。</p>`;
        return turn;
      });
      root.replaceChildren(...turns);
      window.__companionFloatingPanel.scan();
    },
    { keys: keys.slice(0, count), session },
  );
}

async function expectReplySource(
  page,
  index,
  { historical = false, mounted = true, cached = true, pinned = historical } = {},
) {
  await page.waitForFunction(
    ({ key, historical, mounted }) => {
      const state = window.__companionFloatingPanel.state;
      return (
        state.outlineStatus === (mounted ? 'ready' : 'unavailable') &&
        state.outlineContext?.assistantMessageId === `turn:${key}` &&
        state.outlineHistorical === historical
      );
    },
    { key: replyKeys[index], historical, mounted },
  );
  const outline = page.locator('[data-view-body="outline"]');
  if (mounted || cached) {
    const row = outline.getByRole('button', { name: `第 ${index + 1} 条合成回复` });
    await row.waitFor();
    assert.equal(await row.isDisabled(), !mounted);
  } else assert.equal(await outline.locator('[data-outline-id]').count(), 0);
  assert.equal(await outline.locator('[data-outline-latest]').count(), pinned ? 1 : 0);
}

const items = (page) =>
  page.evaluate(() =>
    window.__companionFloatingPanel.state.outlineItems.map((item) => ({
      id: item.id,
      text: item.text,
      kind: item.kind,
      target: item.el.getAttribute('data-outline-fixture'),
    })),
  );

async function checkTargets(page, result) {
  for (const item of result) {
    await page.locator(`[data-view-body="outline"] [data-outline-id="${item.id}"]`).click();
    await page.waitForFunction(({ id, target }) => {
      const element = document.querySelector(
        `#answer [data-companion-stepwise-outline-id="${id}"]`,
      );
      const viewport = document.querySelector('.thread-scroll-container').getBoundingClientRect();
      const rect = element?.getBoundingClientRect();
      return (
        element?.getAttribute('data-outline-fixture') === target &&
        element.classList.contains('companion-stepwise-outline-target-flash') &&
        rect.top >= viewport.top &&
        rect.top < viewport.bottom
      );
    }, item);
  }
}

export function outlineCases({ mode, createPopout, project }) {
  return [
    ...outlineCacheCases({ mode, setAnswer }),
    ...outlineReadingCases({ mode, setReplyTimeline, replyKeys }),
    [
      'Work 新回答完成后合并大纲和建议的重绘',
      async (page) => {
        await mode(page, true);
        await setAnswer(page, paragraphs(5));
        const result = await page.evaluate(() => {
          const panel = window.__companionFloatingPanel;
          document.querySelector('#answer h2, #answer strong').textContent = '新的合成标题。';
          panel.samplePerformance();
          panel.scan();
          const count = panel.samplePerformance().work.render?.count ?? 0;
          return {
            count,
            items: panel.state.outlineItems.length,
            prompts: panel.state.prompts.length,
          };
        });
        assert.deepEqual(result, { count: 1, items: 0, prompts: 0 });
        await page.waitForFunction(() => {
          const state = window.__companionFloatingPanel.state;
          return (
            state.outlineStatus === 'ready' &&
            state.outlineItems.some((row) => row.text.includes('新的合成标题'))
          );
        });
        await page
          .locator('[data-view-body="outline"]')
          .getByRole('button', { name: /新的合成标题/ })
          .waitFor();

        await page.evaluate(() => {
          window.workbenchFixture.deferred = [];
        });
        await page.locator('[data-refresh="next"]').click();
        await page.waitForFunction(() => window.workbenchFixture.deferred.length === 1);
        await page.evaluate(() => {
          const [request] = window.workbenchFixture.deferred;
          window.__companionDesktop.complete(request.id, {
            items: [{ label: '旧聊天建议', prompt: '旧聊天合成建议正文' }],
          });
        });
        await page.waitForFunction(() =>
          window.__companionFloatingPanel.state.prompts.some((item) => item.label === '旧聊天建议'),
        );
        const switched = await page.evaluate(() => {
          const panel = window.__companionFloatingPanel;
          const thread = document.querySelector('.thread-scroll-container');
          const turn = thread.querySelector('[data-content-search-turn-key]').cloneNode(true);
          turn.dataset.contentSearchTurnKey = 'render-b';
          const reply = turn.querySelector('article');
          reply.dataset.responseAnnotationConversation = 'render-chat-b';
          reply.dataset.responseAnnotationTarget = 'render-b';
          const heading = document.createElement('h2');
          heading.textContent = '切换后已完成的合成回答';
          turn.querySelector('#answer').prepend(heading);
          turn.querySelectorAll('[data-palboo-outline-reply]').forEach((button) => button.remove());
          const editor = document.querySelector('form .ProseMirror');
          editor.textContent = '换聊期间保留的合成草稿';
          thread.dataset.threadId = document.body.dataset.companionThreadId = 'render-chat-b';
          thread.replaceChildren(turn);
          panel.samplePerformance();
          panel.scan();
          const renders = panel.samplePerformance().work.render?.count ?? 0;
          panel.stopPerformance();
          return { renders, prompts: panel.state.prompts.length, draft: editor.textContent };
        });
        assert.deepEqual(switched, { renders: 1, prompts: 0, draft: '换聊期间保留的合成草稿' });
        await page.waitForFunction(() => {
          const state = window.__companionFloatingPanel.state;
          return (
            state.outlineContext?.sessionId === 'render-chat-b' &&
            state.outlineContext?.assistantMessageId === 'turn:render-b' &&
            state.outlineStatus === 'ready'
          );
        });
        await page
          .locator('[data-view-body="outline"]')
          .getByRole('button', { name: '切换后已完成的合成回答', exact: true })
          .waitFor();
        assert.equal(await page.locator('form .ProseMirror').innerText(), '换聊期间保留的合成草稿');
        assert.equal(await page.evaluate(() => window.submitCount), 0);
      },
      { advanceInitialOutline: true },
    ],
    [
      '持续流式输出时仍挂载已完成回答的入口',
      async (page) => {
        await page.evaluate(() => {
          const root = document.querySelector('.thread-scroll-container');
          root.dataset.threadId = 'stream-switch';
          const turns = ['history', 'other', 'streaming'].map((key) => {
            const turn = root.querySelector('.contents').cloneNode(true);
            turn.dataset.contentSearchTurnKey = key;
            turn.querySelector('h2').textContent = key + ' title';
            turn.querySelector(
              '[data-response-annotation-conversation]',
            ).dataset.responseAnnotationConversation = root.dataset.threadId;
            turn.querySelector('[data-palboo-outline-reply]')?.remove();
            return turn;
          });
          const stop = document.createElement('button');
          stop.setAttribute('aria-label', 'Stop generating');
          document.querySelector('form').append(stop);
          root.replaceChildren(...turns);
          // 模拟跟随正在生成的末轮。停在顶部会触发阅读跟随，主动解析可见的历史回答。
          root.scrollTop = root.scrollHeight;
          const text = turns.at(-1).querySelector('.markdown p').firstChild;
          let packet = 0;
          window.streamTimer = setInterval(() => {
            if (++packet % 2) text.appendData(' x');
            else {
              const strong = document.createElement('strong');
              const em = document.createElement('em');
              em.textContent = 'x';
              strong.append(em);
              text.parentElement.append(strong);
              if (packet % 4 === 0) strong.replaceWith(em);
            }
          }, 40);
        });
        try {
          await page.waitForFunction(() =>
            document.querySelector('[data-palboo-outline-reply="history"]'),
          );
          const history = page.locator('[data-content-search-turn-key="history"]');
          const button = history.locator('[data-palboo-outline-reply="history"]');
          const buttons = () =>
            page
              .locator('[data-palboo-outline-reply]')
              .evaluateAll((nodes) => nodes.map((node) => node.dataset.palbooOutlineReply));
          assert.deepEqual(await buttons(), ['history', 'other']);
          const scans = await history.evaluate((turn) => {
            const query = turn.querySelectorAll;
            window.historyRoleReads = 0;
            turn.querySelectorAll = function (selector) {
              if (selector.includes('h4')) window.historyRoleReads++;
              return query.call(this, selector);
            };
            return window.__companionFloatingPanel.state.scans;
          });
          await page.waitForFunction(
            (start) => window.__companionFloatingPanel.state.scans >= start + 2,
            scans,
          );
          assert.equal(
            await page.evaluate(() => window.historyRoleReads),
            0,
            'busy checks still run but do not resolve untouched historical roles',
          );
          await button.click();
          await page.waitForFunction(() => window.__companionFloatingPanel.state.outlineHistorical);
          for (const part of ['.assistant-actions', 'article', 'turn']) {
            await history.evaluate((turn, part) => {
              const old = part === 'turn' ? turn : turn.querySelector(part);
              const clone = old.cloneNode(true);
              window.copiedOutlineButton = clone.querySelector('[data-palboo-outline-reply]');
              old.replaceWith(clone);
            }, part);
            await page.waitForFunction(() => !window.copiedOutlineButton.isConnected);
            await button.click();
            assert.equal(await button.getAttribute('aria-pressed'), 'true', part);
            assert.deepEqual(await buttons(), ['history', 'other'], part);
          }
          await history
            .locator('h2')
            .first()
            .evaluate((heading) => {
              heading.textContent = 'Edited history title';
            });
          await page.waitForFunction(() =>
            window.__companionFloatingPanel.state.outlineItems.some(
              (i) => i.text === 'Edited history title',
            ),
          );
          // A stylesheet outside the observed transcript can hide and restore a native row.
          const css = await page.addStyleTag({
            content: '[data-content-search-turn-key="history"] .assistant-actions{display:none}',
          });
          await button.waitFor({ state: 'detached' });
          assert.deepEqual(await buttons(), ['other']);
          await css.evaluate((node) => node.remove());
          await button.waitFor();
          await history.evaluate((turn) => {
            window.removedActions = turn.querySelector('.assistant-actions');
            window.removedActions.remove();
          });
          await button.waitFor({ state: 'detached' });
          await history.locator('article').evaluate((node) => node.append(window.removedActions));
          await button.waitFor();
          assert.deepEqual(await buttons(), ['history', 'other']);
          await mode(page, true);
          await page.locator('[data-association="lock"]').evaluate((b) => b.click());
          const setIdentity = (id) =>
            history.evaluate((turn, id) => {
              const root = turn.closest('.thread-scroll-container');
              root.dataset.threadId = id;
              for (const message of root.querySelectorAll(
                '[data-response-annotation-conversation]',
              ))
                message.dataset.responseAnnotationConversation = id;
              root.append(document.createComment('transcript updated'));
            }, id);
          await setIdentity('different-chat');
          await page.waitForFunction(() => {
            const state = window.__companionFloatingPanel.exportPanelState();
            return state.association.mode === 'locked' && !state.association.available;
          });
          await button.waitFor({ state: 'detached' });
          assert.deepEqual(await buttons(), []);
          await setIdentity('stream-switch');
          await button.waitFor();
          assert.deepEqual(await buttons(), ['history', 'other']);
          assert.equal(
            await page.evaluate(
              () =>
                window.workbenchFixture.requests.filter((r) => r.path === '/stepwise/generate')
                  .length,
            ),
            0,
          );
          await page.locator('button[aria-label="Stop generating"]').evaluate((b) => {
            b.hidden = true;
          });
          await page.locator('[data-palboo-outline-reply="streaming"]').waitFor();
          assert.deepEqual(await buttons(), ['history', 'other', 'streaming']);
        } finally {
          await page.evaluate(() => clearInterval(window.streamTimer));
        }
      },
      { advanceInitialOutline: true },
    ],
    [
      '大纲：跟随最新回复时保留全部历史入口，只读取最新问答正文',
      async (page) => {
        await mode(page, true);
        await setReplyTimeline(page, 3);
        await expectReplySource(page, 2);
        const reads = await page.evaluate(() => {
          const keys = [];
          const original = Node.prototype.cloneNode;
          Node.prototype.cloneNode = function (deep) {
            if (deep && this instanceof Element && this.matches('[data-message-author-role]'))
              keys.push(
                this.closest('[data-content-search-turn-key]').dataset.contentSearchTurnKey,
              );
            return original.call(this, deep);
          };
          try {
            window.__companionFloatingPanel.scan();
          } finally {
            Node.prototype.cloneNode = original;
          }
          return keys;
        });
        assert.deepEqual([...new Set(reads)], [replyKeys[2]]);
        assert.equal(await page.locator('[data-palboo-outline-reply]').count(), 3);
      },
      { advanceInitialOutline: true },
    ],
    [
      'outline controls retain focus across nested action markers and discard foreign copies',
      async (page) => {
        await mode(page, true);
        await setReplyTimeline(page, 3);
        await expectReplySource(page, 2);
        const results = await page.evaluate((keys) => {
          const panel = window.__companionFloatingPanel;
          const selector = '[data-palboo-outline-reply]';
          const initial = [...document.querySelectorAll(selector)];
          const [first, second, third] = initial;
          second.focus();
          const rows = initial.map((button) => button.parentElement);
          const checks = [];
          for (const key of [null, keys[1], 'nested-row']) {
            if (key) rows[1].setAttribute('data-content-search-turn-key', key);
            else rows[1].removeAttribute('data-content-search-turn-key');
            for (const duplicate of [false, true]) {
              if (duplicate) rows[0].prepend(first.cloneNode(true));
              panel.scan();
              checks.push({
                same: rows.every((row, i) => row.querySelector(selector) === initial[i]),
                count: document.querySelectorAll(selector).length,
                focused: document.activeElement === second,
              });
            }
          }
          rows[0].prepend(third);
          panel.scan();
          return {
            checks,
            movedReplaced: !third.isConnected,
            firstPreserved: first.isConnected,
            finalKeys: [...document.querySelectorAll(selector)].map(
              (button) => button.dataset.palbooOutlineReply,
            ),
          };
        }, replyKeys);
        assert.deepEqual(results.checks, Array(6).fill({ same: true, count: 3, focused: true }));
        assert.ok(results.movedReplaced && results.firstPreserved);
        assert.deepEqual(results.finalKeys, replyKeys);
      },
      { advanceInitialOutline: true },
    ],
    ...[
      [nestedSpeakerCase, checkNestedSpeakers],
      [wrappedSpeakerCase, checkWrappedSpeakers],
    ].map(([name, check]) => [
      name,
      async (page) => {
        await mode(page, true);
        await check(page, page.locator('[data-view-body="outline"] [data-outline-id]'));
        assert.equal(await page.evaluate(() => window.submitCount), 0);
      },
      { virtualClock: true },
    ]),
    [
      'outline buttons resolve each nested reply inside its own turn in desktop Chat',
      async (page) => {
        await mode(page, true);
        await setReplyTimeline(page, 3);
        const found = await page.evaluate((keys) => {
          const [outer, nested] = keys.map((key) =>
            document.querySelector(`[data-content-search-turn-key="${key}"]`),
          );
          outer.append(nested);
          window.__companionFloatingPanel.scan();
          return [outer, nested].map((turn) =>
            [
              ...turn
                .querySelector(':scope > article .assistant-actions')
                .querySelectorAll('[data-palboo-outline-reply]'),
            ].map((button) => button.dataset.palbooOutlineReply),
          );
        }, replyKeys);
        assert.deepEqual(found, [[replyKeys[0]], [replyKeys[1]]]);
        await page.locator(`[data-palboo-outline-reply="${replyKeys[0]}"]`).click();
        await expectReplySource(page, 0, { historical: true });
      },
      { advanceInitialOutline: true },
    ],
    [
      'Work wakes the normal outline scan only for a confirmed keyed transcript replacement',
      async (page) => {
        await pausePageClock(page);
        await setReplyTimeline(page, 2);
        const root = page.locator('main.thread-scroll-container');
        const next = 'next-work-chat';
        const draft = 'A draft that survives the switch';
        await page.locator('.ProseMirror').fill(draft);
        await root.evaluate((pane) => {
          const turns = pane.cloneNode(true);
          turns.querySelectorAll('[data-palboo-outline-reply]').forEach((entry) => entry.remove());
          window.workbenchFixture.initialTurns = turns;
        });
        for (const [scenario, immediate] of [
          ['changed', true],
          ['same chat', false],
          ['anchor retained', false],
          ['composer still A', false],
          ['composer switched', true],
          ['unmarked old clone', false],
          ['conflicting reply', false],
          ['mixed transcript', false],
        ]) {
          const old = `before-${scenario.replaceAll(' ', '-')}`;
          await root.evaluate((pane, old) => {
            const copy = window.workbenchFixture.initialTurns.cloneNode(true);
            for (const article of copy.querySelectorAll('article'))
              article.dataset.responseAnnotationConversation = old;
            pane.replaceChildren(...copy.children);
            pane.dataset.threadId = old;
            delete document.querySelector('form').dataset.aboveComposerConversationId;
            window.__companionFloatingPanel.scan();
          }, old);
          await page.clock.runFor(1800);
          const before = await root.evaluate(
            (pane, { scenario, old, next }) => {
              const { scans, outlineContext, latestTurnAnchor } =
                window.__companionFloatingPanel.state;
              if (
                outlineContext.sessionId !== old ||
                latestTurnAnchor.turnNode !== pane.lastElementChild
              )
                throw Error('fixture did not establish the previous chat and its last turn');
              const form = document.querySelector('form');
              const target = scenario === 'same chat' ? old : next;
              pane.dataset.threadId = scenario === 'composer switched' ? old : target;
              if (scenario.startsWith('composer'))
                form.dataset.aboveComposerConversationId =
                  scenario === 'composer switched' ? next : old;
              const initial = window.workbenchFixture.initialTurns;
              const turn = initial.lastElementChild.cloneNode(true);
              const article = turn.querySelector('article');
              if (scenario === 'unmarked old clone')
                delete article.dataset.responseAnnotationConversation;
              else {
                article.dataset.responseAnnotationConversation =
                  scenario === 'conflicting reply' ? old : target;
                turn.dataset.contentSearchTurnKey = 'new-reply';
                turn.querySelector('h2').textContent = 'New Work heading';
              }
              if (scenario === 'anchor retained') {
                const anchor = pane.lastElementChild;
                delete anchor.querySelector('article').dataset.responseAnnotationConversation;
                pane.replaceChildren(anchor, turn);
              } else if (scenario === 'mixed transcript') {
                const other = pane.firstElementChild.cloneNode(true);
                pane.replaceChildren(other, turn);
              } else pane.replaceChildren(turn);
              return scans;
            },
            { scenario, old, next },
          );
          await page.clock.runFor(1);
          const result = await page.evaluate(() => {
            const { scans, outlineContext, outlineItems } = window.__companionFloatingPanel.state;
            return { scans, owner: outlineContext?.sessionId, title: outlineItems[0]?.text };
          });
          assert.equal(result.owner, immediate ? next : old, scenario);
          assert.equal(result.scans - before, Number(immediate), scenario);
          if (immediate) assert.equal(result.title, 'New Work heading', scenario);
          else {
            await page.clock.runFor(250);
            assert.ok(
              (await page.evaluate(() => window.__companionFloatingPanel.state.scans)) > before,
              scenario,
            );
          }
        }
        assert.equal(await page.locator('.ProseMirror').innerText(), draft);
        assert.equal(await page.evaluate(() => window.submitCount), 0);
      },
      { virtualClock: true },
    ],
    [
      'Work never projects or generates from the prior reply during a keyed pane handoff',
      async (page) => {
        await mode(page, true);
        await pausePageClock(page);
        const editor = page.locator('.ProseMirror');
        const heading = page.locator('[data-view-body="outline"] [data-outline-id]');
        const initialDraft = 'Draft before switching';
        await editor.fill(initialDraft);
        await setReplyTimeline(page, 2);
        await page.clock.runFor(1800);
        await page.evaluate(() => {
          window.workbenchFixture.deferred = [];
          const template = document.querySelector('main').cloneNode(true);
          template
            .querySelectorAll('[data-palboo-outline-reply]')
            .forEach((button) => button.remove());
          window.workbenchFixture.originalPane = template;
        });
        await page.addScriptTag({
          path: fileURLToPath(new URL('../ui/codex/model.js', import.meta.url)),
        });
        const snapshot = () =>
          page.evaluate(() => window.__companionFloatingPanel.exportPanelState());
        const command = (options, source) =>
          page.evaluate(
            ({ options, source }) => {
              const panel = window.__companionFloatingPanel;
              return panel.panelCommand({ ...(source ?? panel.exportPanelState()), ...options }).ok;
            },
            { options, source },
          );
        const quickFill = { kind: 'quick-fill', index: 0, submit: true };
        for (const [index, variant] of [
          'latest clone',
          'historical clone',
          'remounted pane',
          'old annotation',
          'previous composer',
          'nested composer',
        ].entries()) {
          const a = 'keyed-a-' + index,
            b = 'keyed-b-' + index;
          await page.evaluate(
            ({ a, variant }) => {
              const root = document.querySelector('main');
              const template = window.workbenchFixture.originalPane.cloneNode(true);
              for (const article of template.querySelectorAll('article'))
                article.dataset.responseAnnotationConversation = a;
              root.dataset.threadId = a;
              root.replaceChildren(...template.children);
              if (variant === 'nested composer') root.append(document.querySelector('form'));
            },
            { a, variant },
          );
          await page.clock.runFor(1800);
          const original = await snapshot();
          assert.equal(original.context.sessionId, a);
          assert.equal(original.outlineItems[0].text, '第 2 条合成回复');
          await page.evaluate(
            ({ b, variant }) => {
              let root = document.querySelector('main');
              if (variant === 'remounted pane') {
                const copy = root.cloneNode(true);
                root.replaceWith(copy);
                root = copy;
              }
              const form = document.querySelector('form');
              const turns = root.querySelectorAll(':scope > [data-content-search-turn-key]');
              const clone =
                turns[variant === 'historical clone' ? 0 : turns.length - 1].cloneNode(true);
              if (variant !== 'old annotation')
                delete clone.querySelector('article').dataset.responseAnnotationConversation;
              if (variant === 'previous composer') {
                form.dataset.aboveComposerConversationId = root.dataset.threadId;
                clone.querySelector('article').dataset.responseAnnotationConversation = b;
                clone.querySelector('h2').textContent = 'B heading ' + b;
              }
              root.dataset.threadId = b;
              root.replaceChildren(clone);
              if (variant === 'nested composer') root.append(form);
            },
            { b, variant },
          );
          for (const elapsed of [251, 1700]) {
            await page.clock.runFor(elapsed);
            const pending = await snapshot();
            assert.equal(pending.outlineItems.length, 0, variant + ': retained A outline');
            if (variant === 'nested composer') {
              const fallback = await page.evaluate(() => {
                const target = window.__palbooModelControl.inputTarget({ includeTrigger: false });
                return [
                  target?.id,
                  target?.scope === document.querySelector('main'),
                  target?.root === target?.scope,
                ];
              });
              assert.deepEqual(fallback, [b, true, true]);
            }
            assert.equal(await heading.count(), 0, variant);
            assert.equal(await page.locator('[data-palboo-outline-reply]').count(), 0, variant);
            assert.equal(await command(quickFill, original), false, variant);
            assert.equal(await command({ kind: 'generate' }, pending), false, variant);
            assert.equal(await command(quickFill, pending), false, variant);
            assert.equal(await editor.innerText(), initialDraft);
            assert.equal(await page.evaluate(() => window.workbenchFixture.deferred.length), index);
            if (variant === 'latest clone' && elapsed === 251)
              assert.equal(
                await command({ kind: 'association', action: 'lock', sessionId: b }),
                true,
              );
          }
          await page.evaluate(
            ({ b, variant }) => {
              if (variant === 'previous composer')
                delete document.querySelector('form').dataset.aboveComposerConversationId;
              const article = document.querySelector('main article');
              article.querySelector('h2').textContent = 'B heading ' + b;
              if (variant !== 'latest clone' && variant !== 'historical clone')
                article.dataset.responseAnnotationConversation = b;
            },
            { b, variant },
          );
          await page.clock.runFor(1800);
          assert.equal(await heading.first().innerText(), 'B heading ' + b);
          assert.equal(await command({ kind: 'generate' }), true);
          const request = await page.evaluate(() => {
            const entry = window.workbenchFixture.deferred.at(-1);
            window.__companionDesktop.complete(entry.id, {
              items: [{ label: 'B', prompt: 'Suggestion for B', summary: 'Synthetic' }],
            });
            return entry.payload.request;
          });
          assert.equal(request.sessionId, b);
          assert.ok(request.lastAssistantMessage.includes('B heading ' + b));
          await page.clock.runFor(100);
          assert.equal(
            await page.evaluate(() => window.__companionFloatingPanel.state.prompts.length),
            1,
          );
          assert.equal(await command({ kind: 'fill', index: 0, submit: true }), true);
          assert.equal(await editor.innerText(), initialDraft + '\nSuggestion for B');
          assert.equal(await page.evaluate(() => window.submitCount), 0);
          await editor.fill(initialDraft);
          if (variant === 'latest clone')
            assert.equal(await command({ kind: 'association', action: 'follow' }), true);
        }
        await page.evaluate(() => {
          const root = document.querySelector('main');
          const panel = window.__companionFloatingPanel;
          panel.syncPanelPreferences(
            { ...panel.panelPreferences(), sidebarNewChat: true },
            100,
            false,
          );
          root.after(document.querySelector('form'));
          root.remove();
        });
        await page.clock.runFor(1800);
        await editor.press('End');
        await page.keyboard.insertText(' typed');
        assert.equal(await editor.innerText(), initialDraft + ' typed');
        const empty = await page.evaluate(() => {
          const panel = window.__companionFloatingPanel;
          const target = window.__palbooModelControl.inputTarget({ includeTrigger: false });
          const command = {
            ...panel.exportPanelState(),
            kind: 'quick-fill',
            index: 0,
            submit: true,
          };
          return {
            draftId: target?.id,
            accepted: panel.panelCommand(command).ok,
            prompt: panel.state.settings.quickPrompts[0].prompt,
          };
        });
        assert.match(empty.draftId, /^draft:/);
        assert.equal(empty.accepted, true);
        assert.equal(await editor.innerText(), initialDraft + ' typed\n' + empty.prompt);
        assert.equal(await page.evaluate(() => window.submitCount), 0);
      },
      { virtualClock: true },
    ],
    [
      'desktop Chat keeps a retained reply out of the next composer session until its transcript arrives',
      async (page) => {
        const draft = 'Synthetic draft kept across the handoff';
        await page.locator('.ProseMirror').fill(draft);
        const snapshot = () =>
          page.evaluate(() => {
            const state = window.__companionFloatingPanel.state;
            return {
              session: state.activeContext.sessionId,
              owner: state.outlineContext?.sessionId,
              title: state.outlineItems[0]?.text,
              buttons: document.querySelectorAll('[data-palboo-outline-reply]').length,
              sends: window.submitCount,
            };
          });
        for (const replacement of ['retained', 'cloned', 'remounted', 'both-remounted']) {
          for (const confirmation of ['new-key', 'new-answer', 'new-question', 'annotated']) {
            const key = `turn-"旧-${replacement}-${confirmation}`;
            await page.evaluate((key) => {
              const root = document.querySelector('.thread-scroll-container');
              const turn = root.querySelector('[data-content-search-turn-key]');
              root.removeAttribute('data-thread-id');
              turn
                .querySelectorAll('[data-response-annotation-conversation]')
                .forEach((node) => node.removeAttribute('data-response-annotation-conversation'));
              document.querySelector('form').dataset.aboveComposerConversationId = 'chat-a';
              turn.dataset.contentSearchTurnKey = key;
              turn.querySelector('h2').textContent = 'A answer ' + key;
              turn.querySelector('.user-bubble').textContent = 'Question ' + key;
              window.__companionFloatingPanel.scan();
            }, key);
            await page.clock.runFor(1700);
            assert.equal((await snapshot()).owner, 'chat-a');
            await page.evaluate((replacement) => {
              const root = document.querySelector('.thread-scroll-container');
              document.querySelector('form').dataset.aboveComposerConversationId = 'chat-b';
              if (replacement === 'cloned')
                root.replaceChildren(root.firstElementChild.cloneNode(true));
              if (replacement === 'both-remounted') {
                const form = document.querySelector('form');
                form.replaceWith(form.cloneNode(true));
              }
              if (replacement.endsWith('remounted')) root.replaceWith(root.cloneNode(true));
              document.querySelector('[data-palboo-outline-reply]')?.click();
              window.__companionFloatingPanel.scan();
            }, replacement);
            for (const elapsed of [0, 550, 1600]) {
              await page.clock.runFor(elapsed);
              const { session, owner, buttons, sends } = await snapshot();
              assert.equal(session, 'chat-b', 'composer follows the host immediately');
              assert.notEqual(
                owner,
                'chat-b',
                `${replacement}/${confirmation}: old answer was accepted`,
              );
              assert.equal(buttons, 0);
              assert.equal(sends, 0);
            }
            if (confirmation === 'annotated') {
              await page.evaluate(() => {
                const turn = document.querySelector('[data-content-search-turn-key]');
                const other = turn.cloneNode(true);
                other.dataset.contentSearchTurnKey = 'already-loaded-b';
                other.querySelector('article').dataset.responseAnnotationConversation = 'chat-b';
                turn.before(other);
                window.__companionFloatingPanel.scan();
              });
              await page.clock.runFor(550);
              assert.notEqual(
                (await snapshot()).owner,
                'chat-b',
                'another reply cannot confirm this one',
              );
              await page
                .locator('[data-content-search-turn-key="already-loaded-b"]')
                .evaluate((node) => node.remove());
            }
            await page.evaluate(
              ({ confirmation, key }) => {
                const turn = document.querySelector('[data-content-search-turn-key]');
                if (confirmation === 'new-key') turn.dataset.contentSearchTurnKey = key + '-new';
                if (confirmation === 'new-question')
                  turn.querySelector('.user-bubble').textContent = 'B question';
                if (confirmation === 'new-answer')
                  turn.querySelector('h2').textContent = 'B answer';
                if (confirmation === 'annotated')
                  turn.querySelector('article').dataset.responseAnnotationConversation = 'chat-b';
              },
              { confirmation, key },
            );
            await page.clock.runFor(1700);
            if (confirmation === 'new-question') {
              assert.notEqual(
                (await snapshot()).owner,
                'chat-b',
                'new question arrived before its answer',
              );
              await page.evaluate(() => {
                document.querySelector('article h2').textContent = 'B answer';
              });
              await page.clock.runFor(1700);
            }
            const recovered = await snapshot();
            assert.equal(
              recovered.owner,
              'chat-b',
              `${replacement}/${confirmation}: new source unavailable`,
            );
            assert.equal(
              recovered.title,
              ['new-answer', 'new-question'].includes(confirmation)
                ? 'B answer'
                : 'A answer ' + key,
            );
            assert.equal(recovered.buttons, 1);
            assert.equal(await page.locator('.ProseMirror').innerText(), draft);
            assert.equal(recovered.sends, 0);
          }
        }
      },
      { virtualClock: true },
    ],
    [
      'desktop Chat does not adopt a virtualized tail of the prior transcript when its last reply is gone',
      async (page) => {
        const editor = page.locator('.ProseMirror');
        await editor.fill('Draft for the visible composer');
        const read = () =>
          page.evaluate(() => {
            const s = window.__companionFloatingPanel.state;
            return {
              editor: s.activeContext.sessionId,
              owner: s.outlineContext?.sessionId,
              title: s.outlineItems[0]?.text,
              buttons: document.querySelectorAll('[data-palboo-outline-reply]').length,
            };
          });
        for (const clone of [false, true]) {
          for (const recovery of ['cancel', 'edit', 'confirm', 'new-turn']) {
            await page.evaluate(
              (prefix) => {
                const root = document.querySelector('main.thread-scroll-container');
                root.removeAttribute('data-thread-id');
                document.querySelector('form').dataset.aboveComposerConversationId = 'history-a';
                const template = root.querySelector('[data-content-search-turn-key]');
                root.replaceChildren(
                  ...['first', 'middle', 'last'].map((key) => {
                    const turn = template.cloneNode(true);
                    turn.dataset.contentSearchTurnKey = prefix + key;
                    turn
                      .querySelectorAll(
                        '[data-response-annotation-conversation],[data-palboo-outline-reply]',
                      )
                      .forEach((node) => {
                        if (node.hasAttribute('data-palboo-outline-reply')) node.remove();
                        else node.removeAttribute('data-response-annotation-conversation');
                      });
                    turn.querySelector('h2').textContent = 'A ' + key;
                    return turn;
                  }),
                );
                root.scrollTop = root.scrollHeight;
                window.__companionFloatingPanel.scan();
              },
              String(clone) + recovery,
            );
            await page.clock.runFor(1900);
            assert.equal((await read()).title, 'A last', String(clone) + recovery + ' initial');
            await page.evaluate((clone) => {
              const root = document.querySelector('main.thread-scroll-container');
              document.querySelector('form').dataset.aboveComposerConversationId = 'history-b';
              const rows = [...root.children].slice(0, 2);
              if (clone) root.replaceChildren(...rows.map((turn) => turn.cloneNode(true)));
              else root.lastElementChild.remove();
              root
                .querySelectorAll('[data-palboo-outline-reply]')
                .forEach((button) => button.remove());
              window.__companionFloatingPanel.scan();
            }, clone);
            await page.clock.runFor(1750);
            const pending = await read();
            assert.equal(pending.editor, 'history-b');
            assert.notEqual(pending.owner, 'history-b', 'old middle answer accepted');
            assert.equal(pending.buttons, 0);
            await page.evaluate((recovery) => {
              const root = document.querySelector('main.thread-scroll-container'),
                tail = root.lastElementChild;
              if (recovery === 'cancel')
                document.querySelector('form').dataset.aboveComposerConversationId = 'history-a';
              if (recovery === 'edit') tail.querySelector('h2').textContent = 'B middle';
              if (recovery === 'confirm')
                tail.querySelector('article').dataset.responseAnnotationConversation = 'history-b';
              if (recovery === 'new-turn') {
                const next = tail.cloneNode(true);
                next.dataset.contentSearchTurnKey = 'new';
                next.querySelector('h2').textContent = 'B new';
                root.replaceChildren(next);
              }
            }, recovery);
            await page.clock.runFor(2300);
            const restored = await read();
            assert.equal(
              restored.owner,
              recovery === 'cancel' ? 'history-a' : 'history-b',
              recovery,
            );
            assert.equal(
              restored.title,
              recovery === 'new-turn' ? 'B new' : recovery === 'edit' ? 'B middle' : 'A middle',
            );
            assert.equal(await editor.innerText(), 'Draft for the visible composer');
            assert.equal(await page.evaluate(() => window.submitCount), 0);
          }
        }
      },
      { virtualClock: true },
    ],
    [
      '大纲：App 普通 Chat 的嵌套角色和正文外操作栏复用现有工作台',
      async (page) => {
        await mode(page, true);
        await setReplyTimeline(page, 2);
        await page.evaluate(() => {
          const root = document.querySelector('.thread-scroll-container');
          window.nativeChatOriginal = root.innerHTML;
          root.removeAttribute('data-thread-id');
          [...root.querySelectorAll('[data-content-search-turn-key]')].forEach((turn, index) => {
            const row = turn.querySelector('.assistant-actions').cloneNode(true);
            row.classList.add('turn-action-controls');
            row.querySelectorAll('[data-palboo-outline-reply]').forEach((node) => node.remove());
            turn.className = '';
            turn.innerHTML = `<div class="group"><div class="shared-chat-messages">
              <div class="chat-user-block"><h4 class="sr-only" data-conversation-role="user">You said:</h4><h2>用户问题的标题不得进入回答目录</h2><p>问题 ${index + 1}</p><div class="turn-action-controls"><button aria-label="复制消息"></button><button aria-label="共享提示"></button><button aria-label="编辑消息"></button></div></div>
              <div class="chat-answer-block"><div data-chatgpt-search-unit-key="unit-${index}"><h4 class="sr-only" data-conversation-role="assistant">ChatGPT said:</h4><div class="markdownContent-native-chat"><h2>第 ${index + 1} 条合成回复</h2><p style="min-height:320px">原生普通 Chat 的回答正文，控制栏位于正文外，用户与回答共享 group。</p></div></div></div>
            </div></div>`;
            turn.firstElementChild.append(row);
          });
          const marker = document.createElement('div');
          marker.dataset.aboveComposerConversationId = 'native-chat-fixture';
          root.append(marker);
          document.querySelector('.ProseMirror').textContent = 'preserved native Chat draft';
          window.__companionFloatingPanel.scan();
        });
        await page.waitForFunction(
          () => document.querySelectorAll('[data-palboo-outline-reply]').length === 2,
          null,
          { timeout: 3000 },
        );
        assert.equal(await page.evaluate(() => Boolean(window.__palbooChatOutline)), false);
        assert.equal(
          await page.evaluate(() => window.__companionFloatingPanel.state.activeContext.sessionId),
          'native-chat-fixture',
        );
        assert.equal(
          await page.evaluate(() =>
            [...document.querySelectorAll('[data-palboo-outline-reply]')].every(
              (button) =>
                button.parentElement.querySelector('[aria-label="复制"]') &&
                !button.closest('.chat-answer-block'),
            ),
          ),
          true,
        );
        await page.locator(`[data-palboo-outline-reply="${replyKeys[1]}"]`).click();
        await expectReplySource(page, 1, { pinned: true });
        assert.equal((await items(page)).length, 1);
        await page.locator(`[data-palboo-outline-reply="${replyKeys[0]}"]`).click();
        await expectReplySource(page, 0, { historical: true });
        await page.evaluate((key) => {
          window.nativeCachedRow = document.querySelector(
            '[data-view-body="outline"] [data-outline-id]',
          );
          window.nativeDetachedTurn = document.querySelector(
            `[data-content-search-turn-key="${key}"]`,
          );
          window.nativeDetachedTurn.remove();
          window.__companionFloatingPanel.scan();
        }, replyKeys[0]);
        await expectReplySource(page, 0, { historical: true, mounted: false });
        assert.equal(
          await page.evaluate(
            () =>
              window.nativeCachedRow ===
              document.querySelector('[data-view-body="outline"] [data-outline-id]'),
          ),
          true,
        );
        await page.evaluate(() => {
          document.querySelector('.thread-scroll-container').prepend(window.nativeDetachedTurn);
          window.__companionFloatingPanel.scan();
        });
        await expectReplySource(page, 0, { historical: true });
        await page.locator('[data-view-body="outline"] [data-outline-id]').click();
        await page.waitForFunction(() =>
          document.querySelector('.chat-answer-block .companion-stepwise-outline-target-flash'),
        );
        assert.equal(await page.locator('.ProseMirror').innerText(), 'preserved native Chat draft');
        // Switching back to a local Work answer keeps the original adapter and native controls.
        await page.evaluate(() => {
          const root = document.querySelector('.thread-scroll-container');
          root.innerHTML = window.nativeChatOriginal;
          root.querySelectorAll('[data-palboo-outline-reply]').forEach((node) => node.remove());
          window.__companionFloatingPanel.scan();
        });
        await page.locator(`[data-palboo-outline-reply="${replyKeys[1]}"]`).click();
        await expectReplySource(page, 1, { pinned: true });
        assert.equal(await page.locator('.ProseMirror').innerText(), 'preserved native Chat draft');
      },
      { advanceInitialOutline: true },
    ],
    [
      '大纲：生成新回答时保留历史入口并允许阅读旧回答',
      async (page) => {
        await mode(page, true);
        await setReplyTimeline(page, 3);
        await expectReplySource(page, 2);
        for (const [label, history] of [
          ['停止生成', [0, 1]],
          ['Stop generating', [1, 0]],
        ]) {
          await page.evaluate((label) => {
            const stop = document.createElement('button');
            stop.id = 'outline-streaming-stop';
            stop.setAttribute('aria-label', label);
            stop.textContent = label;
            document.querySelector('.thread-scroll-container').append(stop);
            window.__companionFloatingPanel.scan();
          }, label);
          await page.waitForFunction(
            () => window.__companionFloatingPanel.state.scanStatus === 'not-ready',
          );
          assert.equal(await page.locator('[data-palboo-outline-reply]').count(), 2);
          assert.equal(
            await page.locator(`[data-palboo-outline-reply="${replyKeys[2]}"]`).count(),
            0,
          );
          const pending = page.locator('[data-view-body="outline"]');
          const waiting = pending.getByRole('status', { name: '正在刷新大纲…' });
          await waiting.waitFor();
          assert.equal((await waiting.textContent()).trim(), '');
          assert.equal(await pending.locator('[data-outline-id]').count(), 0);
          if (label === '停止生成') {
            const ring = waiting.locator('.csw-progress-ring');
            const arc = ring.locator('svg');
            assert.equal(await arc.count(), 1);
            assert.equal(await arc.isVisible(), false);
            assert.equal(await ring.evaluate((node) => node.offsetWidth), 18);
            await page.emulateMedia({ reducedMotion: 'no-preference' });
            await arc.waitFor({ state: 'visible' });
            const ringArc = await arc.elementHandle();
            try {
              const initial = await ringArc.evaluate(
                (svg) => svg.querySelector('path').transform.animVal.getItem(0).angle,
              );
              await page.waitForFunction(
                ({ svg, initial }) => {
                  const angle = svg.querySelector('path').transform.animVal.getItem(0).angle;
                  return Number.isFinite(angle) && angle !== initial;
                },
                { svg: ringArc, initial },
                { timeout: 2000 },
              );
            } finally {
              await ringArc.dispose();
            }
            await page.emulateMedia({ reducedMotion: 'reduce' });
            await arc.waitFor({ state: 'hidden' });
            assert.equal(await ring.isVisible(), true);
          }
          for (const index of history) {
            await page.locator(`[data-palboo-outline-reply="${replyKeys[index]}"]`).click();
            await expectReplySource(page, index, { historical: true });
            assert.equal(await pending.getByRole('status').count(), 0);
          }
          await page.evaluate(() => {
            document.querySelector('#outline-streaming-stop').remove();
            window.__companionFloatingPanel.scan();
          });
          await page.waitForFunction(
            () => document.querySelectorAll('[data-palboo-outline-reply]').length === 3,
          );
          await page.locator('[data-view-body="outline"] [data-outline-latest]').click();
          await expectReplySource(page, 2);
        }
      },
      { advanceInitialOutline: true },
    ],
    [
      '大纲：云端普通容器与侧聊双操作共存且忽略重复正文子单元',
      async (page) => {
        await mode(page, true);
        await setReplyTimeline(page, 2);
        await page.evaluate(() => {
          const root = document.querySelector('.thread-scroll-container');
          const panel = root.parentElement;
          panel.dataset.appShellFocusArea = 'right-panel';
          panel.setAttribute('role', 'tabpanel');
          panel.dataset.tabId = 'sidechat:outline-fixture';
          for (const turn of root.querySelectorAll('[data-content-search-turn-key]')) {
            turn.classList.remove('contents');
            turn.querySelector('h2').dataset.contentSearchTurnKey =
              turn.dataset.contentSearchTurnKey;
          }
          panel.querySelector('.ProseMirror').textContent = 'preserved draft';
          window.__palbooSideChat.refresh();
          window.__companionFloatingPanel.scan();
        });
        await page.waitForFunction(
          () => document.querySelectorAll('[data-palboo-side-chat=reply]').length === 4,
        );
        assert.equal(await page.locator('[data-palboo-outline-reply]').count(), 2);
        assert.equal(
          await page.evaluate(() =>
            [...document.querySelectorAll('[data-palboo-outline-reply]')].every(
              (b) => b.parentElement.querySelectorAll('[data-palboo-side-chat=reply]').length === 2,
            ),
          ),
          true,
        );
        await page.locator(`[data-palboo-outline-reply="${replyKeys[0]}"]`).click();
        await expectReplySource(page, 0, { historical: true });
        assert.equal(await page.locator('.ProseMirror').innerText(), 'preserved draft');
        await page.evaluate(() => {
          document.querySelectorAll('h4.sr-only').forEach((node) => node.remove());
          window.__palbooSideChat.refresh();
          window.__companionFloatingPanel.scan();
        });
        assert.equal(await page.locator('[data-palboo-outline-reply]').count(), 0);
        assert.equal(await page.locator('[data-palboo-side-chat=reply]').count(), 0);
      },
      { advanceInitialOutline: true },
    ],
    [
      '大纲：目录入口与新版回答操作栏同排并沿用宿主按钮样式',
      async (page) => {
        await mode(page, true);
        await setAnswer(page, '<h2>目录入口验收</h2><p>这是一条合成回答。</p>');
        await page.addStyleTag({
          content: `.fixture-actions{display:flex;align-items:center;gap:2px}
            .fixture-actions .fixture-native-action{display:flex;align-items:center;justify-content:center;width:26px;height:26px;min-height:0;padding:4px;margin:0;border:1px solid transparent;border-radius:10px;background:transparent;color:var(--fixture-action-color);cursor:pointer}
            .fixture-native-action:hover{background:var(--fixture-action-hover)}
            .fixture-native-action:focus-visible{outline:2px solid currentColor}
            @layer host{.fixture-native-icon{width:16px;height:16px;fill:lime;stroke:hotpink;stroke-width:6px}}`,
        });
        for (const english of [false, true]) {
          for (const dark of [false, true]) {
            await page.evaluate(
              ({ english, dark }) => {
                const reply = document.querySelector('[data-message-author-role="assistant"]');
                reply.style.setProperty('--fixture-action-color', dark ? '#999' : '#666');
                reply.style.setProperty('--fixture-action-hover', dark ? '#333' : '#eee');
                reply.querySelector('.assistant-actions')?.remove();
                const actions = document.createElement('div');
                actions.className = 'assistant-actions turn-action-controls';
                const labels = english
                  ? ['Copy', 'Give feedback', 'Read aloud', 'More actions']
                  : ['复制', '评价回复', '朗读', '更多操作'];
                actions.innerHTML = `<div class="fixture-actions">${labels
                  .map(
                    (label) =>
                      `<button class="fixture-native-action" aria-label="${label}"><svg class="fixture-native-icon" viewBox="0 0 24 24"></svg></button>`,
                  )
                  .join('')}</div><span>14:02</span>`;
                reply.append(actions);
                window.__companionFloatingPanel.scan();
              },
              { english, dark },
            );
            const button = page.locator('[data-palboo-outline-reply]');
            await button.waitFor();
            await button.scrollIntoViewIfNeeded();
            const metrics = await button.evaluate((button) => {
              const group = document.querySelector('.fixture-actions');
              const buttons = [...group.querySelectorAll('button')];
              const read = (node) => {
                const r = node.getBoundingClientRect(),
                  s = getComputedStyle(node);
                const icon = node.querySelector('svg').getBoundingClientRect();
                return {
                  x: r.x,
                  y: r.y,
                  width: r.width,
                  height: r.height,
                  color: s.color,
                  padding: s.padding,
                  radius: s.borderRadius,
                  icon: [icon.width, icon.height],
                };
              };
              const glyph = button.querySelector('svg');
              const path = getComputedStyle(glyph.querySelector('path'));
              return {
                sameRow: button.parentElement === group,
                count: document.querySelectorAll('[data-palboo-outline-reply]').length,
                glyph: glyph.getAttribute('data-icon'),
                paint: {
                  fill: path.fill,
                  stroke: path.stroke,
                  width: path.strokeWidth,
                  cap: path.strokeLinecap,
                  join: path.strokeLinejoin,
                },
                reference: read(buttons[0]),
                previous: read(buttons.at(-2)),
                actual: read(button),
                next: read(buttons[1]),
              };
            });
            assert.equal(metrics.sameRow, true);
            assert.equal(metrics.count, 1);
            assert.equal(metrics.glyph, 'feature-outline');
            assert.deepEqual(metrics.paint, {
              fill: 'none',
              stroke: metrics.reference.color,
              width: '1.8px',
              cap: 'round',
              join: 'round',
            });
            for (const key of ['y', 'width', 'height', 'color', 'padding', 'radius', 'icon'])
              assert.deepEqual(metrics.actual[key], metrics.reference[key], key);
            assert.ok(
              Math.abs(
                metrics.actual.x -
                  metrics.previous.x -
                  metrics.previous.width -
                  (metrics.next.x - metrics.reference.x - metrics.reference.width),
              ) < 0.5,
            );
            await button.hover();
            assert.equal(
              await button.evaluate((b) => getComputedStyle(b).backgroundColor),
              dark ? 'rgb(51, 51, 51)' : 'rgb(238, 238, 238)',
            );
            await button.focus();
            await button.press('Enter');
            await page
              .locator('[data-view-body="outline"]')
              .getByRole('button', { name: '目录入口验收' })
              .waitFor();
          }
        }
        // A temporarily missing action row must not leave a separate line below the reply.
        await page.evaluate(() => {
          document.querySelector('.assistant-actions').remove();
          window.__companionFloatingPanel.scan();
        });
        await page.waitForFunction(() => !document.querySelector('[data-palboo-outline-reply]'));
      },
      { advanceInitialOutline: true },
    ],
    [
      '大纲：选择旧回复，定位原文，返回底部后恢复自动跟随',
      async (page) => {
        await mode(page, true);
        await setAnswer(
          page,
          '<h2 data-outline-fixture="old">旧回复的正式标题</h2>' + paragraphs(4),
        );
        await page.evaluate(() => {
          const turn = document.querySelector('[data-content-search-turn-key]');
          const newer = turn.cloneNode(true);
          newer.setAttribute('data-content-search-turn-key', 'turn-0002');
          newer
            .querySelectorAll('[data-palboo-outline-reply]')
            .forEach((button) => button.remove());
          const answer = newer.querySelector('#answer');
          answer.id = 'answer-new';
          answer.innerHTML = '<h2>新回复的正式标题</h2><p>这是一条较新的合成回答。</p>';
          turn.after(newer);
          window.__companionFloatingPanel.scan();
        });
        const outline = page.locator('[data-view-body="outline"]');
        await outline.getByRole('button', { name: '新回复的正式标题' }).waitFor();
        const oldButton = page.locator('[data-palboo-outline-reply="turn-0001"]');
        await oldButton.click();
        await outline.getByRole('button', { name: '旧回复的正式标题' }).waitFor();
        await oldButton.and(page.locator('[aria-pressed="true"]')).waitFor();
        assert.equal(await oldButton.getAttribute('aria-pressed'), 'true');
        await checkTargets(page, await items(page));

        await page.evaluate(() => {
          document.querySelector('#answer-new h2').textContent = '更新后的最新回答';
          window.__companionFloatingPanel.scan();
        });
        await page.waitForFunction(() => {
          const view = window.__companionFloatingPanel.exportPanelState();
          return (
            view.context.assistantMessageId === 'turn:turn-0002' &&
            view.outlineHistorical &&
            view.outlineItems[0]?.text === '旧回复的正式标题'
          );
        });
        await page.evaluate(() => {
          const old = document.querySelector('[data-content-search-turn-key="turn-0001"]');
          const next = old.nextElementSibling;
          old.remove();
          window.addEventListener(
            'fixture-remount-old-reply',
            () => {
              next.before(old);
              window.__companionFloatingPanel.scan();
            },
            { once: true },
          );
        });
        await page.waitForFunction(
          () => window.__companionFloatingPanel.state.outlineStatus === 'unavailable',
        );
        assert.equal(
          await outline.getByRole('button', { name: '旧回复的正式标题' }).isDisabled(),
          true,
        );
        await page.evaluate(() => window.dispatchEvent(new Event('fixture-remount-old-reply')));
        await page.waitForFunction(
          () => window.__companionFloatingPanel.state.outlineStatus === 'ready',
        );
        await page.waitForFunction(() => {
          const button = document.querySelector('[data-view-body="outline"] button');
          return Boolean(button && !button.disabled);
        });
        await outline.getByRole('button', { name: '旧回复的正式标题' }).waitFor();
        await page.locator('.thread-scroll-container').evaluate((root) => {
          root.scrollTop = root.scrollHeight;
        });
        await outline.getByRole('button', { name: '恢复自动跟随' }).click();
        await outline.getByRole('button', { name: '更新后的最新回答' }).waitFor();
        assert.equal(await outline.getByRole('button', { name: '恢复自动跟随' }).count(), 0);
      },
      { advanceInitialOutline: true },
    ],
    [
      '大纲：三条回复标识的六种排列都跟随聊天里的末轮',
      async (page) => {
        await mode(page, true);
        const orders = replyKeys.flatMap((latest) => {
          const [first, second] = replyKeys.filter((key) => key !== latest);
          return [
            [first, second, latest],
            [second, first, latest],
          ];
        });
        const outline = page.locator('[data-view-body="outline"]');
        const controls = page.locator('[data-palboo-outline-reply]');
        for (const [index, keys] of orders.entries()) {
          const session = `outline-permutation-${index}`;
          await setReplyTimeline(page, keys.length, { keys, session });
          await page.waitForFunction(
            ({ session, message }) => {
              const { outlineContext, outlineHistorical, outlineStatus } =
                window.__companionFloatingPanel.state;
              return (
                outlineContext?.sessionId === session &&
                outlineContext.assistantMessageId === message &&
                !outlineHistorical &&
                outlineStatus === 'ready'
              );
            },
            { session, message: `turn:${keys.at(-1)}` },
          );
          const latest = outline.getByRole('button', { name: '第 3 条合成回复' });
          await latest.waitFor();
          assert.equal(await latest.isEnabled(), true, session);
          assert.equal(await outline.locator('[data-outline-latest]').count(), 0, session);
          assert.deepEqual(
            await controls.evaluateAll((buttons) =>
              buttons.map((button) => button.dataset.palbooOutlineReply),
            ),
            keys,
          );
        }
      },
      { advanceInitialOutline: true },
    ],
    [
      '大纲：乱序 UUID 的自动跟随、手选最新与历史返回使用相同轮次',
      async (page) => {
        await mode(page, true);
        await setReplyTimeline(page, 2);
        await expectReplySource(page, 1);
        await page.locator(`[data-palboo-outline-reply="${replyKeys[1]}"]`).click();
        await expectReplySource(page, 1, { pinned: true });
        await page.locator(`[data-palboo-outline-reply="${replyKeys[0]}"]`).click();
        await expectReplySource(page, 0, { historical: true });
        await page.locator('[data-view-body="outline"] [data-outline-latest]').click();
        await expectReplySource(page, 1);

        // 在已有缓存之后出现更小的 ID，也必须继续自动跟随。
        await setReplyTimeline(page, 3);
        await expectReplySource(page, 2);
        const projected = await page.evaluate(() => {
          const panel = window.__companionFloatingPanel;
          const state = panel.exportPanelState();
          return {
            historical: state.outlineHistorical,
            result: panel.panelCommand({
              ...state,
              kind: 'outline-jump',
              id: state.outlineItems[0].id,
            }),
          };
        });
        assert.equal(projected.historical, false);
        assert.equal(projected.result.ok, true);

        const popout = await createPopout(page, true);
        try {
          const view = popout.page.locator('[data-view-body="outline"]');
          assert.equal(await view.locator('[data-outline-latest]').count(), 0);
          await page.locator(`[data-palboo-outline-reply="${replyKeys[0]}"]`).click();
          await expectReplySource(page, 0, { historical: true });
          popout.projection.snapshot = await page.evaluate(() =>
            window.__companionFloatingPanel.exportPanelState(),
          );
          await project(popout.page, popout.projection, false);
          await popout.page.exposeFunction('outlineHostCommand', (command) =>
            page.evaluate(
              (command) => window.__companionFloatingPanel.panelCommand(command),
              command,
            ),
          );
          await popout.page.evaluate(() => {
            window.__companionPopout.request = async (path, { command }) =>
              path === 'command' ? window.outlineHostCommand(command) : { ok: false };
          });
          await view.locator('[data-outline-latest]').click();
          await expectReplySource(page, 2);
          popout.projection.snapshot = await page.evaluate(() =>
            window.__companionFloatingPanel.exportPanelState(),
          );
          await project(popout.page, popout.projection, false);
          await view.getByRole('button', { name: '第 3 条合成回复' }).waitFor();
          assert.equal(await view.locator('[data-outline-latest]').count(), 0);
          assert.deepEqual(popout.errors, []);
        } finally {
          await popout.page.close();
        }
      },
      { advanceInitialOutline: true },
    ],
    [
      '大纲：乱序 UUID 的最新回复卸载、历史回挂载及正文重新加载',
      async (page) => {
        await mode(page, true);
        await setReplyTimeline(page, 2);
        await expectReplySource(page, 1);
        await page.evaluate(() => {
          const root = document.querySelector('.thread-scroll-container');
          window.outlineUnmountedHeading = window.__companionFloatingPanel.state.outlineItems[0].id;
          window.outlineUnmountedTurn = root.lastElementChild;
          window.outlineUnmountedTurn.remove();
          const old = root.firstElementChild.cloneNode(true);
          old.querySelectorAll('[data-palboo-outline-reply]').forEach((node) => node.remove());
          root.firstElementChild.replaceWith(old);
          window.__companionFloatingPanel.scan();
        });
        await expectReplySource(page, 1, { mounted: false });
        const unavailableJump = await page.evaluate(() => {
          const panel = window.__companionFloatingPanel;
          const state = panel.exportPanelState();
          return panel.panelCommand({
            ...state,
            kind: 'outline-jump',
            id: window.outlineUnmountedHeading,
          });
        });
        assert.equal(unavailableJump.ok, false, '卸载的最新回复不能定位到旧回复');
        await page.locator(`[data-palboo-outline-reply="${replyKeys[0]}"]`).click();
        await expectReplySource(page, 0, { historical: true });
        await page.locator('[data-view-body="outline"] [data-outline-latest]').click();
        await expectReplySource(page, 1, { mounted: false, cached: false });

        await page.evaluate(() => {
          const root = document.querySelector('.thread-scroll-container');
          const turn = window.outlineUnmountedTurn.cloneNode(true);
          turn.querySelectorAll('[data-palboo-outline-reply]').forEach((node) => node.remove());
          window.outlineUnmountedTurn = null;
          root.append(turn);
          window.__companionFloatingPanel.scan();
        });
        await expectReplySource(page, 1);
        await page.locator(`[data-palboo-outline-reply="${replyKeys[1]}"]`).click();
        await expectReplySource(page, 1, { pinned: true });
        await page.evaluate(() => {
          const turn = document.querySelector('.thread-scroll-container').lastElementChild;
          window.outlineUnmountedAnswer = turn.querySelector(
            '[data-message-author-role="assistant"]',
          );
          window.outlineUnmountedAnswer.remove();
          window.__companionFloatingPanel.scan();
        });
        await expectReplySource(page, 1, { mounted: false, pinned: true });
        await page.evaluate(() => {
          const reply = window.outlineUnmountedAnswer;
          reply.querySelector('[data-markdown-text-style]').replaceChildren();
          document.querySelector('.thread-scroll-container').lastElementChild.append(reply);
          window.outlineUnmountedAnswer = null;
          window.__companionFloatingPanel.scan();
        });
        await page.waitForFunction(
          () => window.__companionFloatingPanel.state.scanStatus === 'no-assistant-message',
        );
        assert.equal(await page.locator('[data-view-body="outline"] [data-outline-id]').count(), 0);
        await page.locator('[data-view-body="outline"] [data-outline-latest]').click();
        await setReplyTimeline(page, 3);
        await expectReplySource(page, 2);
      },
      { advanceInitialOutline: true },
    ],
    [
      '大纲：乱序 UUID 的未知历史窗口不替换已确认最新回复',
      async (page) => {
        await mode(page, true);
        await setReplyTimeline(page, 2);
        await expectReplySource(page, 1);
        await page.evaluate(() => {
          const root = document.querySelector('.thread-scroll-container');
          const historical = root.firstElementChild.cloneNode(true);
          historical.setAttribute(
            'data-content-search-turn-key',
            '77777777-7777-4777-8777-777777777777',
          );
          historical
            .querySelectorAll('[data-palboo-outline-reply]')
            .forEach((node) => node.remove());
          const virtualSpace = document.createElement('div');
          virtualSpace.style.height = '4000px';
          root.replaceChildren(historical, virtualSpace);
          root.scrollTop = 0;
          window.__companionFloatingPanel.scan();
        });
        await expectReplySource(page, 1, { mounted: false });
        await page.evaluate((key) => {
          const root = document.querySelector('.thread-scroll-container');
          const latest = root.firstElementChild.cloneNode(true);
          latest.setAttribute('data-content-search-turn-key', key);
          latest.querySelectorAll('[data-palboo-outline-reply]').forEach((node) => node.remove());
          latest.querySelector('h2').textContent = '第 3 条合成回复';
          root.replaceChildren(latest);
          root.scrollTop = root.scrollHeight;
          window.__companionFloatingPanel.scan();
        }, replyKeys[2]);
        await expectReplySource(page, 2);
      },
      { advanceInitialOutline: true },
    ],
    ...outlineContentCases(mode),
  ];
}

// These examples exercise the result after the answer settles. Run the real
// scheduled callbacks for each replacement, then verify the actual source hash.
function outlineContentCases(mode) {
  const settledAnswer = (page, html) => setAnswer(page, html, true);
  return [
    [
      '大纲：新版角色属性和隐藏打印标签、旧版中英文标签均识别回答',
      async (page) => {
        await mode(page, true);
        const variants = [
          { attribute: true, user: '未知本地化名称', assistant: '未知本地化名称' },
          { attribute: false, user: '你说：', assistant: 'ChatGPT 说：' },
          { attribute: false, user: 'You said:', assistant: 'Codex said:' },
          { attribute: false, user: 'You said:', assistant: 'Assistant:' },
        ].flatMap((labels) =>
          ['none', 'hidden', 'aria-hidden', 'class', 'print'].map((print) => ({
            ...labels,
            print,
          })),
        );
        for (const [index, variant] of variants.entries()) {
          await page.evaluate(
            ({ index, variant }) => {
              const turn = document.querySelector('[data-content-search-turn-key]');
              turn.setAttribute('data-content-search-turn-key', `turn-label-${index}`);
              for (const role of ['user', 'assistant']) {
                const label = turn.querySelector(`[data-message-author-role="${role}"] h4.sr-only`);
                if (variant.attribute) label.setAttribute('data-conversation-role', role);
                else label.removeAttribute('data-conversation-role');
                label.replaceChildren(document.createTextNode(variant[role]));
                if (variant.print !== 'none') {
                  const hidden = document.createElement('span');
                  if (variant.print === 'class' || variant.print === 'print')
                    hidden.className = 'hidden print:inline';
                  if (variant.print === 'aria-hidden' || variant.print === 'print')
                    hidden.setAttribute('aria-hidden', 'true');
                  if (variant.print === 'hidden') hidden.hidden = true;
                  hidden.textContent = role === 'user' ? 'You' : 'ChatGPT';
                  label.append(hidden);
                }
              }
            },
            { index, variant },
          );
          await settledAnswer(page, `<h2 data-outline-fixture="0">原文标题</h2>${paragraphs(3)}`);
          assert.equal((await items(page)).length, 1);
          assert.equal(
            await page.evaluate(() => {
              const state = window.__companionFloatingPanel.state;
              return !!state.latestTurnAnchor?.userText && !!state.latestTurnAnchor?.assistantText;
            }),
            true,
          );
          await checkTargets(page, await items(page));
        }
        // 明确的未知角色不能被旧标签文字误认成 assistant。
        await page.evaluate(() => {
          const turn = document.querySelector('[data-content-search-turn-key]');
          turn.setAttribute('data-content-search-turn-key', 'turn-label-z');
          turn
            .querySelector('[data-message-author-role="assistant"] h4')
            .setAttribute('data-conversation-role', 'tool');
          window.__companionFloatingPanel.scan();
        });
        await page.waitForFunction(
          () => window.__companionFloatingPanel.state.scanStatus === 'no-assistant-message',
        );
        assert.deepEqual(await items(page), []);
      },
    ],
    [
      '大纲：长度不均的自然段保留导航与实际定位',
      async (page) => {
        await mode(page, true);
        for (const lengths of [
          [400, 800],
          [800, 400],
          [600, 600],
          [120, 1080],
        ]) {
          await settledAnswer(
            page,
            lengths
              .map(
                (length, index) =>
                  `<p data-outline-fixture="${index}">${String.fromCharCode(0x7532 + index).repeat(length - 1)}。</p>`,
              )
              .join(''),
          );
          const result = await items(page);
          assert.deepEqual(
            result.map((item) => item.target),
            ['0', '1'],
          );
          await checkTargets(page, result);
        }
      },
    ],
    [
      '大纲：相同首句及截断前缀保留不同正文，标签唯一且定位各自段落',
      async (page) => {
        await mode(page, true);
        for (const prefix of ['这一部分需要单独检查。', '共同的长前缀'.repeat(16)]) {
          await settledAnswer(
            page,
            Array.from(
              { length: 6 },
              (_, index) =>
                `<p data-outline-fixture="${index}">${prefix}${String.fromCharCode(0x7532 + index).repeat(700)}</p>`,
            ).join(''),
          );
          const result = await items(page);
          assert.equal(result.length, 6);
          assert.equal(new Set(result.map((item) => item.text)).size, 6);
          assert.ok(result.every((item) => Array.from(item.text).length <= 56));
          await checkTargets(page, result);
        }
      },
    ],
    [
      '大纲：跨正文块优先使用正式标题，无正式标题时才使用编号加粗',
      async (page) => {
        await mode(page, true);
        await page.locator('#answer').evaluate((node) => node.classList.remove('markdown'));
        const section = (index) =>
          `<p data-outline-fixture="${index}"><strong>${index}. 检查第 ${index} 项</strong></p><p>${body}</p>`;
        const block = (html) => `<div class="markdown">${html}</div>`;
        const blocks = [
          block(section(1)),
          block('<h2 data-outline-fixture="2"><strong>整体接入方案</strong></h2>'),
          block(
            section(3) + '<div class="prose"><h3 data-outline-fixture="4">验证与交付</h3></div>',
          ),
        ];
        for (const first of [0, 1, 2]) {
          for (const second of [0, 1, 2].filter((index) => index !== first)) {
            const order = [first, second, 3 - first - second];
            await settledAnswer(page, order.map((index) => blocks[index]).join(''));
            const result = await items(page);
            assert.deepEqual(
              result.map((item) => [item.target, item.kind]),
              order.filter((i) => i !== 0).map((i) => [String(i * 2), 'semantic']),
              JSON.stringify(order),
            );
            await checkTargets(page, result);
          }
        }

        await settledAnswer(page, block(section(1)) + block(section(3)));
        const result = await items(page);
        assert.deepEqual(
          result.map((item) => [item.target, item.kind]),
          [
            ['1', 'pseudo'],
            ['3', 'pseudo'],
          ],
        );
        await checkTargets(page, result);
      },
    ],
    [
      '大纲：无标题中英文长回答只补少量段落，点击与键盘准确定位',
      async (page) => {
        await mode(page, true);
        for (const english of [false, true]) {
          await settledAnswer(page, paragraphs(18, english));
          const result = await items(page);
          assert.ok(result.length >= 2 && result.length <= 6);
          assert.ok(result.every((item) => item.kind === 'paragraph'));
          assert.equal(new Set(result.map((item) => item.text)).size, result.length);
          assert.equal(new Set(result.map((item) => item.target)).size, result.length);
          assert.equal(result[0].target, '0');
          const chosen = result.at(-1);
          const row = page.locator(`[data-view-body="outline"] [data-outline-id="${chosen.id}"]`);
          if (english) await row.press('Enter');
          else await row.click();
          assert.equal(
            await page
              .locator('#answer .companion-stepwise-outline-target-flash')
              .getAttribute('data-outline-fixture'),
            chosen.target,
          );
          await page.waitForFunction((target) => {
            const element = document.querySelector(`#answer [data-outline-fixture="${target}"]`);
            const viewport = document
              .querySelector('.thread-scroll-container')
              .getBoundingClientRect();
            const rect = element.getBoundingClientRect();
            return rect.top >= viewport.top && rect.top < viewport.bottom;
          }, chosen.target);
        }
      },
    ],
    [
      '大纲：原文标题包括短标题与单标题优先，不混入段落入口',
      async (page) => {
        await settledAnswer(
          page,
          `<h2>成本</h2>${paragraphs(5)}<h3>细节</h3>${paragraphs(4, true)}`,
        );
        assert.deepEqual(
          (await items(page)).map(({ text, kind }) => [text, kind]),
          [
            ['成本', 'semantic'],
            ['细节', 'semantic'],
          ],
        );
        await settledAnswer(page, `<h2>原文唯一标题</h2>${paragraphs()}`);
        assert.deepEqual(
          (await items(page)).map((item) => item.text),
          ['原文唯一标题'],
        );
      },
    ],
    [
      '大纲：列表表格与短引导句同组，重复段落与代码不产生重复入口',
      async (page) => {
        const section = (index) => `<div>
          <p data-outline-fixture="${index}">这里列出第 ${index} 组材料：</p>
          <ul><li><p>${body}</p></li><li><p>${body}</p></li></ul>
          <table><tbody><tr><td><p>${body}</p></td></tr></tbody></table>
          <pre><code>${'const synthetic = 1;\n'.repeat(10)}</code></pre>
        </div>`;
        await settledAnswer(page, [0, 1, 1, 2, 3, 4, 5].map(section).join(''));
        const result = await items(page);
        assert.ok(result.length >= 2 && result.length <= 6);
        assert.ok(result.every((item) => item.target !== null && item.text.startsWith('这里列出')));
        assert.equal(new Set(result.map((item) => item.text)).size, result.length);
        assert.equal(
          await page
            .locator(
              '#answer li [data-companion-stepwise-outline-id], #answer td [data-companion-stepwise-outline-id]',
            )
            .count(),
          0,
        );
      },
    ],
    [
      '大纲：短回答与代码空态不强行补导航',
      async (page) => {
        await settledAnswer(page, '<p>第一段是简短的确认。</p><p>第二段补充一个小细节。</p>');
        assert.deepEqual(await items(page), []);
        await settledAnswer(page, `<pre><code>${'const synthetic = 1;\n'.repeat(80)}</code></pre>`);
        assert.deepEqual(await items(page), []);
        await settledAnswer(
          page,
          `<h2 hidden>隐藏标题</h2><p>单独一个自然段没有可供分组的边界。${body.repeat(3)}</p>`,
        );
        assert.deepEqual(await items(page), []);
      },
    ],
    [
      '大纲：重挂载可定位，正文、轮次或聊天身份变化拒绝旧命令',
      async (page) => {
        await settledAnswer(page, paragraphs());
        const rebuilt = await page.evaluate(() => {
          const panel = window.__companionFloatingPanel;
          const source = panel.exportPanelState();
          const item = panel.state.outlineItems.at(-1);
          const target = item.el.getAttribute('data-outline-fixture');
          const answer = document.querySelector('#answer');
          answer.innerHTML = answer.innerHTML;
          const reply = panel.panelCommand({ ...source, kind: 'outline-jump', id: item.id });
          return {
            ok: reply.ok,
            target,
            actual: answer
              .querySelector('.companion-stepwise-outline-target-flash')
              ?.getAttribute('data-outline-fixture'),
          };
        });
        assert.equal(rebuilt.ok, true);
        assert.equal(rebuilt.actual, rebuilt.target);

        for (const change of ['turn', 'text', 'chat']) {
          if (change === 'chat') await settledAnswer(page, paragraphs(14));
          const result = await page.evaluate((change) => {
            const panel = window.__companionFloatingPanel;
            const source = panel.exportPanelState();
            const item =
              change === 'text' ? panel.state.outlineItems.at(-1) : panel.state.outlineItems[0];
            if (change === 'turn') {
              document.querySelector(
                '[data-content-search-turn-key]',
              ).dataset.contentSearchTurnKey = 'turn-0002';
            } else if (change === 'text') {
              // Same label prefix, different text at the very end of the paragraph.
              item.el.append(document.createTextNode(' 此段末尾已有新内容。'));
            } else {
              document.querySelector('.thread-scroll-container').dataset.sessionId =
                'another-outline-chat';
              document.querySelector(
                '[data-response-annotation-conversation]',
              ).dataset.responseAnnotationConversation = 'another-outline-chat';
            }
            return panel.panelCommand({ ...source, kind: 'outline-jump', id: item.id });
          }, change);
          assert.equal(result.ok, false, change);
          if (change === 'turn') {
            await page.evaluate(() => window.__companionFloatingPanel.scan());
            await page.waitForFunction(() => {
              const s = window.__companionFloatingPanel.state;
              return (
                s.outlineStatus === 'ready' &&
                s.outlineContext?.assistantMessageId === s.activeContext.assistantMessageId
              );
            });
            const current = await page.evaluate(() => {
              const panel = window.__companionFloatingPanel;
              return panel.panelCommand({
                ...panel.exportPanelState(),
                kind: 'outline-jump',
                id: panel.state.outlineItems[0].id,
              });
            });
            assert.equal(current.ok, true);
          }
        }
      },
    ],
  ].map(([name, run]) => [name, run, { virtualClock: true }]);
}
