/* [INPUT]: Shared workbench fixture and paired host/desktop projections.
 * [OUTPUT]: Outline/board surface, non-empty list folding and independent task behavior acceptance.
 * [POS]: Pilot cases; no EventKit access or real chats.
 * [PROTOCOL]: Keep tests/AGENTS.md in sync. */
import { workspaceAction } from './workbench-actions.mjs';
import assert from 'node:assert/strict';
export function featureSurfaceCases({ mode, createPopout, settle, output, bundle }) {
  return [
    [
      'feature surfaces preserve outline context and board data across containers',
      async (page) => {
        await page.evaluate(() => {
          const task = {
            id: 'pilot-one',
            fields: {
              title: '试点任务',
              notes: '同一任务，切换位置',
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
          const state = {
            store: {
              revision: 1,
              boardEnabled: true,
              syncEnabled: false,
              bindings: { calendarId: '' },
              // Keep Todo foldable after the pilot task moves to Doing.
              tasks: [
                task,
                { ...task, id: 'pilot-two', fields: { ...task.fields, title: '留在原列表' } },
              ],
              inflight: null,
            },
            status: '同步已暂停',
            error: null,
          };
          window.workbenchFixture.taskState = state;
          window.workbenchFixture.taskCommands = [];
          window.workbenchFixture.taskReads = 0;
          window.pilotTasks = (path, body) => {
            if (path === 'tasks/state') {
              window.workbenchFixture.taskReads++;
              return structuredClone(state);
            }
            window.workbenchFixture.taskCommands.push(structuredClone(body));
            if (body.op !== 'update') throw Error('Unexpected task mutation: ' + body.op);
            if (body.revision !== state.store.revision)
              return { error: '任务已在别处更新，请刷新' };
            state.store.tasks[0].fields = structuredClone(body.fields);
            state.store.revision++;
            return structuredClone(state);
          };
          const original = window.__companionHostRequest;
          window.__companionHostRequest = (raw) => {
            const { id, path, payload } = JSON.parse(raw);
            if (!path.startsWith('/tasks/') && path !== '/panel/detach') return original(raw);
            const result =
              path === '/panel/detach' ? { ok: true } : window.pilotTasks(path.slice(1), payload);
            queueMicrotask(() => window.__companionDesktop.complete(id, result));
          };
        });
        await mode(page, true);
        await page.getByLabel('显示功能', { exact: true }).selectOption('outline');
        assert.equal(await page.locator('[data-pane="outline"]').isVisible(), true);
        assert.equal(await page.locator('[data-pane="next"]').isVisible(), false);
        const outlineCount = await page.locator('[data-outline-id]').count();
        assert.ok(outlineCount > 0);
        await page.getByLabel('功能显示位置', { exact: true }).selectOption('overlay');
        await page.waitForFunction(() => !document.querySelector('[data-palboo-dock]'));
        assert.equal(await page.locator('[data-outline-id]').count(), outlineCount);
        await page.getByLabel('功能显示位置', { exact: true }).selectOption('sidebar');
        await page.getByLabel('显示功能', { exact: true }).selectOption('board');
        const board = page.locator('.csw-board-mount');
        await board.getByText('试点任务', { exact: true }).waitFor();
        await board.getByText('试点任务', { exact: true }).click({ button: 'right' });
        await page.getByRole('menuitem', { name: /详情/ }).click();
        await board
          .getByRole('dialog', { name: '任务详情' })
          .getByLabel('分组', { exact: true })
          .selectOption('doing');
        await board
          .getByRole('dialog', { name: '任务详情' })
          .getByRole('button', { name: '保存', exact: true })
          .click();
        await board
          .locator('[data-board-list="todo"]')
          .getByText('试点任务', { exact: true })
          .waitFor({ state: 'detached' });
        await board
          .locator('[data-board-list="doing"]')
          .getByText('试点任务', { exact: true })
          .waitFor();
        await board.getByRole('button', { name: '搜索任务', exact: true }).click();
        const taskSearch = (view) => view.getByRole('searchbox', { name: '搜索任务', exact: true });
        await taskSearch(board).fill('试点');
        await page.getByLabel('功能显示位置', { exact: true }).selectOption('overlay');
        await page.waitForFunction(() => !document.querySelector('[data-palboo-dock]'));
        await board.getByText('试点任务', { exact: true }).waitFor();
        assert.equal(await taskSearch(board).inputValue(), '试点');
        await board.getByRole('button', { name: '关闭搜索', exact: true }).click();
        await board.locator('.board-list-add').first().click();
        await board.getByRole('textbox', { name: '添加待办', exact: true }).fill('');
        await board.getByRole('textbox', { name: '添加待办', exact: true }).press('Shift+O');
        assert.equal(
          await board.getByRole('textbox', { name: '添加待办', exact: true }).inputValue(),
          'O',
        );
        await board.getByRole('textbox', { name: '添加待办', exact: true }).press('Escape');
        await board
          .getByRole('textbox', { name: '添加待办', exact: true })
          .waitFor({ state: 'detached' });
        await board.locator('[data-board-entry="todo"]').click();
        await board.locator('[data-board-entry="todo"][aria-expanded="false"]').waitFor();
        const folded = await page.evaluate(
          () => window.__companionFloatingPanel.panelReadingState().taskView.collapsedLists,
        );
        assert.equal(folded.length, 1);
        await board.locator('[data-board-list="doing"] .board-list-add').click();
        await board.getByRole('textbox', { name: '添加待办', exact: true }).fill('跨窗口新建草稿');
        assert.equal(await board.isVisible(), true);
        for (let i = 0; i < 3; i++) {
          await page.getByLabel('功能显示位置', { exact: true }).selectOption('sidebar');
          await page.getByLabel('功能显示位置', { exact: true }).selectOption('overlay');
        }
        await page.getByLabel('显示功能', { exact: true }).selectOption('outline');
        await page.getByLabel('显示功能', { exact: true }).selectOption('board');
        assert.equal(
          await board.getByRole('textbox', { name: '添加待办', exact: true }).inputValue(),
          '跨窗口新建草稿',
        );
        await page.evaluate(async () => {
          Object.assign(window.workbenchFixture.settings, {
            enabled: false,
            quickPromptsEnabled: false,
            answerOutlineEnabled: false,
            taskBoardEnabled: true,
          });
          await window.__companionFloatingPanel.syncSettings(window.workbenchFixture.settings);
        });
        await board.getByText('试点任务', { exact: true }).waitFor();
        assert.equal(
          await page.evaluate(() => window.__companionFloatingPanel.state.runtimeActive),
          true,
        );
        for (let i = 0; i < 3; i++) {
          await page.evaluate(() => window.__companionFloatingPanel.setOpen(false));
          assert.equal(await page.locator('[data-palboo-launcher]').count(), 0);
          await workspaceAction(page);
          await board.getByText('试点任务', { exact: true }).waitFor();
        }
        const reads = await page.evaluate(() => window.workbenchFixture.taskReads);
        await page.waitForTimeout(2200);
        const delta = (await page.evaluate(() => window.workbenchFixture.taskReads)) - reads;
        assert.ok(delta >= 1 && delta <= 2, `One active board poller expected, got ${delta}`);
        await page.getByLabel('功能显示位置', { exact: true }).selectOption('desktop');
        const { page: desktop, projection } = await createPopout(page, true);
        const desktopBoard = desktop.locator('.csw-board-mount');
        await desktopBoard.getByText('试点任务', { exact: true }).waitFor();
        await desktopBoard.locator('[data-board-entry="todo"][aria-expanded="false"]').waitFor();
        await desktop.evaluate(() =>
          window.__companionFloatingPanel.panelDisconnected('测试宿主断开'),
        );
        assert.equal(
          await desktopBoard.getByRole('textbox', { name: '添加待办', exact: true }).inputValue(),
          '跨窗口新建草稿',
        );
        await desktopBoard
          .getByRole('checkbox', { name: '完成任务：试点任务', exact: true })
          .click();
        await desktopBoard
          .getByRole('checkbox', { name: '完成任务：试点任务', exact: true })
          .waitFor({ state: 'detached' });
        await desktopBoard.getByRole('button', { name: '查看已完成', exact: true }).click();
        await desktopBoard
          .getByRole('checkbox', { name: '恢复任务：试点任务', exact: true })
          .waitFor();
        await desktop.waitForFunction(
          () => window.__companionFloatingPanel.state.taskView.completed === true,
        );
        await desktopBoard.getByRole('button', { name: '搜索任务', exact: true }).click();
        await taskSearch(desktopBoard).fill('任务');
        const presentation = await desktop.evaluate(() =>
          window.__companionFloatingPanel.panelReadingState(),
        );
        await page.evaluate(
          ({ ui, presentation }) =>
            window.__companionFloatingPanel.setDetached(false, ui, presentation),
          { ui: { ...projection.preferences.ui, layoutMode: 'workbench' }, presentation },
        );
        assert.deepEqual(presentation.taskView.collapsedLists, folded);
        assert.equal(presentation.taskView.search, '任务');
        await page.getByLabel('功能显示位置', { exact: true }).selectOption('sidebar');
        await board.getByText('试点任务', { exact: true }).waitFor();
        assert.equal(await taskSearch(board).inputValue(), '任务');
        await settle(page);
        const state = await page.evaluate(() => window.workbenchFixture.taskState);
        assert.deepEqual(
          state.store.tasks.map((item) => item.id),
          ['pilot-one', 'pilot-two'],
        );
        assert.equal(state.store.tasks[1].fields.column, 'todo');
        assert.equal(state.store.tasks[0].fields.completed, true);
        assert.equal(state.store.tasks[0].fields.notes, '同一任务，切换位置');
        assert.equal(presentation.taskView.quickAdd.title, '跨窗口新建草稿');
        assert.equal(state.store.syncEnabled, false);
        assert.equal(
          await page.evaluate(
            () =>
              window.workbenchFixture.requests.filter((r) => r.path === '/stepwise/generate')
                .length,
          ),
          0,
        );
        assert.equal(await page.locator('iframe[src*="token="]').count(), 0);
        if (process.env.PALBOO_TEST_SCREENSHOTS === '1')
          await page.screenshot({ path: `${output}/pilot-sidebar.png` });
        if (process.env.PALBOO_TEST_SCREENSHOTS === '1')
          await desktop.screenshot({ path: `${output}/pilot-desktop.png` });
        await desktop.close();
        await page.evaluate(async () => {
          window.workbenchFixture.settings.taskBoardEnabled = false;
          await window.__companionFloatingPanel.syncSettings(window.workbenchFixture.settings);
        });
        await page.waitForFunction(() => !window.__companionFloatingPanel.state.runtimeActive);
        assert.equal(await page.locator('.csw-board-mount').count(), 0);
        const stoppedReads = await page.evaluate(() => window.workbenchFixture.taskReads);
        await page.waitForTimeout(2200);
        assert.equal(await page.evaluate(() => window.workbenchFixture.taskReads), stoppedReads);
        await page.evaluate(() => {
          window.__companionFloatingPanel.destroy();
          window.workbenchFixture.settings.taskBoardEnabled = true;
        });
        await page.evaluate(bundle);
        await page.waitForFunction(() => window.__companionFloatingPanel?.state.settingsLoaded);
        assert.equal(await page.locator('[data-palboo-launcher]').count(), 0);
        await workspaceAction(page);
        await page.getByLabel('显示功能', { exact: true }).selectOption('board');
        await board.getByRole('button', { name: '搜索任务', exact: true }).waitFor();
      },
      { advanceInitialOutline: true },
    ],
  ];
}
