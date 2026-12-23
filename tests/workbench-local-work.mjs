/*
 * [INPUT]: 真实 Work bundle、合成本机 Rspack 模块、已提交 scope 与受控的生成桥。
 * [OUTPUT]: 核验本地问答、虚拟卸载、历史与页面增补、定位、过期本机回读的扫描隔离、事件取消、等待本轮完成及云端交付竞态。
 * [POS]: workbench 浏览器回归；测试模型与聊天均来自内存夹具。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
 */
import assert from 'node:assert/strict';
import { addSecondChat } from './workbench-binding.mjs';

async function installLocal(page, implicitHost = false) {
  await page.evaluate((implicitHost) => {
    window.workbenchFixture.deferred = [];
    const root = document.querySelector('main.thread-scroll-container');
    const scope = {
      value: {
        routeKind: 'local-thread',
        conversationId: root.dataset.threadId,
        hostId: implicitHost ? null : 'local',
        routeConversationId: root.dataset.threadId,
        pathname: '/local/' + root.dataset.threadId,
      },
      node: {},
      scope: {},
      get() {},
      set() {},
    };
    const fiber = { memoizedProps: { value: scope } };
    const top = { child: fiber };
    top.stateNode = { current: top };
    fiber.return = top;
    root.__reactFiber$test = fiber;
    const f = (window.workSource = {
      reads: 0,
      scope,
      id: 'unmounted-latest',
      text: '# **Local title**\n\n```js\n# ignored\n```\n\nSecond title\n---\n',
      question: 'complete original question\n    keep indent',
      status: 'completed',
      disposals: 0,
    });
    f.rpc = {
      ...(implicitHost && {
        getThreadExecutionState: () => ({ inProgress: f.status === 'inProgress' }),
      }),
      getLatestTurnMessages(id) {
        f.reads++;
        if (id !== scope.value.conversationId) throw Error('wrong source');
        return {
          turnId: f.id,
          status: f.status,
          response: f.text,
          input: [{ type: 'text', text: f.question }],
          [Symbol.dispose]: () => {
            f.disposals++;
          },
        };
      },
      listThreadTurns(id, options) {
        if (options.itemsView !== 'notLoaded') throw Error('Unexpected history read');
        return { response: { data: [{ id: 'turn-0001', status: 'completed' }] } };
      },
      listThreadItems(id, key) {
        if (key !== 'turn-0001') throw Error('Unexpected turn');
        return {
          items: [{ type: 'agentMessage', phase: 'final_answer', text: '## Historical Markdown' }],
        };
      },
    };
    const runtime = () => {};
    runtime.m = {};
    runtime.c = { Dgwo: { exports: { V: (s, host) => s === scope && host === 'local' && f.rpc } } };
    f.runtime = runtime;
    const src = 'app://-/assets/palboo-work-fixture.js';
    const map = document.createElement('script');
    map.type = 'importmap';
    map.textContent = JSON.stringify({
      imports: {
        [src]: 'data:text/javascript,export const __webpack_require__=window.workSource.runtime',
      },
    });
    document.head.append(map);
    const script = document.createElement('script');
    script.type = 'application/json';
    script.src = src;
    document.head.append(script);
    window.__companionFloatingPanel.scan();
  }, implicitHost);
}

async function publishPreviousSuggestion(page) {
  await page.evaluate(async () => {
    const fixture = window.workbenchFixture;
    fixture.deferred ??= [];
    const patch = { generationMode: 'auto' };
    Object.assign(fixture.settings, patch);
    await window.__companionFloatingPanel.syncSettings(patch);
  });
  await page.waitForFunction(() => window.workbenchFixture.deferred.length === 1);
  await page.evaluate(() =>
    window.__companionDesktop.complete(window.workbenchFixture.deferred[0].id, {
      items: [{ label: '上一轮建议', prompt: '上一轮建议正文' }],
    }),
  );
  await page.getByRole('button', { name: '上一轮建议' }).waitFor();
}

