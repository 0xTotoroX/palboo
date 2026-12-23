/*
 * [INPUT]: 工作台的合成聊天、真实滚动区、乱序轮次编号与可控时钟。
 * [OUTPUT]: 停滚选取、手动优先、恢复自动、定位、换聊天和虚拟列表的浏览器回归。
 * [POS]: workbench-outline.mjs 的阅读位置用例。无真实聊天或模型调用。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
 */
import assert from 'node:assert/strict';
import { pausePageClock } from './browser-motion.mjs';

const rootSelector = '#fixture-host-content .thread-scroll-container';
const outline = '[data-view-body="outline"]';
const read = (page) =>
  page.evaluate(() => {
    const panel = window.__companionFloatingPanel;
    const state = panel.state;
    return {
      title: state.outlineItems[0]?.text,
      pinned: state.outlinePinnedTurnKey,
      latest: state.activeContext.assistantMessageId,
      scans: state.scans,
      epoch: state.outlineEpoch,
    };
  });

export function outlineReadingCases({ mode, setReplyTimeline, replyKeys }) {
  const control = (page, index) =>
    page.locator(`[data-palboo-outline-reply="${replyKeys[index]}"]`);
  const resume = (page) => page.locator(outline).getByRole('button', { name: '恢复自动跟随' });
  const title = (index) => `第 ${index + 1} 条合成回复`;
  const visible = (page, index) =>
    page
      .locator(outline)
      .getByRole('button', { name: title(index) })
      .waitFor();
  const scroll = (page, index) =>
    page.locator(rootSelector).evaluate((root, index) => {
      root.scrollTop = index < 0 ? root.scrollHeight : root.children[index].offsetTop + 100;
      // 与浏览器自发事件共用路径，虚拟时钟下让连续滚动的间隔可重复。
      root.dispatchEvent(new Event('scroll'));
    }, index);
  async function setup(page) {
    await mode(page, true);
    await setReplyTimeline(page, 3);
    await page.locator(rootSelector).evaluate((root) => {
      root.style.overflowAnchor = 'none';
      for (const turn of root.children) turn.querySelector('article').style.minHeight = '1100px';
      root.scrollTop = root.scrollHeight;
      document.querySelector('.ProseMirror').textContent = '阅读大纲保留草稿';
      window.__companionFloatingPanel.scan();
    });
    await visible(page, 2);
  }

  return [
    [
      '大纲：连续滚动只在停下后切换一次，忽略代码区和大纲自身的滚动',
      async (page) => {
        await setup(page);
        await pausePageClock(page);
        await page.clock.runFor(1800);
        const before = await read(page);
        for (const index of [1, 0, 1, 0, 1]) {
          await scroll(page, index);
          await page.clock.runFor(90);
          assert.equal((await read(page)).title, title(2));
        }
        await page.clock.runFor(200);
        const stopped = await read(page);
        assert.equal(stopped.title, title(1));
        assert.equal(stopped.epoch, before.epoch + 1);
        assert.equal(stopped.scans, before.scans);
        assert.equal(stopped.pinned, '');
        assert.equal(stopped.latest, 'turn:' + replyKeys[2]);
        assert.equal(await resume(page).count(), 0);
        await page.locator(outline + ' [data-outline-id]').evaluate((button) => button.click());
        await page.clock.runFor(1100);
        assert.equal((await read(page)).title, title(1));
        await page.locator(outline).dispatchEvent('scroll');
        await page.locator('#answer').dispatchEvent('scroll');
        await page.clock.runFor(240);
        assert.equal((await read(page)).epoch, stopped.epoch);
        await scroll(page, -1);
        await page.clock.runFor(240);
        assert.equal((await read(page)).title, title(2));
        assert.equal(await page.locator('.ProseMirror').innerText(), '阅读大纲保留草稿');
        assert.equal(await page.evaluate(() => window.submitCount), 0);
      },
      { advanceInitialOutline: true },
    ],
    [
      '大纲：停滚等待中手选优先，固定末轮跨新回答，解除后读当前屏幕',
      async (page) => {
        await setup(page);
        await scroll(page, 1);
        await control(page, 0).evaluate((button) => button.click());
        await visible(page, 0);
        await resume(page).waitFor();
        await page.waitForTimeout(280);
        assert.equal((await read(page)).pinned, replyKeys[0]);
        assert.equal((await read(page)).title, title(0));
        await scroll(page, -1);
        await page.waitForTimeout(280);
        assert.equal((await read(page)).title, title(0));
        await control(page, 2).click();
        await visible(page, 2);
        assert.equal((await read(page)).pinned, replyKeys[2]);
        const stale = await page.evaluate(() => window.__companionFloatingPanel.exportPanelState());
        await page.locator(rootSelector).evaluate((root) => {
          const next = root.lastElementChild.cloneNode(true);
          next.dataset.contentSearchTurnKey = 'new-turn';
          next.querySelector('h2').textContent = '新来的短回答';
          next.querySelector('article').style.minHeight = '0';
          root.append(next);
          root.scrollTop = root.scrollHeight;
          window.__companionFloatingPanel.scan();
        });
        await page.waitForFunction(
          () =>
            window.__companionFloatingPanel.state.activeContext.assistantMessageId ===
            'turn:new-turn',
        );
        await scroll(page, 0);
        await page.waitForTimeout(280);
        assert.equal((await read(page)).title, title(2));
        assert.equal(
          await page.evaluate(
            (snapshot) =>
              window.__companionFloatingPanel.panelCommand({ ...snapshot, kind: 'outline-latest' })
                .ok,
            stale,
          ),
          false,
        );
        const top = await page.locator(rootSelector).evaluate((node) => node.scrollTop);
        await resume(page).click();
        await visible(page, 0);
        assert.equal((await read(page)).pinned, '');
        assert.equal(await page.locator(rootSelector).evaluate((node) => node.scrollTop), top);
        await scroll(page, -1);
        await page.locator(outline).getByRole('button', { name: '新来的短回答' }).waitFor();
        await control(page, 1).evaluate((button) => button.click());
        await visible(page, 1);
        await setReplyTimeline(page, 2, { session: 'different-reading-thread' });
        await page.waitForFunction(
          () =>
            window.__companionFloatingPanel.state.outlineContext?.sessionId ===
            'different-reading-thread',
        );
        assert.equal((await read(page)).pinned, '');
        assert.equal(await resume(page).count(), 0);
      },
      { advanceInitialOutline: true },
    ],
    [
      '大纲：滚动到尚未挂载的历史窗口后，等正文出现再跟随',
      async (page) => {
        await setup(page);
        await page.locator(rootSelector).evaluate((root) => {
          const placeholder = document.createElement('div');
          placeholder.style.height = '1100px';
          window.originalTurn = root.firstElementChild;
          window.originalTurn.replaceWith(placeholder);
          root.scrollTop = 0;
          window.__companionFloatingPanel.scan();
        });
        await page.waitForTimeout(290);
        assert.equal((await read(page)).title, title(2));
        await page.locator(rootSelector).evaluate((root) => {
          root.firstElementChild.replaceWith(window.originalTurn.cloneNode(true));
        });
        await visible(page, 0);
        assert.equal((await read(page)).pinned, '');
        await page.locator(outline + ' [data-outline-id]').click();
        await page.waitForFunction(() =>
          document.querySelector('#answer h2.companion-stepwise-outline-target-flash'),
        );
        await scroll(page, 1);
        const newKeys = ['fresh-a', 'fresh-b', 'fresh-c'];
        await setReplyTimeline(page, 3, { session: 'next-after-scroll', keys: newKeys });
        await scroll(page, -1);
        await visible(page, 2);
        await page.waitForTimeout(300);
        assert.equal((await read(page)).title, title(2));
        assert.equal((await read(page)).latest, 'turn:fresh-c');
      },
      { advanceInitialOutline: true },
    ],
  ];
}
