/* [INPUT]: Synthetic host runtime and feature transport fixture.
 * [OUTPUT]: Independent sidebar/overlay views, reversible drag with retained drafts, cached outline availability and owner handoff including a busy destination.
 * [POS]: Browser regression; no live tasks or Apple lists.
 * [PROTOCOL]: Keep tests/AGENTS.md in sync. */
import { workspaceAction } from './workbench-actions.mjs';
import assert from 'node:assert/strict';
import { embeddedRefreshCases } from './embedded-refresh.mjs';
import { checkOverlayDestinations, checkOverlayMotion } from './overlay-motion.mjs';
import { checkCachedOutlineProjection } from './workbench-outline-cache.mjs';
export function independentFeatureCases({ mode, syncSettings }) {
  return [
    [
      'overlay reverses in place independently of sidebar geometry',
      (page) => checkOverlayDestinations(page, mode),
    ],
    ...embeddedRefreshCases({ mode, syncSettings }),
    [
      'independent features retain drafts and owners across three placement round trips',
      async (page) => {
        // Two regular projection polls also cover legacy hosts that change silently.
        const advanceProjectionPolls = () => page.clock.runFor(3000);
        const configureFeature = async (id, placement) => {
          await page.evaluate(
            async ({ id, placement }) => {
              await window.__companionDesktopRequest('/features', {
                op: placement ? 'move' : 'reveal',
                id,
                placement,
              });
              // The settings host publishes an ownership revision after an external change.
              window.workbenchFixture.notifyFeatureRevision();
            },
            { id, placement },
          );
        };
        const openFeature = (id) => configureFeature(id);
        await page.evaluate(() => {
          const fixture = window.workbenchFixture,
            entries = new Map();
          fixture.features = entries;
          let revision = 0;
          fixture.notifyFeatureRevision = () => {
            const panel = window.__companionFloatingPanel;
            panel.syncPanelPreferences(panel.panelPreferences(), 0, false, {
              action: 'inside',
              featureRevision: String(++revision),
            });
          };
          fixture.layouts = {};
          fixture.mainPlacement = 'sidebar';
          fixture.pendingPlacement = null;
          fixture.activeFeature = '';
          fixture.busyOnce = new Set(['handoff', 'ready']);
          fixture.featureActions = [];
          fixture.outlineProjection = {
            outlineItems: Array.from({ length: 60 }, (_, i) => ({
              id: `test-${i}`,
              text: `合成大纲条目 ${i + 1}`,
              displayLevel: i % 3,
            })),
            outlineStatus: 'ok',
          };
          const modelState = {
            revision: 1,
            preferences: { enabled: true, pinned: ['a'], presets: [] },
            snapshot: {
              target: { id: 'synthetic-chat' },
              revision: 'model-v1',
              status: 'ready',
              message: '',
              current: { model: 'a', reasoning: 'high', speed: 'fast' },
              models: [{ id: 'a', label: 'Model A', reasoning: ['high', 'low'], fast: true }],
            },
          };
          fixture.modelState = modelState;
          const task = {
            id: 'feature-task',
            fields: {
              title: '保留原任务',
              notes: '原备注',
              due: null,
              priority: 0,
              column: 'todo',
              completed: false,
            },
            archived: false,
            deleteRequested: false,
            remote: null,
            remoteMissing: false,
            conflict: null,
          };
          const tasks = {
            store: {
              revision: 1,
              boardEnabled: true,
              syncEnabled: false,
              bindings: { calendarId: '' },
              tasks: [task],
              inflight: null,
            },
            status: '本地看板',
          };
          fixture.settings.taskBoardEnabled = true;
          const original = window.__companionHostRequest;
          window.__companionHostRequest = (raw) => {
            const { id, path, payload: p } = JSON.parse(raw);
            if (path !== '/features') return original(raw);
            let result;
            const state = () => ({
              features: structuredClone([...entries.values()]),
              layouts: structuredClone(fixture.layouts),
              mainPlacement: fixture.mainPlacement,
              pendingPlacement: fixture.pendingPlacement,
              activeFeature: fixture.activeFeature,
            });
            const entry = entries.get(p.id);
            const busyDestination =
              p.op === 'ready' && entry?.pending?.grouped && fixture.busyReady > 0;
            if (p.id === 'board' && (busyDestination || fixture.busyOnce.delete(p.op))) {
              if (busyDestination) fixture.busyReady--;
              queueMicrotask(() =>
                window.__companionDesktop.complete(id, {
                  error: p.op === 'ready' ? '请求较多，请稍后再试' : '请求不可用，请稍后重试',
                }),
              );
              return;
            }
            if (p.op === 'state') result = state();
            else if (p.op === 'layout') {
              fixture.layouts[p.placement] = p.layout;
              result = state();
            } else if (p.op === 'reveal' || p.op === 'move') {
              fixture.activeFeature = p.id;
              if (entry?.open && p.op === 'reveal') {
                entry.reveal++;
                result = state();
              } else {
                const e = entry || {
                  id: p.id,
                  owner: crypto.randomUUID(),
                  placement: 'sidebar',
                  open: false,
                  size: [840, 620],
                  view: {},
                  reveal: 0,
                  pending: null,
                };
                if (p.view) e.view = p.view;
                e.pending = {
                  owner: crypto.randomUUID(),
                  placement: p.placement || e.placement,
                  ready: !e.open || p.owner === e.owner,
                };
                entries.set(p.id, e);
                if (
                  p.placement &&
                  p.placement !== 'edge' &&
                  p.placement !== fixture.mainPlacement
                ) {
                  fixture.pendingPlacement = p.placement;
                  for (const item of entries.values())
                    if (item.placement !== 'edge') {
                      item.pending = {
                        owner: crypto.randomUUID(),
                        placement: p.placement,
                        ready: !item.open,
                        grouped: true,
                      };
                    }
                }
                result = state();
              }
            } else if (
              p.op === 'handoff' &&
              (entry?.owner !== p.owner || entry?.pending?.owner !== p.pendingOwner)
            ) {
              result = { error: '交接已变化' };
            } else if (p.op === 'handoff') {
              entry.view = p.view;
              entry.pending.ready = true;
              result = state();
            } else if (p.op === 'ready' && entry?.owner === p.owner && !entry.pending) {
              result = state();
            } else if (
              p.op === 'ready' &&
              (entry?.pending?.owner !== p.owner || !entry.pending.ready)
            ) {
              result = { error: '交接尚未就绪或已过期' };
            } else if (p.op === 'ready') {
              entry.pending.targetReady = true;
              const targets = entry.pending.grouped
                ? [...entries.values()].filter((e) => e.pending?.grouped)
                : [entry];
              if (targets.every((e) => e.pending.targetReady)) {
                if (fixture.pendingPlacement) {
                  fixture.mainPlacement = fixture.pendingPlacement;
                  fixture.pendingPlacement = null;
                }
                for (const e of targets)
                  Object.assign(e, {
                    owner: e.pending.owner,
                    placement: e.pending.placement,
                    open: true,
                    pending: null,
                    reveal: e.reveal + 1,
                  });
              }
              result = state();
            } else if (p.op === 'read')
              result =
                p.id === 'model'
                  ? modelState
                  : p.id === 'board'
                    ? tasks
                    : {
                        snapshot: {
                          ...window.__companionFloatingPanel.exportPanelState(),
                          ...(p.id === 'next'
                            ? fixture.nextProjection || {}
                            : fixture.outlineProjection || {}),
                        },
                      };
            else if (p.owner !== entry?.owner || entry.pending) result = { error: '过期归属' };
            else if (p.op === 'save' || p.op === 'close') {
              entry.view = p.view;
              if (p.op === 'close') entry.open = false;
              result = state();
            } else if (p.op === 'action') {
              fixture.featureActions.push(p);
              if (p.id === 'model') {
                modelState.snapshot.current = {
                  ...p.data.selection,
                  speed: p.data.preserveSpeed
                    ? modelState.snapshot.current.speed
                    : p.data.selection.speed,
                };
                modelState.snapshot.revision = 'model-v2';
              }
              result =
                p.id === 'model'
                  ? modelState
                  : p.id === 'board'
                    ? { error: '本用例不应修改任务' }
                    : window.__companionFloatingPanel.panelCommand(p.data);
            } else result = { error: '未知请求' };
            queueMicrotask(() => window.__companionDesktop.complete(id, structuredClone(result)));
          };
        });
        await mode(page, true);
        await openFeature('outline');
        const outline = page.locator('[data-feature="outline"]');
        await outline.getByRole('navigation', { name: '回答大纲' }).waitFor();
        await outline.getByRole('button', { name: '定位到本轮开头' }).waitFor();
        await checkCachedOutlineProjection(page, outline, advanceProjectionPolls);
        await page.evaluate(() => {
          const fixture = window.workbenchFixture;
          fixture.populatedOutline = fixture.outlineProjection;
          fixture.outlineProjection = { outlineItems: [], outlineStatus: 'ok' };
        });
        await advanceProjectionPolls();
        await outline.getByText('这条回答没有可导航的章节。', { exact: true }).waitFor();
        await page.evaluate(() => {
          window.workbenchFixture.outlineProjection = window.workbenchFixture.populatedOutline;
        });
        await advanceProjectionPolls();
        await outline.getByRole('button', { name: '定位到本轮开头' }).waitFor();
        const refresh = page.getByRole('button', { name: '刷新大纲', exact: true });
        const refreshBox = await refresh.boundingBox();
        const titleBox = await page
          .getByRole('tab', { name: '回答大纲', exact: true })
          .boundingBox();
        assert.ok(
          Math.abs(refreshBox.y + refreshBox.height / 2 - titleBox.y - titleBox.height / 2) < 2,
          'outline refresh shares the tab row',
        );
        assert.equal(await outline.locator('.feature-pane-head').count(), 0);
        const waitRefresh = (opacity) =>
          page.waitForFunction((opacity) => {
            const button = document.querySelector(
              '.csw-feature-header-actions [data-refresh="outline"]',
            );
            return button && getComputedStyle(button).opacity === opacity;
          }, opacity);
        await page.mouse.move(10, 10);
        await waitRefresh('0');
        await page.locator('.csw-workbench-head').hover();
        await waitRefresh('1');
        await page.mouse.move(10, 10);
        await waitRefresh('0');
        await page.keyboard.press('Tab');
        await refresh.focus();
        await waitRefresh('1');
        await refresh.evaluate((node) => node.blur());
        await waitRefresh('0');
        await page.getByRole('tab', { name: '回答大纲', exact: true }).dblclick();
        assert.equal(await page.locator('.csw-workbench[data-composition="focus"]').count(), 1);
        await page.keyboard.press('Escape');
        assert.equal(await page.locator('.csw-workbench[data-composition="focus"]').count(), 0);
        assert.equal(await outline.locator('.feature-pane-head strong').count(), 0);
        await workspaceAction(page);
        await page.waitForFunction(() => !window.__companionFloatingPanel.state.dockOpen);
        const open = await page.evaluate(async () => {
          const panel = window.__companionFloatingPanel;
          const read = CSSStyleDeclaration.prototype.getPropertyValue;
          let paletteReads = 0;
          CSSStyleDeclaration.prototype.getPropertyValue = function (name) {
            if (name === '--csw-danger') paletteReads++;
            return read.call(this, name);
          };
          panel.samplePerformance();
          try {
            const result = await panel.workbenchControl({ op: 'show' });
            if (!result.ok) throw Error(result.message);
            return {
              status: panel.state.dockStatus,
              renders: panel.samplePerformance().work.render?.count,
              paletteReads,
            };
          } finally {
            CSSStyleDeclaration.prototype.getPropertyValue = read;
            panel.stopPerformance();
          }
        });
        assert.deepEqual(
          open,
          { status: 'open', renders: 1, paletteReads: 0 },
          'one click renders the final dock geometry once',
        );
        await outline.getByRole('navigation', { name: '回答大纲' }).waitFor();
        const widthHandle = page.getByRole('separator', { name: '调整工作台宽度' });
        const beforeWidth = Number(await widthHandle.getAttribute('aria-valuenow'));
        await widthHandle.press('ArrowLeft');
        assert.equal(
          Number(await widthHandle.getAttribute('aria-valuenow')),
          Math.min(Number(await widthHandle.getAttribute('aria-valuemax')), beforeWidth + 16),
        );
        assert.equal(
          await page.evaluate(() => window.__companionFloatingPanel.panelPreferences().dockWidth),
          Math.min(Number(await widthHandle.getAttribute('aria-valuemax')), beforeWidth + 16),
        );
        const dock = page.locator('[data-palboo-dock]');
        const dockBefore = await dock.boundingBox();
        const handleBox = await widthHandle.boundingBox();
        const savedBefore = Number(await widthHandle.getAttribute('aria-valuenow'));
        const dx = savedBefore > 400 ? 50 : -50;
        await page.mouse.move(
          handleBox.x + handleBox.width / 2,
          handleBox.y + handleBox.height / 2,
        );
        await page.mouse.down();
        await page.mouse.move(
          handleBox.x + handleBox.width / 2 + dx,
          handleBox.y + handleBox.height / 2,
          { steps: 10 },
        );
        await page.mouse.up();
        await page.waitForFunction(
          (expected) => window.__companionFloatingPanel.panelPreferences().dockWidth === expected,
          savedBefore - dx,
        );
        await page.waitForFunction(
          ({ before, dx }) =>
            Math.abs(
              document.querySelector('[data-palboo-dock]').getBoundingClientRect().width -
                before +
                dx,
            ) < 2,
          { before: dockBefore.width, dx },
        );
        await outline.locator('.feature-body').evaluate((node) => {
          node.scrollTop = 150;
        });
        await page.waitForFunction(
          () => window.workbenchFixture.features.get('outline').view.top === 150,
        );
        await openFeature('board');
        await page.waitForTimeout(2100);
        await openFeature('outline');
        await outline.getByRole('navigation', { name: '回答大纲' }).waitFor();
        assert.equal(
          await outline.locator('.feature-body').evaluate((node) => node.scrollTop),
          150,
          'hidden tabs preserve reading across periodic save',
        );
        await openFeature('board');
        const capsule = page.locator('.csw-fab:not(.csw-launcher-face)');
        assert.equal(await capsule.locator('.csw-status-stage').count(), 1);
        assert.equal(await page.locator('select[aria-label="打开功能"]').count(), 0);
        const board = page.locator('[data-feature="board"]');
        await board.getByText('保留原任务', { exact: true }).waitFor();
        assert.equal(await page.locator('[data-palboo-dock]').count(), 1);
        await page.locator('.board-list-add').first().click();
        await board.getByRole('textbox', { name: '添加待办', exact: true }).fill('尚未保存的标题');
        // Switching the inspected chat must leave the selected task list and its draft mounted.
        const priorSize = page.viewportSize();
        await page.setViewportSize({ width: 1950, height: priorSize.height });
        const mainChat = page.locator('#fixture-host-content');
        await mainChat.evaluate((main) => {
          main.dataset.appShellMainContentLayout = 'thread-edge-scroll';
          const side = document.createElement('section');
          side.dataset.appShellTabPanelController = 'right';
          side.dataset.tabId = 'sidechat:board-fixture';
          side.style.cssText = 'width:580px;display:flex;flex-direction:column';
          side.innerHTML =
            '<div class="thread-scroll-container">合成侧聊</div><div data-codex-composer contenteditable="true"></div>';
          main.after(side);
        });
        await page.waitForSelector(
          '[data-palboo-split-row] > [data-palboo-dock][data-expanded="true"]',
        );
        const draftInput = await board.getByRole('textbox', { name: '添加待办' }).elementHandle();
        const twoChats = [
          [page.locator('[data-palboo-split-peer]'), 'sidechat:board-fixture'],
          [mainChat, 'fixture-thread-a'],
        ];
        for (const [chat, expected] of twoChats) {
          await chat.locator('.thread-scroll-container').dispatchEvent('pointerdown');
          await page.waitForFunction(
            (id) => window.__companionFloatingPanel.exportPanelState().context?.sessionId === id,
            expected,
          );
          assert.ok(
            await draftInput.evaluate(
              (node) => node.isConnected && node.value === '尚未保存的标题',
            ),
          );
          await board.getByText('保留原任务', { exact: true }).waitFor();
        }
        await page.locator('[data-palboo-split-peer]').evaluate((node) => node.remove());
        await mainChat.evaluate((node) =>
          node.removeAttribute('data-app-shell-main-content-layout'),
        );
        await page.setViewportSize(priorSize);
        await page.waitForSelector('[data-palboo-split-row]', { state: 'detached' });
        const beforeCollapse = await dock.boundingBox();
        const resizeBox = await widthHandle.boundingBox();
        const gripX = resizeBox.x + resizeBox.width / 2;
        const gripY = resizeBox.y + resizeBox.height / 2;
        const dragTo = async (width, expected) => {
          await page.mouse.move(gripX + beforeCollapse.width - width, gripY);
          assert.equal(Math.round((await dock.boundingBox()).width), expected);
        };
        const preferences = () =>
          page.evaluate(() => window.__companionFloatingPanel.panelPreferences());
        const original = await preferences();
        await page.mouse.move(gripX, gripY);
        await page.mouse.down();
        await dragTo(240, 240);
        await dragTo(121, 240);
        await dragTo(120, 0);
        await dragTo(239, 0);
        await dragTo(240, 240);
        await dragTo(305, 305);
        assert.equal((await preferences()).dockWidth, original.dockWidth);
        await dragTo(80, 0);
        await page.mouse.up();
        const closed = await preferences();
        assert.equal(closed.dockOpen, false);
        assert.equal(closed.dockWidth, original.dockWidth);
        await workspaceAction(page, 'show');
        await widthHandle.waitFor();
        assert.equal((await dock.boundingBox()).width, beforeCollapse.width);
        assert.ok(
          await draftInput.evaluate((node) => node.isConnected && node.value === '尚未保存的标题'),
        );
        await page.mouse.move(gripX, gripY);
        await page.mouse.down();
        await dragTo(180, 240);
        await page.mouse.up();
        await page.waitForFunction(
          () =>
            Math.abs(
              document.querySelector('[data-palboo-dock]').getBoundingClientRect().width - 240,
            ) < 2,
        );
        assert.equal(
          await page.evaluate(() => window.__companionFloatingPanel.state.dockOpen),
          true,
          'resizing to the minimum does not collapse the sidebar',
        );
        const clampedWidth = (await dock.boundingBox()).width;
        await workspaceAction(page);
        await page.waitForFunction(() => !window.__companionFloatingPanel.state.dockOpen);
        assert.equal((await dock.boundingBox()).width, 0, 'collapsed sidebar releases its slot');
        await workspaceAction(page);
        await board.getByRole('textbox', { name: '添加待办', exact: true }).waitFor();
        assert.equal(
          await board.getByRole('textbox', { name: '添加待办', exact: true }).inputValue(),
          '尚未保存的标题',
        );
        assert.ok(
          Math.abs((await dock.boundingBox()).width - clampedWidth) < 2,
          'reopen restores the saved minimum width',
        );

        for (let i = 0; i < 3; i++) {
          if (i === 1)
            await page.evaluate(() => {
              // Keep the bridge busy beyond the immediate retries. The ordinary
              // ownership watchdog must retry the target read and finish the move.
              window.workbenchFixture.busyReady = 3;
            });
          await configureFeature('board', 'overlay');
          await page.waitForFunction(
            () =>
              window.workbenchFixture.features.get('board').placement === 'overlay' &&
              !window.workbenchFixture.features.get('board').pending,
          );
          await board.getByRole('textbox', { name: '添加待办', exact: true }).waitFor();
          assert.equal(await outline.count(), 1);
          if (i === 1)
            assert.equal(await page.evaluate(() => window.workbenchFixture.busyReady), 0);
          if (i === 0) {
            await checkOverlayMotion(page, configureFeature);
            await page.emulateMedia({ reducedMotion: 'no-preference' });
            await workspaceAction(page, 'hide');
            await page.waitForFunction(
              () =>
                !window.__companionFloatingPanel.state.open &&
                window.__companionFloatingPanel.state.popover.dataset.morphing === 'false',
            );
            assert.equal(await page.locator('[data-palboo-launcher], .csw-fab:visible').count(), 0);
            await workspaceAction(page);
            await page.waitForFunction(
              () =>
                window.__companionFloatingPanel.state.open &&
                window.__companionFloatingPanel.state.popover.dataset.morphing === 'false',
            );
            assert.equal(
              await page.locator('.csw-feature-menu,select[aria-label="打开功能"]').count(),
              0,
            );
            await board.getByRole('textbox', { name: '添加待办', exact: true }).waitFor();
            assert.equal(
              await page.locator('[data-companion-stepwise-root]').count(),
              1,
              'only one main shell',
            );
            assert.equal(
              await page.locator('[data-palboo-dock]').count(),
              0,
              'overlay releases sidebar',
            );
            if (process.env.PALBOO_TEST_SCREENSHOTS === '1')
              await page.screenshot({ path: 'target/reports/workbench/restored-shell.png' });
            await page.emulateMedia({ reducedMotion: 'reduce' });
          }
          await configureFeature('board', 'sidebar');
          await page.waitForFunction(
            () =>
              window.workbenchFixture.features.get('board').placement === 'sidebar' &&
              !window.workbenchFixture.features.get('board').pending,
          );
          await board.getByRole('textbox', { name: '添加待办', exact: true }).waitFor();
          assert.equal(await page.locator('[data-feature="board"]').count(), 1);
          assert.equal(await page.locator('[data-palboo-dock]').count(), 1);
        }

        assert.equal(
          await board.getByRole('textbox', { name: '添加待办', exact: true }).inputValue(),
          '尚未保存的标题',
        );

        await page.waitForFunction(
          () => window.workbenchFixture.features.get('board').view.board?.quickAdd,
        );
        await page.evaluate(async () => {
          const e = window.workbenchFixture.features.get('board');
          await window.__companionDesktopRequest('/features', {
            op: 'close',
            id: 'board',
            owner: e.owner,
            view: e.view,
          });
          window.workbenchFixture.notifyFeatureRevision();
        });
        await board.waitFor({ state: 'detached' });
        assert.equal(await outline.count(), 1);
        await workspaceAction(page);
        await page.waitForFunction(() => !window.__companionFloatingPanel.state.dockOpen);
        await workspaceAction(page);
        await outline.getByRole('navigation', { name: '回答大纲' }).waitFor();
        assert.equal(
          await board.count(),
          0,
          'expanding the container must not reopen a closed feature',
        );

        await openFeature('board');
        await board.getByRole('textbox', { name: '添加待办', exact: true }).waitFor();
        assert.equal(
          await page.evaluate(() => window.workbenchFixture.featureActions.length),
          0,
          'moving never generates or writes tasks',
        );
        await openFeature('next');
        const next = page.locator('[data-feature="next"]');
        await page.getByRole('button', { name: '生成建议', exact: true }).waitFor();
        await page.mouse.move(10, 10);
        const waitNextRefresh = (opacity) =>
          page.waitForFunction(
            (opacity) =>
              [
                ...document.querySelectorAll('.csw-feature-header-actions [data-refresh="next"]'),
              ].some((button) => getComputedStyle(button).opacity === opacity),
            opacity,
          );
        await waitNextRefresh('0');
        await page.locator('.csw-workbench-head').hover();
        await waitNextRefresh('1');
        const nextRefreshBox = await page
          .getByRole('button', { name: '生成建议', exact: true })
          .boundingBox();
        const nextTabBox = await page
          .getByRole('tab', { name: '下一步建议', exact: true })
          .boundingBox();
        assert.ok(
          Math.abs(
            nextRefreshBox.y + nextRefreshBox.height / 2 - nextTabBox.y - nextTabBox.height / 2,
          ) < 2,
          'next refresh shares the tab row',
        );
        assert.equal(await next.locator('.feature-pane-head').count(), 0);
        await page.mouse.move(10, 10);
        await waitNextRefresh('0');
        await page.evaluate(() => {
          window.workbenchFixture.nextProjection = {
            prompts: [
              {
                label: '第一条合成建议：检查长标题换行后箭头和文字是否仍然对齐',
                summary: '标题与摘要模式下，概述需要检查的界面边界。',
                prompt: 'SYNTHETIC_FIRST',
              },
              {
                label: '第二条合成建议',
                summary: '确认完整预览可以独立滚动，并保留阅读位置。',
                prompt: 'SYNTHETIC_SECOND\n' + '合成的长预览内容，用于验证阅读位置。\n'.repeat(50),
              },
            ],
            display: { labelOnly: false, promptClickMode: 'fill' },
            bridgeStatus: 'ok',
          };
        });
        await advanceProjectionPolls();
        await next.locator('.csw-row[data-index="1"]').waitFor();
        assert.equal(
          await next.locator('.csw-prompt-preview-kicker,.csw-prompt-preview-title').count(),
          0,
          'the full prompt preview has no duplicate heading or item counter',
        );
        assert.equal(
          await next
            .locator('.csw-row-label')
            .evaluateAll(
              (labels) => new Set(labels.map((label) => getComputedStyle(label).color)).size,
            ),
          1,
          'all suggestion titles remain readable regardless of preview selection',
        );
        await next.locator('.csw-row[data-index="0"]').hover();
        const suggestionGeometry = await next
          .locator('.csw-row[data-index="0"]')
          .evaluate((row) => {
            const arrow = row.querySelector('.csw-row-arrow').getBoundingClientRect();
            const label = row.querySelector('.csw-row-label');
            const text = label.getBoundingClientRect();
            const preview = row
              .closest('.csw-next-layout')
              .querySelector('.csw-prompt-preview-body');
            return {
              arrowWidth: arrow.width,
              arrowRight: arrow.right,
              textLeft: text.left,
              firstLineCenter: text.top + parseFloat(getComputedStyle(label).lineHeight) / 2,
              arrowCenter: arrow.top + arrow.height / 2,
              previewLeft: preview.getBoundingClientRect().left,
              outlineStyle: getComputedStyle(row).outlineStyle,
              background: getComputedStyle(row).backgroundColor,
            };
          });
        assert.equal(suggestionGeometry.arrowWidth, 18);
        assert.ok(suggestionGeometry.arrowRight < suggestionGeometry.textLeft);
        assert.ok(
          Math.abs(suggestionGeometry.arrowCenter - suggestionGeometry.firstLineCenter) < 1,
          'leading arrow aligns with the first line of a wrapping title',
        );
        assert.ok(
          Math.abs(suggestionGeometry.textLeft - suggestionGeometry.previewLeft) < 1,
          'suggestion and full preview text share the same left edge',
        );
        assert.equal(suggestionGeometry.outlineStyle, 'none', 'hover never frames a suggestion');
        assert.equal(suggestionGeometry.background, 'rgba(0, 0, 0, 0)');
        await next.locator('.csw-row[data-index="1"]').focus();
        await page.waitForTimeout(1800);
        assert.equal(
          await next
            .locator('.csw-row[data-index="1"]')
            .evaluate((node) => node.getRootNode().activeElement === node),
          true,
          'polling preserves preview focus and pending click targets',
        );
        assert.equal(
          (await next.locator('.csw-prompt-preview-body').innerText()).split('\n')[0],
          'SYNTHETIC_SECOND',
        );
        const preview = next.locator('.csw-prompt-preview-scroll');
        const oldTop = await preview.evaluate((node) => {
          node.scrollTop = node.scrollHeight;
          return node.scrollTop;
        });
        assert.ok(oldTop > 0, 'long preview scrolls within the feature');
        await page.evaluate(
          () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
        );
        await page.waitForFunction(
          (top) => window.workbenchFixture.features.get('next').view.previewTop === top,
          oldTop,
        );
        const originalHeight = await preview.evaluate((node) => node.clientHeight);
        // The fixture clock drives rAF, while Chromium delivers ResizeObserver after real layout.
        const resizePreview = (height, styleHeight) =>
          preview.evaluate(
            (node, target) =>
              new Promise((resolve) => {
                const observer = new ResizeObserver(() => {
                  if (node.clientHeight !== target.height) return;
                  observer.disconnect();
                  resolve(node.scrollTop);
                });
                observer.observe(node);
                node.style.height = target.styleHeight;
              }),
            { height, styleHeight },
          );
        assert.ok(
          (await resizePreview(originalHeight + 200, `${originalHeight + 200}px`)) < oldTop,
          'larger preview clamps the visible scroll',
        );
        await advanceProjectionPolls();
        assert.equal(
          await page.evaluate(() => window.workbenchFixture.features.get('next').view.previewTop),
          oldTop,
          'projection retains the intended reading position while the viewport is clamped',
        );
        assert.equal(
          await resizePreview(originalHeight, ''),
          oldTop,
          'preview restores reading after a resize clamp',
        );
        if (process.env.PALBOO_TEST_SCREENSHOTS === '1')
          await page.screenshot({ path: 'target/reports/workbench/independent-next.png' });
        await next.locator('.csw-row[data-index="1"]').click();
        await page.waitForFunction(() => window.workbenchFixture.featureActions.length === 1);
        const fill = await page.evaluate(() => window.workbenchFixture.featureActions[0]);
        assert.equal(fill.data.kind, 'fill');
        assert.equal(fill.data.index, 1);
        assert.equal(fill.data.submit, false, 'fill preference never sends a message');
        await page.evaluate(() => {
          window.workbenchFixture.featureActions.length = 0;
        });

        await syncSettings(page, { enabled: false });
        await next.getByText('功能已停用，可在设置中重新开启。').waitFor();
        assert.equal(
          await page.getByRole('button', { name: '重新生成建议', exact: true }).isDisabled(),
          true,
        );
        assert.equal(await next.locator('.feature-projection button:enabled').count(), 0);
        await syncSettings(page, { enabled: true, answerOutlineEnabled: false });
        await openFeature('outline');
        await outline.getByText('功能已停用，可在设置中重新开启。').waitFor();
        assert.equal(
          await page.getByRole('button', { name: '刷新大纲', exact: true }).isDisabled(),
          true,
        );
        await syncSettings(page, { answerOutlineEnabled: true });
        await outline.getByText('功能已停用，可在设置中重新开启。').waitFor({ state: 'detached' });
        await openFeature('model');
        const model = page.locator('[data-feature="model"]');
        await model.locator('[data-model="a"][data-reasoning="low"]').waitFor();
        assert.equal(
          await page.locator('[data-feature]:visible').count(),
          1,
          'sidebar displays only the active tab',
        );
        assert.equal(
          await model.getByText('切换未完成', { exact: false }).count(),
          0,
          'successful handoff has no rollback warning',
        );
        await model.locator('[data-model="a"][data-reasoning="low"]').click();
        await page.waitForFunction(() => window.workbenchFixture.featureActions.length === 1);
        await model.locator('[data-reasoning="low"][aria-pressed="true"]').waitFor();
        const action = await page.evaluate(() => window.workbenchFixture.featureActions[0]);
        assert.equal(action.data.expectedRevision, 'model-v1');
        assert.equal(action.data.preserveSpeed, true);
        assert.equal(action.data.target.id, 'synthetic-chat');
        if (process.env.PALBOO_TEST_SCREENSHOTS === '1')
          await page.screenshot({ path: 'target/reports/workbench/independent-model.png' });
        await page.setViewportSize({ width: 880, height: 960 });
        await page.waitForFunction(
          () => window.__companionFloatingPanel.state.dockStatus === 'open',
        );
        await page.setViewportSize({ width: 440, height: 960 });
        await page.waitForFunction(
          () => document.querySelector('[data-palboo-dock]')?.dataset.reason === 'space',
        );
        await workspaceAction(page);
        await page.waitForTimeout(150);
        assert.equal(await page.locator('.csw-dock-menu,.csw-dock-warning').count(), 0);
        assert.equal(
          await page.evaluate(() => window.workbenchFixture.features.get('model').placement),
          'sidebar',
        );
        assert.equal(await model.isVisible(), false);
        await page.setViewportSize({ width: 1500, height: 1000 });
        await workspaceAction(page, 'show');
        await model.locator('[data-model="a"][data-reasoning="low"]').waitFor();
        await page.evaluate(() => {
          window.workbenchFixture.modelState.preferences.enabled = false;
        });
        await advanceProjectionPolls();
        await model.getByText('请在 Palboo 设置中开启模型切换。', { exact: true }).waitFor();
        assert.equal(
          await page.getByRole('button', { name: 'Fast', exact: true }).isDisabled(),
          true,
        );
        assert.equal(
          await model.locator('[data-model="a"][data-reasoning="low"]').isDisabled(),
          true,
        );
        await page.setViewportSize({ width: 1500, height: 1000 });
        await configureFeature('model', 'sidebar');
        await page.waitForFunction(() => !window.workbenchFixture.features.get('model').pending);
        await page
          .locator('.workspace')
          .evaluate((node) => node.classList.remove('app-shell-main-content-frame'));
        await page.waitForFunction(
          () => window.__companionFloatingPanel.state.dockStatus === 'unsupported',
        );
        await workspaceAction(page);
        await page.waitForTimeout(150);
        assert.equal(await page.locator('.csw-dock-menu,.csw-dock-warning').count(), 0);
        assert.equal(
          await page.evaluate(() => window.__companionFloatingPanel.panelPreferences().layoutMode),
          'workbench',
        );
        await page.keyboard.press('Escape');
        assert.equal(await page.locator('.csw-dock-menu').count(), 0);
        await configureFeature('model', 'overlay');
        await page.waitForFunction(
          () =>
            window.__companionFloatingPanel.state.layoutMode === 'capsule' &&
            !window.workbenchFixture.features.get('model').pending,
        );
        await page.evaluate(() => window.__companionFloatingPanel.setOpen(true));
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        const destroyedDuringMotion = await page.evaluate(() => {
          const runtime = window.__companionFloatingPanel;
          runtime.setOpen(false);
          const moving = !!runtime.state.morphAnimation;
          runtime.destroy();
          return moving;
        });
        assert.equal(destroyedDuringMotion, true);
        assert.equal(await page.locator('[id^="csw-overlay-warp-"]').count(), 0);
        assert.equal(await page.locator('[data-palboo-features-root]').count(), 0);
        assert.equal(await page.locator('[data-palboo-dock]').count(), 0);
      },
      { virtualClock: true },
    ],
  ];
}