export function localWorkCases({ mode }) {
  return [
    [
      '下一步完成门槛：本机路由确认本轮完成，拒绝上一轮快照和中断',
      async (page) => {
        await mode(page, true);
        await installLocal(page, true);
        await publishPreviousSuggestion(page);
        assert.equal(
          await page.evaluate(() => window.workbenchFixture.deferred[0].payload.request.answerId),
          'turn:unmounted-latest',
        );

        const notify = (method, id, status) =>
          page.evaluate(
            ({ method, id, status }) => {
              const source = window.workSource;
              if (status) {
                Object.assign(source, {
                  id,
                  status,
                  text: status === 'completed' ? '本轮最终答复。' : '正在查找，工具仍在运行。',
                  question: '本轮用户问题',
                });
              }
              window.postMessage({
                type: 'mcp-notification',
                hostId: 'local',
                method,
                params: { threadId: source.scope.value.conversationId, turn: { id, status } },
              });
            },
            { method, id, status },
          );

        const previous = page.getByRole('button', { name: '上一轮建议' });
        await notify('turn/started', 'interrupted-turn');
        await previous.waitFor({ state: 'detached' });
        // No stop button or new text yet. The native snapshot still contains the previous completion.
        await page.clock.runFor(2900);
        assert.equal(await previous.count(), 0);
        assert.equal(await page.evaluate(() => window.workbenchFixture.deferred.length), 1);

        await notify('thread/status/changed', 'interrupted-turn', 'inProgress');
        await page.waitForFunction(() => window.__companionFloatingPanel.state.scanBusy);
        await page.clock.runFor(2800);
        assert.equal(await page.evaluate(() => window.workbenchFixture.deferred.length), 1);

        await notify('turn/completed', 'interrupted-turn', 'interrupted');
        await page.waitForFunction(
          () => window.__companionFloatingPanel.state.scanStatus === 'no-assistant-message',
        );
        await page.clock.runFor(1600);
        assert.equal(await page.evaluate(() => window.workbenchFixture.deferred.length), 1);

        await notify('turn/started', 'completed-turn');
        await notify('turn/completed', 'completed-turn', 'completed');
        await page.waitForFunction(() => window.workbenchFixture.deferred.length === 2);
        assert.deepEqual(
          await page.evaluate(() => {
            const { answerId, lastUserMessage, lastAssistantMessage } =
              window.workbenchFixture.deferred[1].payload.request;
            return [answerId, lastUserMessage, lastAssistantMessage];
          }),
          ['turn:completed-turn', '本轮用户问题', '本轮最终答复。'],
        );
        await page.evaluate(() =>
          window.__companionDesktop.complete(window.workbenchFixture.deferred[1].id, {
            items: [{ label: '本轮建议', prompt: '本轮建议正文' }],
          }),
        );
        await page.getByRole('button', { name: '本轮建议' }).waitFor();
      },
      { virtualClock: true },
    ],
    [
      '下一步完成门槛：网页兜底等待本轮原生操作栏，手动刷新也等待',
      async (page) => {
        await mode(page, true);
        await publishPreviousSuggestion(page);
        await page.evaluate(() => {
          const previous = document.querySelector('[data-content-search-turn-key="turn-0001"]');
          const pending = previous.cloneNode(true);
          pending.dataset.contentSearchTurnKey = 'turn-in-progress';
          pending.querySelector('.assistant-actions').remove();
          const body = pending.querySelector('#answer');
          body.id = 'pending-answer';
          body.textContent = '正在检查，稍后还有工具结果。';
          // These copy controls are inside the reply body and belong to code, not the reply.
          body.insertAdjacentHTML(
            'beforeend',
            '<div><button aria-label="复制">复制</button><button aria-label="复制">复制</button><button aria-label="复制">复制</button></div>',
          );
          previous.after(pending);
          window.__companionFloatingPanel.scan();
        });
        await page.getByRole('button', { name: '上一轮建议' }).waitFor({ state: 'detached' });
        await page.getByRole('status', { name: '回答完成后生成建议' }).waitFor();
        await page.clock.runFor(3200);
        await page.locator('[data-refresh="next"]').click();
        await page.clock.runFor(1600);
        assert.equal(await page.evaluate(() => window.workbenchFixture.deferred.length), 1);

        await page.evaluate(() => {
          const pending = document.querySelector(
            '[data-content-search-turn-key="turn-in-progress"]',
          );
          pending.querySelector('#pending-answer').textContent = '核对完成，这是本轮最终答复。';
          pending
            .querySelector('article')
            .append(document.querySelector('.assistant-actions').cloneNode(true));
        });
        await page.waitForFunction(() => window.workbenchFixture.deferred.length === 2);
        assert.equal(
          await page.evaluate(
            () => window.workbenchFixture.deferred[1].payload.request.lastAssistantMessage,
          ),
          '核对完成，这是本轮最终答复。',
        );
        assert.equal(
          await page.evaluate(async () => {
            const panel = window.__companionFloatingPanel;
            const bridge = window.workbenchFixture.deferred[1];
            const r = bridge.payload.request;
            const verify = () => panel.verifyRequest(r.context, r.answerHash, r.requestId);
            if (!(await verify())) return false;
            document
              .querySelector('[data-content-search-turn-key="turn-in-progress"] .assistant-actions')
              .remove();
            const invalid = !(await verify());
            window.__companionDesktop.complete(bridge.id, {
              items: [{ label: '迟到建议', prompt: '迟到建议正文' }],
            });
            return invalid;
          }),
          true,
        );
        await page.waitForFunction(
          () => window.__companionFloatingPanel.state.scanStatus === 'answer-incomplete',
        );
        assert.equal(await page.getByRole('button', { name: '迟到建议' }).count(), 0);
      },
      { virtualClock: true },
    ],
    [
      '本地 Work：锁定与跟随读取屏外 Markdown，定位与历史目录仍属于原轮次',
      async (page) => {
        await mode(page, true);
        await installLocal(page);
        const state = () =>
          page.evaluate(() => {
            const s = window.__companionFloatingPanel.state;
            return { labels: s.outlineItems.map((i) => i.text), status: s.outlineStatus };
          });
        await page.waitForFunction(() =>
          window.__companionFloatingPanel.state.outlineItems.some((i) => i.text === 'Local title'),
        );
        assert.deepEqual(await state(), {
          labels: ['Local title', 'Second title'],
          status: 'unavailable',
        });
        await page.locator('[data-association="lock"]').evaluate((b) => b.click());
        await page.locator('[data-refresh="next"]').click();
        await page.waitForFunction(() => window.workbenchFixture.deferred.length === 1);
        assert.equal(
          await page.evaluate(async () => {
            const panel = window.__companionFloatingPanel;
            const { request: r } = window.workbenchFixture.deferred[0].payload;
            if (
              r.lastAssistantMessage !== window.workSource.text ||
              r.lastUserMessage !== window.workSource.question ||
              r.answerId !== 'turn:unmounted-latest'
            )
              return false;
            const scans = panel.state.scans;
            const valid = await panel.verifyRequest(r.context, r.answerHash, r.requestId);
            return (
              valid &&
              panel.state.scans === scans &&
              window.workSource.disposals === window.workSource.reads
            );
          }),
          true,
        );
        // Rust 在请求期间只挂一次此等待。切换聊天的事件必须独立即可唤醒它。
        await page.evaluate(() => {
          const r = window.workbenchFixture.deferred[0].payload.request;
          window.__companionFloatingPanel.waitForStepwiseCancellation(r.requestId).then(() => {
            window.workSource.cancelled = true;
          });
          window.postMessage({
            type: 'mcp-notification',
            hostId: 'local',
            method: 'turn/started',
            params: { threadId: r.context.sessionId },
          });
        });
        await page.waitForFunction(() => window.workSource.cancelled === true);
        await page.evaluate(() =>
          window.__companionDesktop.complete(window.workbenchFixture.deferred[0].id, {
            items: [{ label: 'obsolete', prompt: 'obsolete' }],
          }),
        );
        await page.locator('[data-palboo-outline-reply="turn-0001"]').click();
        await page.waitForFunction(() =>
          window.__companionFloatingPanel.state.outlineItems.some(
            (i) => i.text === 'Historical Markdown',
          ),
        );
        assert.equal(
          await page.evaluate(() =>
            window.__companionFloatingPanel.state.prompts.some((p) => p.label === 'obsolete'),
          ),
          false,
        );
        await page
          .locator('[data-action="outline-latest"],[data-outline-latest]')
          .first()
          .evaluate((b) => b.click());
        // 恢复跟随时先读眼前的回答。屏外末轮重新挂载后，滚到底部才恢复其本机标题。
        await page.waitForFunction(() => {
          const state = window.__companionFloatingPanel.state;
          return !state.outlinePinnedTurnKey && state.outlineStatus === 'ready';
        });
        await page.evaluate(() => {
          const node = document.querySelector('[data-content-search-turn-key]');
          const latest = node.cloneNode(true);
          latest.dataset.contentSearchTurnKey = window.workSource.id;
          latest.querySelector('#answer').innerHTML =
            '<h2>Local title</h2><p><strong>1. Supplementary title</strong></p><h3>Second title</h3>';
          node.after(latest);
          window.__companionFloatingPanel.scan();
          const root = node.closest('.thread-scroll-container');
          root.scrollTop = root.scrollHeight;
          root.dispatchEvent(new Event('scroll'));
        });
        await page.waitForFunction(() =>
          window.__companionFloatingPanel.state.outlineItems.some((i) =>
            i.text.includes('Supplementary'),
          ),
        );
        assert.deepEqual((await state()).labels, [
          'Local title',
          '1. Supplementary title',
          'Second title',
        ]);
        const label = page
          .locator('[data-outline-id]')
          .filter({ hasText: 'Supplementary title' })
          .first();
        await label.click();
        assert.equal(
          await page.evaluate(
            () =>
              document.querySelector(
                '[data-content-search-turn-key="unmounted-latest"] .companion-stepwise-outline-target-flash',
              )?.textContent,
          ),
          '1. Supplementary title',
        );
        await addSecondChat(page);
        await page.evaluate(() => {
          const second = document.querySelector('#chat-b');
          const id = second.dataset.threadId;
          const other = {
            ...window.workSource.scope,
            value: { routeKind: 'local-thread', conversationId: id, hostId: 'local' },
          };
          const fiber = { memoizedProps: { value: other } },
            top = { child: fiber };
          top.stateNode = { current: top };
          fiber.return = top;
          second.__reactFiber$test = fiber;
          const module = window.workSource.runtime.c.Dgwo.exports;
          const previous = module.V;
          module.V = (s, host) =>
            s === other && host === 'local'
              ? {
                  getLatestTurnMessages: (target) =>
                    target === id && {
                      turnId: 'only-in-b',
                      status: 'completed',
                      input: [{ type: 'text', text: 'Question B' }],
                      response: '# B on this Mac',
                    },
                }
              : previous(s, host);
          window.__companionFloatingPanel.scan();
        });
        assert.ok(
          (await state()).labels.includes('Local title'),
          'focus in B keeps the locked scope A',
        );
        await page.locator('[data-association="follow"]').evaluate((button) => button.click());
        await page.waitForFunction(() =>
          window.__companionFloatingPanel.state.outlineItems.some(
            (i) => i.text === 'B on this Mac',
          ),
        );
        assert.deepEqual((await state()).labels, ['B on this Mac']);
      },
      { advanceInitialOutline: true },
    ],
    [
      '本地 Work：旧聊天的迟到回读不会唤起新聊天的扫描',
      async (page) => {
        await installLocal(page);
        await page.waitForFunction(() =>
          window.__companionFloatingPanel.state.outlineItems.some((i) => i.text === 'Local title'),
        );
        await page.evaluate(() => {
          const source = window.workSource;
          const latest = source.rpc.getLatestTurnMessages;
          source.rpc.getLatestTurnMessages = (id) =>
            new Promise((resolve) => {
              source.finishRead = () => resolve(latest(id));
            });
          window.postMessage({
            type: 'mcp-notification',
            hostId: 'local',
            method: 'turn/completed',
            params: { threadId: source.scope.value.conversationId },
          });
        });
        await page.waitForFunction(() => !!window.workSource.finishRead);
        await addSecondChat(page);
        // The readable B outline now precedes B's normal suggestion-settling scan.
        // Release A only after B is idle so the count measures the late read itself.
        await page.waitForFunction(() => {
          const state = window.__companionFloatingPanel.state;
          return (
            state.scanStatus === 'ready' && state.outlineItems.some((i) => i.text === '聊天 B')
          );
        });
        const scans = await page.evaluate(() => {
          const before = window.__companionFloatingPanel.state.scans;
          window.workSource.finishRead();
          return before;
        });
        await page.waitForTimeout(300);
        const current = await page.evaluate(() => {
          const state = window.__companionFloatingPanel.state;
          return [state.scans, state.activeContext.sessionId, state.outlineItems[0]?.text];
        });
        assert.deepEqual(current, [scans, 'fixture-thread-b', '聊天 B']);
      },
      { advanceInitialOutline: true },
    ],
    [
      '云端 Work：交付前直接改写正文或问题会拒绝迟到建议',
      async (page) => {
        await mode(page, true);
        await page.evaluate(() => {
          window.workbenchFixture.deferred = [];
        });
        await page.locator('[data-refresh="next"]').click();
        await page.waitForFunction(() => window.workbenchFixture.deferred.length === 1);
        const ok = await page.evaluate(async () => {
          const p = window.__companionFloatingPanel,
            bridge = window.workbenchFixture.deferred[0],
            r = bridge.payload.request;
          const verify = () => p.verifyRequest(r.context, r.answerHash, r.requestId);
          if (!(await verify())) return false;
          document.querySelector('.user-bubble').textContent += ' changed';
          const invalid = !(await verify());
          window.__companionDesktop.complete(bridge.id, {
            items: [{ label: 'stale', prompt: 'stale' }],
          });
          return invalid;
        });
        assert.equal(ok, true);
        await page.waitForFunction(
          () => window.__companionFloatingPanel.state.bridgeStatus !== 'pending',
        );
        assert.equal(
          await page.evaluate(() => window.__companionFloatingPanel.state.prompts.length),
          0,
        );
      },
      { advanceInitialOutline: true },
    ],
  ];
}
