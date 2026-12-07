/*
 * [INPUT]: 工作台合成宿主、既有布局/投影测试辅助。
 * [OUTPUT]: 悬停动效终态、跟随/锁定、切换扫描次数、已完成回答的大纲显示与建议等待、草稿过滤及宿主操作栏重挂载、建议首行填入与草稿保留、缓存恢复与失效、失联恢复、迟到结果、误写保护、相邻输入区的光标归属、跨标签和嵌套消息区的身份隔离与冷启动行为回归。
 * [POS]: workbench.mjs 的关联场景；不调用真实模型。
 * [PROTOCOL]: 变更时检查 tests/AGENTS.md。
 */
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { emulateMedia } from './browser-motion.mjs';

const snapshot = (page) => page.evaluate(() => window.__companionFloatingPanel.exportPanelState());
async function associate(page, action) {
  // 前端入口暂时隐藏，通过保留的处理器验证关联功能没有被删除。
  await page.locator(`[data-association="${action}"]`).evaluate((button) => button.click());
}
async function defer(page) {
  await page.evaluate(() => {
    window.workbenchFixture.deferred = [];
  });
  await page.locator('[data-refresh="next"]').click();
  await page.waitForFunction(() => window.workbenchFixture.deferred.length === 1);
}
async function complete(page, index, label) {
  await page.evaluate(
    ({ index, label }) =>
      window.__companionDesktop.complete(window.workbenchFixture.deferred[index].id, {
        items: [{ label, prompt: `${label} 的合成建议`, summary: '关联回归' }],
      }),
    { index, label },
  );
}
async function replaceIdentity(page, id) {
  await page.evaluate((id) => {
    const root = document.querySelector('#fixture-host-content .thread-scroll-container');
    root.dataset.threadId = id;
    root
      .querySelector('[data-response-annotation-conversation]')
      .setAttribute('data-response-annotation-conversation', id);
    window.__companionFloatingPanel.scan();
  }, id);
}
// Observe the settled reply with the original timeout while running the scheduled
// callbacks through the first 1200 ms of its 1300 ms quiet period.
async function waitForCacheAfterSwitch(page, predicate) {
  await Promise.all([page.waitForFunction(predicate), page.clock.runFor(1200)]);
}
export async function addSecondChat(page) {
  await page.evaluate(() => {
    const root = document.querySelector('#fixture-host-content .thread-scroll-container');
    const second = root.cloneNode(true);
    second.id = 'chat-b';
    second.dataset.threadId = 'fixture-thread-b';
    second
      .querySelector('[data-response-annotation-conversation]')
      .setAttribute('data-response-annotation-conversation', 'fixture-thread-b');
    second.querySelector('#answer').id = 'answer-b';
    second.querySelector('h2').textContent = '聊天 B';
    second.style.cssText =
      'position:fixed;left:190px;top:65px;width:320px;height:400px;z-index:20;overflow:auto';
    const composer = document.querySelector('#composer-form').cloneNode(true);
    composer.id = 'composer-b';
    const holder = document.createElement('section');
    holder.style.cssText =
      'position:fixed;left:190px;top:65px;width:320px;height:600px;z-index:20;display:flex;flex-direction:column';
    second.style.cssText = 'flex:1;min-height:0;overflow:auto';
    composer.style.cssText = 'position:relative;flex:none;width:100%;inset:auto;transform:none';
    holder.append(second, composer);
    document.body.append(holder);
    composer
      .querySelector('.ProseMirror')
      .dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    window.__companionFloatingPanel.scan();
  });
}
export function chatBindingCases({
  mode,
  settle,
  chooseLayout,
  createPopout,
  project,
  bundle,
  output,
}) {
  return [
    [
      'native Chat caret rechecks the sibling conversation marker without searching for the active pane on every key',
      async (page) => {
        const state = await page.evaluate(() => {
          const root = document.querySelector('.thread-scroll-container');
          const form = document.querySelector('#composer-form');
          root.after(form);
          root.removeAttribute('data-thread-id');
          root
            .querySelectorAll('[data-response-annotation-conversation]')
            .forEach((node) => node.removeAttribute('data-response-annotation-conversation'));
          form.dataset.aboveComposerConversationId = 'native-chat-a';
          const editor = form.querySelector('.ProseMirror');
          editor.focus();
          const selection = document.getSelection();
          selection.collapse(editor, 0);
          const box = editor.parentElement;
          let scans = 0;
          const query = box.querySelectorAll;
          box.querySelectorAll = function (selector) {
            if (selector === '.thread-scroll-container') scans++;
            return query.call(this, selector);
          };
          let historyReads = 0;
          const firstMatch = root.querySelector;
          root.querySelector = function (selector) {
            if (selector === '[data-above-composer-conversation-id]') historyReads++;
            return firstMatch.call(this, selector);
          };
          const caret = () => {
            document.dispatchEvent(new Event('selectionchange'));
            return window.__companionFloatingPanel.state.pinnedSessionId;
          };
          const observations = [];
          for (const id of ['native-chat-a', 'native-chat-a', 'native-chat-b', 'native-chat-b']) {
            if (form.dataset.aboveComposerConversationId !== id)
              form.dataset.aboveComposerConversationId = id;
            scans = 0;
            observations.push([caret(), scans]);
          }
          caret();
          historyReads = 0;
          for (let i = 0; i < 4; i++) caret();
          const stableReads = historyReads;

          // Check the fast selection path against a full focus lookup after each change,
          // including CSS-only visibility changes and same-task reuse of the same nodes.
          const annotation = document.createElement('span');
          const other = document.createElement('span');
          other.dataset.aboveComposerConversationId = 'conflicting-chat';
          other.hidden = true;
          const transcriptEditor = document.createElement('textarea');
          transcriptEditor.style.display = 'none';
          const owners = [];
          for (const change of [
            () => root.prepend(annotation),
            () => {
              annotation.dataset.responseAnnotationConversation = 'answer-chat';
            },
            () => {
              annotation.dataset.aboveComposerConversationId = 'priority-chat';
            },
            () => annotation.remove(),
            () => {
              form.parentElement.dataset.tabId = 'tab-chat';
            },
            () => {
              delete form.parentElement.dataset.tabId;
            },
            () => form.after(other),
            () => {
              other.hidden = false;
            },
            () => {
              other.hidden = true;
            },
            () => root.prepend(transcriptEditor),
            () => {
              transcriptEditor.style.display = 'block';
            },
            () => {
              transcriptEditor.style.display = 'none';
            },
          ]) {
            caret();
            change();
            const selected = caret();
            editor.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
            owners.push([selected, window.__companionFloatingPanel.state.pinnedSessionId]);
          }
          return { observations, stableReads, owners };
        });
        assert.deepEqual(
          state.observations.map((row) => row[0]),
          ['native-chat-a', 'native-chat-a', 'native-chat-b', 'native-chat-b'],
        );
        assert.equal(state.observations[1][1], 0);
        assert.ok(state.observations[2][1] > 0);
        assert.equal(state.observations[3][1], 0);
        for (const [selected, full] of state.owners) assert.equal(selected, full);
        assert.deepEqual(
          state.owners.slice(0, 7).map(([id]) => id),
          [
            'native-chat-b',
            'answer-chat',
            'priority-chat',
            'native-chat-b',
            'tab-chat',
            'native-chat-b',
            'native-chat-b',
          ],
        );
        assert.notEqual(state.owners[7][0], 'native-chat-b');
        assert.notEqual(state.owners[10][0], 'native-chat-b');
        assert.equal(state.owners.at(-1)[0], 'native-chat-b');
        assert.equal(
          state.stableReads,
          0,
          'unchanged caret motion must not search transcript markers',
        );
      },
      { advanceInitialOutline: true },
    ],
    [
      'chat identity stays inside the active transcript and its own surface',
      async (page) => {
        const result = await page.evaluate(() => {
          const root = document.querySelector('.thread-scroll-container');
          root.append(document.querySelector('#composer-form'));
          const editor = root.querySelector('.ProseMirror');
          const panel = window.__companionFloatingPanel;
          root.removeAttribute('data-thread-id');
          root
            .querySelector('[data-response-annotation-conversation]')
            .removeAttribute('data-response-annotation-conversation');
          editor.textContent = 'Synthetic draft';
          editor.focus();
          const pin = () => {
            editor.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
            return panel.state.pinnedSessionId;
          };
          const owners = [];
          const emptyFirst = [];
          const foreign = document.createElement('span');
          const local = document.createElement('span');
          const wrapper = document.createElement('div');
          wrapper.append(foreign);
          const boundaries = [
            ['role', 'dialog'],
            ['data-app-shell-tab-panel-controller', 'child-tab'],
            ['class', 'thread-scroll-container'],
            ['hidden', ''],
            ['inert', ''],
            ['aria-hidden', 'true'],
            ['data-app-shell-active-page', 'false'],
            ['data-palboo-features-root', ''],
            ['class', 'ordinary-host-wrapper'],
          ];
          for (const attr of [
            'data-above-composer-conversation-id',
            'data-response-annotation-conversation',
            'data-conversation-id',
            'data-session-id',
            'data-thread-id',
          ]) {
            foreign.setAttribute(attr, 'foreign-id');
            local.setAttribute(attr, 'local-id');
            for (const [name, value] of boundaries) {
              wrapper.setAttribute(name, value);
              if (value === 'ordinary-host-wrapper') local.removeAttribute(attr);
              for (const first of [true, false]) {
                if (first) root.prepend(wrapper, local);
                else root.prepend(local, wrapper);
                owners.push({ attr, name, value, first, actual: pin() });
              }
              wrapper.removeAttribute(name);
              local.setAttribute(attr, 'local-id');
            }
            root.prepend(wrapper, local);
            foreign.setAttribute(attr, '');
            emptyFirst.push(pin());
            foreign.removeAttribute(attr);
            local.removeAttribute(attr);
          }
          const form = editor.closest('form');
          root.after(form);
          form.dataset.aboveComposerConversationId = 'sibling-id';
          editor.focus();
          document.getSelection().collapse(editor, 0);
          local.remove();
          foreign.setAttribute('data-above-composer-conversation-id', 'temporary-id');
          const caret = () => {
            document.dispatchEvent(new Event('selectionchange'));
            return panel.state.pinnedSessionId;
          };
          const liveOwners = [];
          for (const [name, value] of [
            ['role', 'dialog'],
            ['hidden', ''],
            ['data-palboo-features-root', ''],
          ]) {
            wrapper.setAttribute(name, value);
            liveOwners.push([caret(), caret()]);
            wrapper.removeAttribute(name);
            liveOwners.push([caret(), caret()]);
          }
          wrapper.className = 'thread-scroll-container';
          wrapper.style.display = 'none';
          const separateComposer = caret();
          delete form.dataset.aboveComposerConversationId;
          const noSiblingMarker = caret();
          wrapper.className = '';
          wrapper.style.display = '';
          root.append(form);
          wrapper.hidden = true;
          foreign.setAttribute('data-above-composer-conversation-id', 'foreign-id');
          history.replaceState(null, '', '/c/route-only');
          const route = pin();
          const canLockRoute = panel.exportPanelState().association.canLock;
          wrapper.remove();

          const surface = document.createElement('div');
          const outer = root.parentElement;
          outer.insertBefore(surface, root);
          surface.append(root);
          outer.dataset.conversationId = 'outer-chat';
          surface.setAttribute('data-app-shell-tab-panel-controller', 'child');
          surface.dataset.tabId = 'sidechat:active';
          const nestedTab = pin();
          surface.removeAttribute('data-app-shell-tab-panel-controller');
          delete surface.dataset.tabId;
          surface.setAttribute('role', 'dialog');
          const unnamedDialog = pin();
          const canLockUnnamedDialog = panel.exportPanelState().association.canLock;
          surface.dataset.sessionId = 'dialog-chat';
          const namedDialog = pin();
          const projectedDialog = panel.exportPanelState().context.sessionId;
          const outerThread = document.createElement('section');
          outerThread.className = 'thread-scroll-container';
          outerThread.dataset.threadId = 'ancestor-thread';
          surface.before(outerThread);
          outerThread.append(surface);
          surface.removeAttribute('role');
          delete surface.dataset.sessionId;
          surface.setAttribute('data-app-shell-tab-panel-controller', 'child');
          surface.append(form);
          form.dataset.aboveComposerConversationId = 'child-composer';
          editor.focus();
          const nestedComposer = pin();
          const projectedComposer = panel.exportPanelState().context.sessionId;
          return {
            owners,
            emptyFirst,
            liveOwners,
            separateComposer,
            noSiblingMarker,
            route,
            canLockRoute,
            nestedTab,
            unnamedDialog,
            canLockUnnamedDialog,
            namedDialog,
            projectedDialog,
            nestedComposer,
            projectedComposer,
            draft: editor.textContent,
            sends: window.submitCount,
          };
        });
        const wrong = result.owners.filter(
          (row) =>
            row.actual !== (row.value === 'ordinary-host-wrapper' ? 'foreign-id' : 'local-id'),
        );
        assert.equal(wrong.length, 0, JSON.stringify(wrong[0]));
        assert.deepEqual(result.emptyFirst, Array(5).fill('local-id'));
        assert.deepEqual(
          result.liveOwners,
          Array.from({ length: 6 }, (_, i) => Array(2).fill(i % 2 ? 'temporary-id' : 'sibling-id')),
        );
        assert.equal(result.separateComposer, 'sibling-id');
        assert.match(result.noSiblingMarker, /^pane:/);
        assert.equal(result.route, 'route-only');
        assert.equal(result.canLockRoute, false);
        assert.equal(result.nestedTab, 'sidechat:active');
        assert.match(result.unnamedDialog, /^pane:/);
        assert.equal(result.canLockUnnamedDialog, false);
        assert.equal(result.namedDialog, 'dialog-chat');
        assert.equal(result.projectedDialog, 'dialog-chat');
        assert.equal(result.nestedComposer, 'child-composer');
        assert.equal(result.projectedComposer, 'child-composer');
        assert.equal(result.draft, 'Synthetic draft');
        assert.equal(result.sends, 0);
      },
      { advanceInitialOutline: true },
    ],
    [
      'binding scans each A/B switch once and observes mixed host and outline mutations',
      async (page) => {
        const editor = page.locator('#composer-form .ProseMirror');
        await editor.click();
        await page.evaluate(() => window.__companionFloatingPanel.destroy());
        await page.evaluate(bundle);
        await page.waitForFunction(() => window.__companionFloatingPanel?.state.runtimeActive);
        await editor.evaluate((node) => {
          if (document.activeElement !== node) throw Error('fixture lost editor focus on reload');
          const box = node.parentElement;
          const query = box.querySelectorAll;
          window.caretProbe = { changes: 0, lookups: 0 };
          box.querySelectorAll = function (selector) {
            if (selector === '.thread-scroll-container') window.caretProbe.lookups++;
            return query.call(this, selector);
          };
          document.addEventListener('selectionchange', () => window.caretProbe.changes++);
        });
        const moveCaret = async (key) => {
          const before = await page.evaluate(() => ({ ...window.caretProbe }));
          await page.keyboard.press(key);
          await page.waitForFunction((n) => window.caretProbe.changes > n, before.changes);
          return (await page.evaluate(() => window.caretProbe.lookups)) - before.lookups;
        };
        assert.ok(
          (await moveCaret('a')) > 0,
          'already focused at injection must first establish ownership',
        );
        for (const key of ['b', 'c', 'd']) assert.equal(await moveCaret(key), 0, key);
        const sameTaskOwners = await page.evaluate(() => {
          const root = document.querySelector('main.thread-scroll-container');
          const annotation = root.querySelector('[data-response-annotation-conversation]');
          const original = annotation.dataset.responseAnnotationConversation;
          const higher = document.createElement('span');
          const owners = [];
          const move = () => {
            document.dispatchEvent(new Event('selectionchange'));
            owners.push(window.__companionFloatingPanel.state.pinnedSessionId);
          };
          // Reuse the same nodes and focused editor, without yielding to MutationObserver.
          for (const mutate of [
            () => {
              higher.dataset.aboveComposerConversationId = 'inserted';
              root.prepend(higher);
            },
            () => {
              higher.remove();
            },
            () => {
              annotation.dataset.responseAnnotationConversation = 'changed';
            },
            () => {
              annotation.dataset.responseAnnotationConversation = original;
            },
            () => {
              annotation.dataset.aboveComposerConversationId = 'preferred';
            },
            () => {
              delete annotation.dataset.aboveComposerConversationId;
            },
          ]) {
            move();
            mutate();
            move();
          }
          return owners;
        });
        assert.deepEqual(sameTaskOwners, [
          'fixture-thread-a',
          'inserted',
          'inserted',
          'fixture-thread-a',
          'fixture-thread-a',
          'changed',
          'changed',
          'fixture-thread-a',
          'fixture-thread-a',
          'preferred',
          'preferred',
          'fixture-thread-a',
        ]);
        assert.ok((await moveCaret('Shift+ArrowLeft')) > 0, 'keyboard range keeps full lookup');
        assert.equal(await page.evaluate(() => document.getSelection().toString()), 'd');
        await moveCaret('ArrowRight');
        const marker = page.locator('#answer').locator('..');
        await marker.evaluate(
          (node) => (node.dataset.responseAnnotationConversation = 'reused-thread'),
        );
        assert.ok((await moveCaret('e')) > 0, 'same editor and root, new annotation');
        assert.equal(
          await page.evaluate(() => window.__companionFloatingPanel.state.pinnedSessionId),
          'reused-thread',
        );
        await marker.evaluate(
          (node) => (node.dataset.responseAnnotationConversation = 'fixture-thread-a'),
        );
        await moveCaret('f');
        await page
          .locator('main.thread-scroll-container')
          .evaluate((root) => root.replaceWith(root.cloneNode(true)));
        assert.ok(
          (await moveCaret('g')) > 0,
          'new transcript with the same identity and focused editor',
        );
        assert.equal(
          await page.evaluate(
            () =>
              window.__companionFloatingPanel.state.pinnedThreadRoot ===
              document.querySelector('main.thread-scroll-container'),
          ),
          true,
        );
        await editor.evaluate((node) => {
          node.textContent = '';
        });
        await addSecondChat(page);
        await page.waitForFunction(() =>
          window.__companionFloatingPanel.state.outlineItems.some((item) => item.text === '聊天 B'),
        );
        await page.waitForFunction(
          () => window.__companionFloatingPanel.state.scanStatus === 'ready',
        );
        const scans = () => page.evaluate(() => window.__companionFloatingPanel.state.scans);
        let expectedScans = await scans();
        let active = 'b';
        // Include the original four switches, then exercise both self-transitions.
        for (const id of ['a', 'b', 'a', 'b', 'b', 'a', 'a', 'b']) {
          const edge = active + ' -> ' + id;
          const selector = id === 'a' ? '#fixture-host-content' : '#chat-b';
          await page
            .locator(selector === '#chat-b' ? selector : selector + ' main')
            .dispatchEvent('pointerdown');
          await page
            .locator(selector + ' [data-palboo-outline-reply]')
            .waitFor({ state: 'attached' });
          // 超过 DOM 防抖，仍在本轮文本稳定检查之前。
          await page.clock.runFor(450);
          if (active !== id) expectedScans++;
          active = id;
          assert.equal((await snapshot(page)).context.sessionId, 'fixture-thread-' + id, edge);
          assert.equal(await scans(), expectedScans, edge);
          const visible = await page.evaluate((selector) => {
            const s = window.__companionFloatingPanel.state;
            return {
              title: s.outlineItems[0]?.text,
              expected: document.querySelector(selector + ' h2').textContent,
              status: s.scanStatus,
            };
          }, selector);
          assert.equal(visible.title, visible.expected);
          assert.equal(
            visible.status,
            'assistant-changed',
            'outline is readable before suggestion input settles',
          );
        }
        await page.waitForFunction(() =>
          window.__companionFloatingPanel.state.outlineItems.some((item) => item.text === '聊天 B'),
        );
        await page.waitForFunction(
          () => window.__companionFloatingPanel.state.scanStatus === 'ready',
        );
        const stable = await scans();
        await page.evaluate(() => {
          const editor = document.querySelector('#composer-b .ProseMirror');
          editor.append('draft');
          const paragraph = document.createElement('p');
          paragraph.append('next line');
          editor.append(paragraph);
          document.querySelector('#answer p').append('非当前聊天片段');
          document.querySelector('aside p').firstChild.appendData('导航文字');
        });
        await page.clock.runFor(450);
        assert.equal(await scans(), stable, 'draft paragraph and off-chat batch');
        for (const mutation of [
          'draft text',
          'draft paragraph',
          'inactive reply',
          'sidebar text',
        ]) {
          await page.evaluate((mutation) => {
            const editor = document.querySelector('#composer-b .ProseMirror');
            if (mutation === 'draft text') editor.lastElementChild.firstChild.appendData('!');
            if (mutation === 'draft paragraph') editor.append(document.createElement('p'));
            if (mutation === 'inactive reply') document.querySelector('#answer p').append(' delta');
            if (mutation === 'sidebar text')
              document.querySelector('aside p').firstChild.appendData('!');
          }, mutation);
          await page.clock.runFor(450);
          assert.equal(await scans(), stable, mutation);
        }
        await page.evaluate(() => {
          const reply = document.querySelector('#chat-b [data-palboo-outline-reply]');
          const row = reply.parentElement;
          const newRow = row.cloneNode(true);
          newRow.querySelector('[data-palboo-outline-reply]').remove();
          reply.remove();
          row.replaceWith(newRow);
          document.querySelector('#answer-b h2').textContent = '更新后的聊天 B';
        });
        await page.locator('#chat-b [data-palboo-outline-reply]').waitFor({ state: 'attached' });
        await page.waitForFunction(() =>
          window.__companionFloatingPanel.state.outlineItems.some(
            (item) => item.text === '更新后的聊天 B',
          ),
        );
      },
      { virtualClock: true },
    ],
    [
      'next hover dims only other rows and clears on exit',
      async (page) => {
        await mode(page, true);
        await defer(page);
        await page.evaluate(() =>
          window.__companionDesktop.complete(window.workbenchFixture.deferred[0].id, {
            items: [0, 1, 2].map((index) => ({
              label: `方案 ${index}`,
              prompt: `合成完整内容 ${index}`,
              summary: `说明 ${index}`,
            })),
          }),
        );
        const rows = page.locator('.csw-row');
        await page.waitForFunction(() => document.querySelectorAll('.csw-row').length === 3);
        const styles = () =>
          rows.evaluateAll((nodes) =>
            nodes.map((node) => ({
              opacity: Number(getComputedStyle(node).opacity),
              arrow: getComputedStyle(node.querySelector('.csw-row-arrow')).color,
              label: getComputedStyle(node.querySelector('.csw-row-label')).color,
            })),
          );
        const waitForOpacities = (expected) =>
          page.waitForFunction(
            (values) => {
              const nodes = [...document.querySelectorAll('.csw-row')];
              return (
                nodes.length === values.length &&
                nodes.every((node, i) => Number(getComputedStyle(node).opacity) === values[i])
              );
            },
            expected,
            { timeout: 4000 },
          );
        await page.mouse.move(5, 5);
        assert.ok((await styles()).every((row) => row.opacity === 1 && row.arrow === row.label));
        await rows.nth(1).hover();
        await page.waitForFunction(
          () => document.querySelector('.csw-prompt-preview')?.dataset.previewIndex === '1',
        );
        assert.deepEqual(
          (await styles()).map((row) => row.opacity),
          [0.9, 1, 0.9],
        );
        await page.mouse.move(5, 5);
        assert.ok((await styles()).every((row) => row.opacity === 1 && row.arrow === row.label));
        assert.equal(
          await page.locator('.csw-prompt-preview').getAttribute('data-preview-index'),
          '1',
          'reading selection persists without dimming',
        );
        assert.equal(await page.locator('.csw-list').getAttribute('aria-label'), '下一步建议');
        await emulateMedia(page, { reducedMotion: 'no-preference' });
        await rows.nth(2).hover();
        await waitForOpacities([0.9, 0.9, 1]);
        assert.deepEqual(
          (await styles()).map((row) => row.opacity),
          [0.9, 0.9, 1],
        );
        await page.mouse.move(5, 5);
        await waitForOpacities([1, 1, 1]);
        assert.ok((await styles()).every((row) => row.opacity === 1));
      },
    ],
    ...['Stop', 'Stop generating', '停止生成', 'icon'].map((stopLabel) => [
      `next auto waits for sibling composer completion: ${stopLabel}`,
      async (page) => {
        await mode(page, true);
        await page.evaluate(async (stopLabel) => {
          window.workbenchFixture.deferred = [];
          const stop = document.createElement('button');
          stop.id = 'fixture-generation-stop';
          stop.type = 'button';
          if (stopLabel === 'icon') {
            stop.innerHTML =
              '<svg width="20" height="20"><path d="M5.75 4.5H14.25C14.9404 4.5 15.5 5.05964 15.5 5.75V14.25C15.5 14.9404 14.9404 15.5 14.25 15.5Z"/></svg>';
          } else {
            stop.setAttribute('aria-label', stopLabel);
            stop.textContent = stopLabel;
          }
          document.querySelector('#composer-form').append(stop);
          const patch = { generationMode: 'auto' };
          Object.assign(window.workbenchFixture.settings, patch);
          await window.__companionFloatingPanel.syncSettings(patch);
          window.__companionFloatingPanel.scan();
        }, stopLabel);
        await page.waitForFunction(() => window.__companionFloatingPanel.state.scanBusy);
        await page.clock.runFor(2800);
        assert.equal(
          await page.evaluate(() => window.workbenchFixture.deferred.length),
          0,
          'stable interim text must not trigger a model request',
        );
        // An unrelated chat's stop control must not keep this chat busy.
        await page.evaluate(() => {
          const other = document.createElement('section');
          other.innerHTML =
            '<div class="thread-scroll-container" data-thread-id="unrelated"><button aria-label="Stop">Stop</button></div>';
          other.style.cssText = 'position:fixed;left:0;top:0;width:80px;height:40px';
          document.body.append(other);
        });
        // Finish without changing the transcript: the stop control can disappear on its own.
        await page.locator('#fixture-generation-stop').evaluate((node) => node.remove());
        await page.waitForFunction(() => window.workbenchFixture.deferred.length === 1);
        await complete(page, 0, '完成后生成');
        await page.waitForFunction(
          () => window.__companionFloatingPanel.state.prompts.length === 1,
        );
        await page.evaluate(() => {
          for (let index = 0; index < 5; index++) window.__companionFloatingPanel.scan();
        });
        await page.clock.runFor(1600);
        assert.equal(
          await page.evaluate(() => window.workbenchFixture.deferred.length),
          1,
          'unchanged completed context is cached',
        );
      },
      { virtualClock: true },
    ]),
    [
      'next single click fills from the first line of an empty composer',
      async (page) => {
        await mode(page, true);
        await page.evaluate(() => {
          const panel = window.__companionFloatingPanel;
          panel.syncPanelPreferences({ ...panel.panelPreferences(), promptClickMode: 'fill' });
        });
        await defer(page);
        await complete(page, 0, '单击测试');
        const row = page.locator('.csw-row[data-index="0"]');
        const composer = page.locator('#composer-form .ProseMirror');
        await row.waitFor();
        const prompt = (await snapshot(page)).prompts[0].prompt;

        for (const markup of [
          '<p><br></p>',
          '<p>\u200b<br></p>',
          '<p><br></p><p><br></p>',
          `<p>${'\u2060'.repeat(40)}</p>`,
          '<p>\u200d\u200e\u2066\u2069</p>',
          `<p data-empty-paragraph><span class="ProseMirror-widget" data-cumberbatch inert aria-hidden="true" contenteditable="false"><span>宿主空输入框占位提示</span></span><img class="ProseMirror-separator" alt=""><br class="ProseMirror-trailingBreak"></p>`,
        ]) {
          await composer.evaluate((editor, markup) => {
            editor.innerHTML = markup;
          }, markup);
          await row.click();
          await page.waitForFunction(
            (prompt) =>
              document.querySelector('#composer-form .ProseMirror').textContent.includes(prompt),
            prompt,
          );
          assert.equal(await composer.innerText(), prompt, JSON.stringify(markup));
          assert.equal(
            await composer.evaluate((editor) => {
              const selection = getSelection();
              if (!selection?.isCollapsed || !editor.contains(selection.anchorNode)) return false;
              const caret = document.createRange();
              caret.selectNodeContents(editor);
              caret.setEnd(selection.anchorNode, selection.anchorOffset);
              return caret.toString();
            }),
            prompt,
            'the caret is after the inserted suggestion',
          );
        }
        const draft = '保留 👩‍💻 草稿';
        await composer.fill(draft);
        await row.click();
        await page.waitForFunction(
          ({ draft, prompt }) => {
            const editor = document.querySelector('#composer-form .ProseMirror');
            return editor.textContent === draft + prompt;
          },
          { draft, prompt },
        );
        await composer.evaluate((editor) => {
          editor.innerHTML = '<p><img data-file-id="synthetic-file" alt=""><br></p>';
        });
        const result = await page.evaluate(() => {
          const panel = window.__companionFloatingPanel;
          return panel.panelCommand({
            ...panel.exportPanelState(),
            kind: 'fill',
            index: 0,
            submit: true,
          });
        });
        assert.equal(result.ok, true, result.message);
        assert.equal(await composer.locator('[data-file-id="synthetic-file"]').count(), 1);
        assert.equal(await composer.textContent(), prompt);
        assert.equal(await page.evaluate(() => window.submitCount || 0), 0);
      },
    ],
    [
      'next drag copies once, preserves drafts and rejects stale or invalid drops',
      async (page) => {
        await mode(page, true);
        await defer(page);
        await complete(page, 0, '拖动测试');
        const row = page.locator('.csw-row[data-index="0"]');
        const composer = page.locator('#composer-form .ProseMirror');
        await row.waitFor();
        let dialogs = 0;
        page.on('dialog', (dialog) => {
          dialogs++;
          void dialog.dismiss();
        });
        const source = await snapshot(page);
        const prompt = source.prompts[0].prompt;
        await composer.fill('原有草稿');
        await row.evaluate((button) =>
          button.addEventListener('dragstart', () => {
            const preview = document.querySelector('[data-buddy-next-drag="preview"]');
            window.dragPreview = preview && {
              width: preview.getBoundingClientRect().width,
              text: preview.textContent,
            };
          }),
        );
        await row.dragTo(composer);
        const preview = await page.evaluate(() => window.dragPreview);
        assert.ok(preview.width > 100 && preview.text.includes(prompt));
        await page.waitForFunction(
          (prompt) =>
            document.querySelector('#composer-form .ProseMirror').innerText ===
            '原有草稿\n' + prompt,
          prompt,
        );
        assert.equal(await page.evaluate(() => window.submitCount || 0), 0);
        assert.equal(await page.locator('.csw-row').count(), source.prompts.length);
        assert.equal(await row.getAttribute('data-dragging'), null);
        assert.equal(dialogs, 0);
        // Existing line breaks and empty end paragraphs are used, never expanded into extra blank lines.
        for (const draft of ['原有草稿\n', '原有草稿\n\n']) {
          await composer.fill(draft);
          await page.evaluate(
            (source) =>
              window.__companionFloatingPanel.panelCommand({ ...source, kind: 'fill', index: 0 }),
            source,
          );
          const distance = await composer.evaluate((node) => {
            node.style.lineHeight = '20px';
            const first = document.createRange(),
              last = document.createRange();
            first.selectNodeContents(node.firstChild);
            last.selectNodeContents(node.lastChild);
            return last.getClientRects()[0].top - first.getClientRects()[0].top;
          });
          assert.equal(
            distance,
            (draft.endsWith('\n\n') ? 2 : 1) * 20,
            'no extra rendered blank line',
          );
        }
        await composer.evaluate((node) => {
          node.innerHTML = '<p style="margin:0">第一行</p><p style="margin:0"><br></p>';
        });
        await page.evaluate(
          (source) =>
            window.__companionFloatingPanel.panelCommand({ ...source, kind: 'fill', index: 0 }),
          source,
        );
        assert.deepEqual(await composer.locator('p').allTextContents(), ['第一行', prompt]);
        assert.equal(await page.evaluate(() => window.submitCount || 0), 0);
        // 相同正文已有草稿也不发送。
        await composer.fill(prompt);
        assert.equal(
          (
            await page.evaluate(
              (source) =>
                window.__companionFloatingPanel.panelCommand({
                  ...source,
                  kind: 'fill',
                  index: 0,
                  submit: true,
                }),
              source,
            )
          ).ok,
          true,
        );
        assert.equal(await page.evaluate(() => window.submitCount || 0), 0);
        await composer.fill('保持原样');
        await row.dragTo(page.locator('h2').first());
        assert.equal(await composer.innerText(), '保持原样');
        // 独立窗口接收端使用相同序列化协议，无正文回退；伪造发送意图也只能填入。
        const drop = async (data) =>
          page.evaluate((data) => {
            const target = document.querySelector('#composer-form .ProseMirror');
            const transfer = new DataTransfer();
            transfer.setData('application/x-palboo-next', JSON.stringify(data));
            target.dispatchEvent(
              new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }),
            );
          }, data);
        await drop({ ...source, kind: 'fill', index: 0, submit: true });
        assert.equal(await composer.innerText(), '保持原样\n\n' + prompt);
        assert.equal(await page.evaluate(() => window.submitCount || 0), 0);
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        await composer.fill('动画草稿');
        const animationState = await page.evaluate((source) => {
          const target = document.querySelector('#composer-form .ProseMirror');
          const transfer = new DataTransfer();
          transfer.setData(
            'application/x-palboo-next',
            JSON.stringify({ ...source, kind: 'fill', index: 0 }),
          );
          target.dispatchEvent(
            new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }),
          );
          const ring = document.querySelector('[data-buddy-next-drop="inserted"]');
          const animation = ring?.getAnimations()[0];
          if (!animation) return null;
          animation.pause();
          animation.currentTime = 120;
          return {
            duration: animation.effect.getTiming().duration,
            opacity: Number(getComputedStyle(ring).opacity),
            transform: getComputedStyle(ring).transform,
          };
        }, source);
        assert.equal(animationState.duration, 240);
        assert.ok(animationState.opacity > 0 && animationState.opacity < 0.65);
        assert.notEqual(animationState.transform, 'none');
        await page.keyboard.press('Escape');
        assert.equal(await page.locator('[data-buddy-next-drop]').count(), 0);
        await composer.fill('换聊天后保留');
        await replaceIdentity(page, 'another-drag-chat');
        await drop({ ...source, kind: 'fill', index: 0 });
        assert.equal(await composer.innerText(), '换聊天后保留');
        await page.evaluate(async () => {
          window.workbenchFixture.settings.enabled = false;
          await window.__companionFloatingPanel.syncSettings();
        });
        await drop({ ...source, kind: 'fill', index: 0 });
        assert.equal(await composer.innerText(), '换聊天后保留');
        assert.equal(await page.locator('[data-buddy-next-drop]').count(), 0);
        assert.equal(dialogs, 0);
      },
    ],
    [
      'binding quick prompts fill independently and reject stale popout shortcuts',
      async (page) => {
        await mode(page, true);
        await page.locator('[data-quick-prompt="0"]').waitFor();
        if (process.env.PALBOO_TEST_SCREENSHOTS === '1')
          await page.screenshot({ path: resolve(output, 'quick-prompts.png') });
        const before = await page.evaluate(
          () =>
            window.workbenchFixture.requests.filter((r) => r.path === '/stepwise/generate').length,
        );
        await page.locator('[data-quick-prompt="0"]').click();
        const composer = page.locator('#composer-form .ProseMirror');
        await page.waitForFunction(
          () => document.querySelector('#composer-form .ProseMirror').textContent === '继续',
        );
        assert.equal(
          await page.evaluate(
            () =>
              window.workbenchFixture.requests.filter((r) => r.path === '/stepwise/generate')
                .length,
          ),
          before,
        );
        await composer.fill('');
        const stale = await snapshot(page);
        await page.evaluate(async () => {
          window.workbenchFixture.settings.quickPrompts = [
            { label: '解释', prompt: '解释这个概念' },
          ];
          window.workbenchFixture.settings.configurationRevision += 1;
          await window.__companionFloatingPanel.syncSettings();
        });
        await page.getByRole('button', { name: '解释', exact: true }).waitFor();
        const rejected = await page.evaluate(
          (source) =>
            window.__companionFloatingPanel.panelCommand({
              ...source,
              kind: 'quick-fill',
              index: 0,
            }),
          stale,
        );
        assert.equal(rejected.ok, false);
        assert.equal((await composer.innerText()).trim(), '');
        const current = await snapshot(page);
        const filled = await page.evaluate(
          (source) =>
            window.__companionFloatingPanel.panelCommand({
              ...source,
              kind: 'quick-fill',
              index: 0,
              submit: false,
            }),
          current,
        );
        assert.equal(filled.ok, true);
        assert.equal(await composer.innerText(), '解释这个概念');
        await composer.fill('已有草稿');
        const drafts = await snapshot(page);
        const protectedDraft = await page.evaluate(
          (source) =>
            window.__companionFloatingPanel.panelCommand({
              ...source,
              kind: 'quick-fill',
              index: 0,
            }),
          drafts,
        );
        assert.equal(protectedDraft.ok, true);
        assert.equal(await composer.innerText(), '已有草稿\n解释这个概念');
        assert.equal(await page.evaluate(() => window.submitCount || 0), 0);
        assert.equal(
          await page.evaluate(
            () =>
              window.workbenchFixture.requests.filter((r) => r.path === '/stepwise/generate')
                .length,
          ),
          before,
        );
      },
      { advanceInitialOutline: true },
    ],
    ...['fill', 'direct', 'hybrid'].map((clickMode) => [
      `binding quick prompts follow ${clickMode} click mode and protect drafts`,
      async (page) => {
        await mode(page, true);
        await page.evaluate((promptClickMode) => {
          const panel = window.__companionFloatingPanel;
          panel.syncPanelPreferences({ ...panel.panelPreferences(), promptClickMode }, 1, false);
        }, clickMode);
        const button = page.locator('[data-quick-prompt="0"]');
        const composer = page.locator('#composer-form .ProseMirror');
        await button.click();
        await page.waitForFunction(
          () => document.querySelector('#composer-form .ProseMirror').textContent === '继续',
        );
        await page.waitForTimeout(350);
        assert.equal(await page.evaluate(() => window.submitCount), clickMode === 'direct' ? 1 : 0);
        await composer.fill('');
        await page.evaluate(() => (window.submitCount = 0));
        await button.dblclick();
        await page.waitForTimeout(500);
        assert.equal(await page.evaluate(() => window.submitCount), clickMode === 'fill' ? 0 : 1);
        const sent = await page.evaluate(() => window.submitCount);
        await composer.fill('已有草稿');
        await button.click();
        await page.waitForFunction(() => {
          const text = document.querySelector('#composer-form .ProseMirror').innerText;
          return text.includes('已有草稿') && text.includes('继续');
        });
        await page.waitForTimeout(350);
        assert.equal(
          await page.evaluate(() => window.submitCount),
          sent,
          'appending a draft never sends',
        );
        await composer.fill('');
        const current = await snapshot(page);
        const result = await page.evaluate(
          (source) =>
            window.__companionFloatingPanel.panelCommand({
              ...source,
              kind: 'quick-fill',
              index: 0,
              submit: true,
            }),
          current,
        );
        assert.equal(result.ok, true);
        await page.waitForFunction((count) => window.submitCount === count + 1, sent);
      },
    ]),
    ...['manual', 'auto'].map((generationMode) => [
      `binding suggestion cache restores ${generationMode} A-B-A without new requests`,
      async (page) => {
        await mode(page, true);
        await page.evaluate(async (generationMode) => {
          window.workbenchFixture.deferred = [];
          const patch = { generationMode };
          Object.assign(window.workbenchFixture.settings, patch);
          await window.__companionFloatingPanel.syncSettings(patch);
        }, generationMode);
        if (generationMode === 'manual') await page.locator('[data-refresh="next"]').click();
        await page.waitForFunction(() => window.workbenchFixture.deferred.length === 1);
        await complete(page, 0, 'A');
        await page.waitForFunction(
          () => window.__companionFloatingPanel.state.prompts.length === 1,
        );
        const original = await snapshot(page);

        // 同一栏位换聊天，回答文字相同也不能复用另一个 session 的建议。
        await replaceIdentity(page, 'fixture-thread-b');
        await waitForCacheAfterSwitch(
          page,
          () => window.__companionFloatingPanel.state.scanStatus === 'ready',
        );
        assert.equal((await snapshot(page)).prompts.length, 0);
        if (generationMode === 'manual') await page.locator('[data-refresh="next"]').click();
        await page.waitForFunction(() => window.workbenchFixture.deferred.length === 2);
        await complete(page, 1, 'B');
        await page.waitForFunction(
          () => window.__companionFloatingPanel.state.prompts.length === 1,
        );
        assert.equal((await snapshot(page)).prompts[0].label, 'B');

        // 模拟 DOM 重新挂载，不能依靠旧节点或旧上下文恢复。
        await page.locator('#fixture-host-content .thread-scroll-container').evaluate((node) => {
          node.replaceWith(node.cloneNode(true));
        });
        await replaceIdentity(page, 'fixture-thread-a');
        await waitForCacheAfterSwitch(
          page,
          () => window.__companionFloatingPanel.state.prompts[0]?.label === 'A',
        );
        const restored = await snapshot(page);
        assert.notEqual(restored.context.generation, original.context.generation);
        const filled = await page.evaluate(
          (source) =>
            window.__companionFloatingPanel.panelCommand({ ...source, kind: 'fill', index: 0 }),
          restored,
        );
        assert.equal(filled.ok, true);
        assert.equal(await page.locator('#composer-form .ProseMirror').innerText(), 'A 的合成建议');
        await replaceIdentity(page, 'fixture-thread-b');
        await waitForCacheAfterSwitch(
          page,
          () => window.__companionFloatingPanel.state.prompts[0]?.label === 'B',
        );
        assert.equal(await page.evaluate(() => window.workbenchFixture.deferred.length), 2);
      },
      { virtualClock: true },
    ]),
    [
      'binding suggestion cache checks the complete user question beyond the old prefix',
      async (page) => {
        await mode(page, true);
        const question = '问'.repeat(3000);
        await page.locator('.user-bubble').evaluate((node, text) => {
          node.textContent = text + '完整执行全部任务';
        }, question);
        await defer(page);
        await complete(page, 0, 'A');
        await page.waitForFunction(
          () => window.__companionFloatingPanel.state.prompts.length === 1,
        );
        await replaceIdentity(page, 'fixture-thread-b');
        await page.locator('.user-bubble').evaluate((node, text) => {
          node.textContent = text + '仅讨论方案不要执行';
        }, question);
        await replaceIdentity(page, 'fixture-thread-a');
        await waitForCacheAfterSwitch(
          page,
          () => window.__companionFloatingPanel.state.scanStatus === 'ready',
        );
        assert.equal((await snapshot(page)).prompts.length, 0);
        assert.equal(await page.evaluate(() => window.workbenchFixture.deferred.length), 1);
      },
      { virtualClock: true },
    ],
    [
      'binding suggestion cache invalidates changed answer and generation settings',
      async (page) => {
        await mode(page, true);
        await defer(page);
        await complete(page, 0, 'A');
        await page.waitForFunction(
          () => window.__companionFloatingPanel.state.prompts.length === 1,
        );
        await replaceIdentity(page, 'fixture-thread-b');
        await page
          .locator('#answer h2')
          .first()
          .evaluate((node) => {
            node.textContent = '新的回答';
          });
        await replaceIdentity(page, 'fixture-thread-a');
        await waitForCacheAfterSwitch(
          page,
          () => window.__companionFloatingPanel.state.scanStatus === 'ready',
        );
        assert.equal((await snapshot(page)).prompts.length, 0);
        assert.equal(await page.evaluate(() => window.workbenchFixture.deferred.length), 1);
        await page.locator('[data-refresh="next"]').click();
        await page.waitForFunction(() => window.workbenchFixture.deferred.length === 2);
        await complete(page, 1, '新 A');
        await page.waitForFunction(
          () => window.__companionFloatingPanel.state.prompts.length === 1,
        );
        await replaceIdentity(page, 'fixture-thread-b');
        await page.evaluate(async () => {
          const f = window.workbenchFixture;
          f.settings.generationRevision += 1;
          await window.__companionFloatingPanel.syncSettings();
        });
        await replaceIdentity(page, 'fixture-thread-a');
        await waitForCacheAfterSwitch(
          page,
          () => window.__companionFloatingPanel.state.scanStatus === 'ready',
        );
        assert.equal((await snapshot(page)).prompts.length, 0);
        assert.equal(await page.evaluate(() => window.workbenchFixture.deferred.length), 2);
      },
      { virtualClock: true },
    ],
    [
      'binding same target preserves pending generation reading and request count',
      async (page) => {
        await mode(page, true);
        await page.locator('[data-view-body="outline"]').evaluate((node) => {
          node.scrollTop = 50;
          window.workbenchFixture.reading = node.scrollTop;
        });
        await defer(page);
        const before = await snapshot(page);
        await associate(page, 'lock');
        const locked = await snapshot(page);
        assert.equal(locked.association.mode, 'locked');
        assert.equal(locked.association.available, true);
        assert.deepEqual(locked.context, before.context);
        assert.equal(locked.viewToken, before.viewToken);
        assert.equal(locked.bridgeStatus, 'pending');
        assert.equal(
          await page.locator('[data-view-body="outline"]').evaluate((node) => node.scrollTop),
          await page.evaluate(() => window.workbenchFixture.reading),
        );
        await associate(page, 'follow');
        await associate(page, 'lock');
        await complete(page, 0, 'A');
        await page.waitForFunction(
          () => window.__companionFloatingPanel.state.prompts.length === 1,
        );
        assert.equal((await snapshot(page)).prompts[0].label, 'A');
        assert.equal(await page.getByRole('button', { name: '聊天关联', exact: true }).count(), 0);
        assert.equal(await page.locator('.csw-association-menu').isHidden(), true);
        assert.equal(await page.locator('.csw-workbench-source').isHidden(), true);
        assert.match(await page.locator('.csw-workbench-source').innerText(), /已锁定/);
        if (process.env.PALBOO_TEST_SCREENSHOTS === '1')
          await page
            .locator('.csw-workbench')
            .screenshot({ path: resolve(output, 'binding-light.png') });
        await page.evaluate(() => document.documentElement.classList.add('dark'));
        await settle(page);
        if (process.env.PALBOO_TEST_SCREENSHOTS === '1')
          await page
            .locator('.csw-workbench')
            .screenshot({ path: resolve(output, 'binding-dark.png') });
        assert.equal(await page.evaluate(() => window.workbenchFixture.deferred.length), 1);
      },
      { virtualClock: true },
    ],
    [
      'binding locked A ignores selected B and writes only to A; follow switches together',
      async (page) => {
        await mode(page, true);
        await defer(page);
        await complete(page, 0, 'A');
        await page.waitForFunction(
          () => window.__companionFloatingPanel.state.prompts.length === 1,
        );
        await associate(page, 'lock');
        const a = await snapshot(page);
        await addSecondChat(page);
        await settle(page);
        const current = await snapshot(page);
        assert.equal(current.context.sessionId, a.context.sessionId);
        assert.equal(current.association.canRetarget, true);
        const result = await page.evaluate(
          (source) =>
            window.__companionFloatingPanel.panelCommand({
              ...source,
              kind: 'fill',
              index: 0,
              submit: false,
            }),
          current,
        );
        assert.equal(result.ok, true, JSON.stringify(result));
        assert.equal(await page.locator('#composer-b .ProseMirror').innerText(), '');
        assert.equal(await page.locator('#composer-form .ProseMirror').innerText(), 'A 的合成建议');
        // Filling A focuses A. Select B again before leaving follow mode.
        await page.locator('#chat-b').dispatchEvent('pointerdown');
        await associate(page, 'follow');
        await page.waitForFunction(
          () =>
            window.__companionFloatingPanel.exportPanelState().context.sessionId ===
            'fixture-thread-b',
        );
        assert.equal((await snapshot(page)).prompts.length, 0);
        const stale = await page.evaluate(
          (source) =>
            window.__companionFloatingPanel.panelCommand({ ...source, kind: 'fill', index: 0 }),
          a,
        );
        assert.equal(stale.ok, false);
      },
      { advanceInitialOutline: true },
    ],
    [
      'binding retarget invalidates late A while B generation remains current',
      async (page) => {
        await mode(page, true);
        await defer(page);
        await associate(page, 'lock');
        await addSecondChat(page);
        await associate(page, 'current');
        await page.waitForFunction(
          () => window.__companionFloatingPanel.state.scanStatus === 'ready',
        );
        assert.equal((await snapshot(page)).association.sessionId, 'fixture-thread-b');
        await page.locator('[data-refresh="next"]').click();
        await page.waitForFunction(() => window.workbenchFixture.deferred.length === 2);
        await complete(page, 0, '迟到 A');
        await settle(page);
        assert.equal((await snapshot(page)).prompts.length, 0);
        assert.equal((await snapshot(page)).bridgeStatus, 'pending');
        await complete(page, 1, 'B');
        await page.waitForFunction(
          () => window.__companionFloatingPanel.state.prompts.length === 1,
        );
        assert.equal((await snapshot(page)).prompts[0].label, 'B');
      },
      { advanceInitialOutline: true },
    ],
    [
      'locked chat rejects conflicting transcript and sibling markers before filling the draft',
      async (page) => {
        await mode(page, true);
        await defer(page);
        await complete(page, 0, 'A');
        await page.waitForFunction(
          () => window.__companionFloatingPanel.state.prompts.length === 1,
        );
        await associate(page, 'lock');
        const caret = await page.evaluate(() => {
          const root = document.querySelector('.thread-scroll-container');
          const form = document.querySelector('#composer-form');
          root.after(form);
          const editor = form.querySelector('.ProseMirror');
          editor.focus();
          document.getSelection().collapse(editor, 0);
          const box = editor.parentElement;
          const query = box.querySelectorAll;
          let lookups = 0;
          box.querySelectorAll = function (selector) {
            if (selector === '.thread-scroll-container') lookups++;
            return query.call(this, selector);
          };
          const move = () => document.dispatchEvent(new Event('selectionchange'));
          move();
          lookups = 0;
          for (let i = 0; i < 4; i++) move();
          const stable = lookups;
          const marker = document.createElement('span');
          marker.dataset.responseAnnotationConversation = 'different-chat';
          root.append(marker);
          lookups = 0;
          move();
          const conflict = lookups;
          const panel = window.__companionFloatingPanel;
          panel.scan();
          const conflicted = panel.exportPanelState().association.available;
          marker.remove();
          panel.scan();
          const restored = panel.exportPanelState().association.available;
          const duplicate = document.createElement('div');
          duplicate.className = 'thread-scroll-container';
          form.after(duplicate);
          lookups = 0;
          move();
          const multiple = lookups;
          duplicate.remove();
          delete box.querySelectorAll;
          return { stable, conflict, conflicted, restored, multiple };
        });
        assert.equal(caret.stable, 0);
        assert.ok(caret.conflict > 0 && caret.multiple > 0);
        assert.equal(caret.conflicted, false);
        assert.equal(caret.restored, true);
        const rows = await page.evaluate(async () => {
          const panel = window.__companionFloatingPanel;
          const root = document.querySelector('.thread-scroll-container');
          const form = document.querySelector('#composer-form');
          root.after(form);
          const editor = form.querySelector('.ProseMirror');
          const source = panel.exportPanelState();
          const id = source.association.sessionId;
          if (!id || source.association.mode !== 'locked') throw Error('fixture did not lock');
          const rows = [];
          for (const [place, attribute] of [
            ['transcript', 'data-response-annotation-conversation'],
            ['transcript', 'data-above-composer-conversation-id'],
            ['composer', 'data-above-composer-conversation-id'],
          ]) {
            for (const value of [id, 'another-chat', '']) {
              for (const hidden of [false, true]) {
                const marker = document.createElement('span');
                marker.setAttribute(attribute, value);
                marker.hidden = hidden;
                (place === 'composer' ? form : root).append(marker);
                editor.textContent = 'Synthetic draft';
                const conflict = !hidden && value === 'another-chat';
                const fill = () =>
                  panel.panelCommand({ ...source, kind: 'fill', index: 0, submit: false });
                const immediate = conflict ? await fill() : null;
                panel.scan();
                const current = panel.exportPanelState();
                const write = conflict ? await fill() : null;
                const draft = editor.textContent;
                marker.remove();
                panel.scan();
                rows.push({
                  place,
                  attribute,
                  value,
                  hidden,
                  conflict,
                  available: current.association.available,
                  immediateAccepted: immediate?.ok,
                  writeAccepted: write?.ok,
                  draft,
                  restored: panel.exportPanelState().association.available,
                  sends: window.submitCount,
                });
              }
            }
          }
          return rows;
        });
        for (const row of rows) {
          assert.equal(row.available, !row.conflict, JSON.stringify(row));
          if (row.conflict) {
            assert.equal(row.immediateAccepted, false, JSON.stringify(row));
            assert.equal(row.writeAccepted, false, JSON.stringify(row));
          }
          assert.equal(row.draft, 'Synthetic draft');
          assert.equal(row.restored, true);
          assert.equal(row.sends, 0);
        }
        const duplicates = await page.evaluate(async () => {
          const panel = window.__companionFloatingPanel;
          const root = document.querySelector('.thread-scroll-container');
          const form = document.querySelector('#composer-form');
          const annotation = root.querySelector('[data-response-annotation-conversation]');
          const source = panel.exportPanelState();
          const id = source.association.sessionId;
          const other = root.cloneNode(true);
          other.append(form.cloneNode(true));
          other.style.cssText =
            'position:fixed;right:0;top:0;width:240px;height:300px;overflow:auto';
          document.body.append(other);
          const marker = document.createElement('span');
          root.append(marker);
          const observed = [];
          for (const witness of ['response', 'composer', 'ancestor', 'none']) {
            root.dataset.threadId = witness === 'ancestor' ? id : 'second-chat';
            annotation.dataset.responseAnnotationConversation = 'second-chat';
            marker.dataset.responseAnnotationConversation =
              witness === 'response' ? id : 'second-chat';
            form.dataset.aboveComposerConversationId = witness === 'composer' ? id : 'second-chat';
            for (const before of [true, false]) {
              if (before) document.body.prepend(other);
              else document.body.append(other);
              panel.scan();
              const available = panel.exportPanelState().association.available;
              const editors = [
                form.querySelector('.ProseMirror'),
                other.querySelector('.ProseMirror'),
              ];
              const drafts = editors.map((node) => node.textContent);
              const fill =
                witness === 'none'
                  ? null
                  : await panel.panelCommand({ ...source, kind: 'fill', index: 0, submit: false });
              observed.push({
                witness,
                before,
                available,
                writeAccepted: fill?.ok,
                draftsPreserved: editors.every((node, i) => node.textContent === drafts[i]),
                sends: window.submitCount,
              });
            }
          }
          other.remove();
          marker.remove();
          root.dataset.threadId = annotation.dataset.responseAnnotationConversation = id;
          delete form.dataset.aboveComposerConversationId;
          panel.scan();
          return observed;
        });
        for (const row of duplicates) {
          assert.equal(row.available, row.witness === 'none', JSON.stringify(row));
          if (row.witness !== 'none') assert.equal(row.writeAccepted, false);
          assert.equal(row.draftsPreserved, true);
          assert.equal(row.sends, 0);
        }
        await associate(page, 'follow');
        const checks = await page.evaluate(() => {
          const panel = window.__companionFloatingPanel;
          const root = document.querySelector('.thread-scroll-container');
          const annotation = root.querySelector('[data-response-annotation-conversation]');
          const marker = document.createElement('span');
          root.append(marker);
          const editor = document.querySelector('#composer-form .ProseMirror');
          return ['fixture-thread-a', '中文聊天', 'id"]', 'a\0b', 'a\ud800b', 'a\ufffdb'].map(
            (id) => {
              root.dataset.threadId = annotation.dataset.responseAnnotationConversation = id;
              const canLock = (value) => {
                marker.dataset.responseAnnotationConversation = value;
                editor.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
                return panel.exportPanelState().association.canLock;
              };
              return [canLock(id), canLock(id === 'a\ufffdb' ? 'a\0b' : 'a\ufffdb'), canLock(id)];
            },
          );
        });
        for (const values of checks) assert.deepEqual(values, [true, false, true]);
      },
      { advanceInitialOutline: true },
    ],
    [
      'binding missing or replaced source stays locked and revalidates remount',
      async (page) => {
        await mode(page, true);
        await defer(page);
        await complete(page, 0, 'A');
        await page.waitForFunction(
          () => window.__companionFloatingPanel.state.prompts.length === 1,
        );
        await associate(page, 'lock');
        const original = await snapshot(page);
        await replaceIdentity(page, 'fixture-thread-b');
        const lost = await snapshot(page);
        assert.equal(lost.association.available, false);
        assert.equal(lost.association.sessionId, 'fixture-thread-a');
        assert.deepEqual(lost.prompts, original.prompts);
        assert.deepEqual(lost.outlineItems, original.outlineItems);
        assert.match(await page.locator('.csw-workbench-source').innerText(), /来源暂不可用/);
        assert.equal(await page.locator('[data-refresh="next"]').isDisabled(), true);
        for (const kind of ['fill', 'generate', 'outline-refresh', 'outline-jump']) {
          const r = await page.evaluate(
            ({ source, kind }) =>
              window.__companionFloatingPanel.panelCommand({
                ...source,
                kind,
                index: 0,
                id: source.outlineItems[0]?.id,
              }),
            { source: lost, kind },
          );
          assert.equal(r.ok, false, kind);
        }
        assert.equal(await page.locator('#composer-form .ProseMirror').innerText(), '');
        await replaceIdentity(page, 'fixture-thread-a');
        await page.evaluate(() => {
          const root = document.querySelector('#fixture-host-content .thread-scroll-container');
          const clone = root.cloneNode(true);
          clone.dataset.tabId = 'moved-pane';
          root.replaceWith(clone);
          window.__companionFloatingPanel.scan();
        });
        await page.waitForFunction(
          () => window.__companionFloatingPanel.exportPanelState().association.available,
        );
        assert.equal((await snapshot(page)).context.sessionId, original.context.sessionId);
        assert.deepEqual((await snapshot(page)).prompts, original.prompts);
        const good = await page.evaluate(
          (source) =>
            window.__companionFloatingPanel.panelCommand({
              ...source,
              kind: 'fill',
              index: 0,
              submit: false,
            }),
          await snapshot(page),
        );
        assert.equal(good.ok, true, JSON.stringify(good));
        await page.evaluate(() => {
          document.querySelector('#answer h2').textContent = 'A 的新回答';
        });
        const stale = await page.evaluate(
          (source) =>
            window.__companionFloatingPanel.panelCommand({ ...source, kind: 'fill', index: 0 }),
          await snapshot(page),
        );
        assert.equal(stale.ok, false);
        await page.waitForFunction(
          () => window.__companionFloatingPanel.state.outlineItems[0]?.text === 'A 的新回答',
        );
        assert.equal((await snapshot(page)).association.sessionId, 'fixture-thread-a');
        assert.equal((await snapshot(page)).prompts.length, 0);
        await page.evaluate(() => {
          window.workbenchFixture.closedRoot = document.querySelector(
            '#fixture-host-content .thread-scroll-container',
          );
          window.workbenchFixture.closedRoot.remove();
          window.__companionFloatingPanel.scan();
        });
        assert.equal((await snapshot(page)).association.available, false);
        await page.evaluate(() => {
          document
            .querySelector('#fixture-host-content')
            .prepend(window.workbenchFixture.closedRoot);
          window.__companionFloatingPanel.scan();
        });
        assert.equal((await snapshot(page)).association.available, true);
        await page.evaluate(() => {
          const root = window.workbenchFixture.closedRoot;
          const duplicate = root.cloneNode(true);
          duplicate.id = 'ambiguous-a';
          document.body.append(duplicate);
          window.__companionFloatingPanel.scan();
        });
        assert.equal(
          (await snapshot(page)).association.available,
          false,
          'ambiguous duplicate source fails closed',
        );
        await page.evaluate(() => {
          document.querySelector('#ambiguous-a').remove();
          window.__companionFloatingPanel.scan();
        });
        assert.equal((await snapshot(page)).association.available, true);
      },
      { advanceInitialOutline: true },
    ],
    [
      'binding source loss rejects pending response even after recovery',
      async (page) => {
        await mode(page, true);
        await defer(page);
        await associate(page, 'lock');
        await replaceIdentity(page, 'fixture-thread-b');
        await replaceIdentity(page, 'fixture-thread-a');
        await complete(page, 0, '失联前 A');
        await settle(page);
        assert.equal((await snapshot(page)).prompts.length, 0);
        assert.equal((await snapshot(page)).association.available, true);
        assert.equal(await page.evaluate(() => window.workbenchFixture.deferred.length), 1);
      },
      { advanceInitialOutline: true },
    ],
    [
      'binding layout popout disconnection and cold start preserve verified association',
      async (page) => {
        await mode(page, true);
        await associate(page, 'lock');
        const original = await snapshot(page);
        for (const action of ['horizontal', 'merge', 'swap', 'split', 'auto'])
          await chooseLayout(page, action);
        assert.deepEqual((await snapshot(page)).association, original.association);
        const pop = await createPopout(page, true);
        try {
          await project(pop.page, pop.projection, true);
          assert.match(await pop.page.locator('.csw-workbench-source').innerText(), /已锁定/);
          await pop.page.exposeFunction('bindingHostCommand', (command) =>
            page.evaluate(
              (command) => window.__companionFloatingPanel.panelCommand(command),
              command,
            ),
          );
          await pop.page.evaluate(() => {
            window.__companionPopout.request = async (path, { command }) =>
              path === 'command' ? window.bindingHostCommand(command) : { ok: false };
          });
          await associate(pop.page, 'follow');
          await page.waitForFunction(
            () => window.__companionFloatingPanel.exportPanelState().association.mode === 'follow',
          );
          pop.projection.snapshot = await snapshot(page);
          await project(pop.page, pop.projection, false);
          await associate(pop.page, 'lock');
          await page.waitForFunction(
            () => window.__companionFloatingPanel.exportPanelState().association.mode === 'locked',
          );
          pop.projection.snapshot = await snapshot(page);
          await project(pop.page, pop.projection, false);

          await pop.page.evaluate(() =>
            window.__companionFloatingPanel.panelDisconnected('fixture lost'),
          );
          assert.match(await pop.page.locator('.csw-workbench-source').innerText(), /来源暂不可用/);
          assert.equal(await pop.page.locator('[data-refresh="outline"]').isDisabled(), true);
          await project(pop.page, pop.projection, false);
          assert.equal(await pop.page.locator('[data-refresh="outline"]').isDisabled(), false);
        } finally {
          await pop.page.close();
        }
        await replaceIdentity(page, 'fixture-thread-b');
        await page.evaluate(() => window.__companionFloatingPanel.destroy());
        await page.evaluate(bundle);
        await page.waitForFunction(() => window.__companionFloatingPanel?.state.settingsLoaded);
        await mode(page, true);
        const cold = await snapshot(page);
        assert.equal(cold.association.mode, 'locked');
        assert.equal(cold.association.sessionId, original.context.sessionId);
        assert.equal(cold.association.available, false);
        assert.equal(cold.context.sessionId, '');
        const saved = await page.evaluate(() =>
          JSON.parse(localStorage.getItem('palboo-chat-binding-v1')),
        );
        assert.deepEqual(Object.keys(saved).sort(), ['label', 'mode', 'sessionId']);
        await associate(page, 'follow');
        await page.waitForFunction(
          () =>
            window.__companionFloatingPanel.exportPanelState().context.sessionId ===
            'fixture-thread-b',
        );
      },
    ],
  ];
}
