/* [INPUT]: Dev launcher, plugin-tab adapter and an isolated synthetic host.
 * [OUTPUT]: User-click opening, session restoration, bounded session retries, source visibility and guarded failures.
 * [POS]: Narrow browser regression; never connects to ChatGPT or calls MCP/model tools.
 * [PROTOCOL]: Keep tests/AGENTS.md in sync. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const compiled = await build({
  stdin: {
    contents: `import {syncLauncher,stopLauncher} from './ui/surfaces/embedded/launcher.js';window.stopBuddy=stopLauncher;const preview=document.createElement('div');preview.id='preview-button';preview.attachShadow({mode:'open'}).innerHTML='<button aria-label="Palboo"></button>';document.querySelector('nav').append(preview);window.setPreview=(pluginTabPreview)=>syncLauncher({previewButton:preview.shadowRoot.querySelector('button'),pluginTabPreview,open:false,root:null,click:()=>window.legacyClicks++,pointerDown:()=>{},keyDown:()=>{},settings:()=>window.settingsClicks++,pluginOpened:()=>window.opened++});window.setPreview(window.previewEnabled);`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  format: 'iife',
  define: { PALBOO_DEVELOPMENT: 'true' },
});
async function fixture(previewEnabled = true, { manualClock = false, sharedBrowser } = {}) {
  const browser = sharedBrowser ?? (await chromium.launch({ headless: true }));
  const page = await browser.newPage();
  await page.setContent(
    `<nav class="group/sidebar-rail"><span>官方导航</span></nav><div class="app-shell-main-content-frame" data-conversation-id="A"><div class="thread-scroll-container">合成聊天</div></div><button id="toggle" aria-label="显示/隐藏侧边面板" aria-pressed="false">侧边面板</button><div id="right" data-app-shell-focus-area="right-panel" hidden><button id="new" aria-label="打开侧边面板标签页">＋</button><div id="tabs"></div></div>`,
  );
  await page.evaluate(() => {
    window.legacyClicks = window.settingsClicks = window.opened = window.menuClicks = 0;
    window.pluginAvailable = true;
    window.createDelay = 0;
    const right = document.getElementById('right'),
      tabs = document.getElementById('tabs'),
      toggle = document.getElementById('toggle');
    toggle.onclick = () => {
      right.hidden = !right.hidden;
      toggle.setAttribute('aria-pressed', String(!right.hidden));
    };
    document.getElementById('new').onclick = () => {
      window.menuClicks++;
      const menu = document.createElement('div');
      menu.setAttribute('role', 'menu');
      const item = document.createElement('button');
      item.setAttribute('role', 'menuitem');
      item.textContent = window.pluginAvailable ? 'Palboo' : '其他插件';
      item.onclick = () => {
        menu.remove();
        setTimeout(() => {
          const tab = document.createElement('button');
          tab.setAttribute('role', 'tab');
          tab.setAttribute('aria-selected', 'true');
          tab.textContent = 'Palboo';
          tab.onclick = () => tab.setAttribute('aria-selected', 'true');
          tabs.append(tab);
        }, window.createDelay);
      };
      menu.append(item);
      document.body.append(menu);
    };
    window.switchSession = (id) => {
      document
        .querySelector('.app-shell-main-content-frame')
        .setAttribute('data-conversation-id', id);
      tabs.replaceChildren();
      right.hidden = true;
      toggle.setAttribute('aria-pressed', 'false');
    };
  });
  await page.evaluate((enabled) => {
    window.previewEnabled = enabled;
  }, previewEnabled);
  if (manualClock) {
    const start = new Date('2026-01-01T00:00:00Z');
    await page.clock.install({ time: start });
    await page.clock.pauseAt(new Date(start.getTime() + 1000));
  }
  await page.addScriptTag({ content: compiled.outputFiles[0].text });
  return {
    browser,
    page,
    button: page.locator('#preview-button').getByRole('button', { name: 'Palboo', exact: true }),
  };
}
test('manual launcher opens official plugin once and follows sessions without stealing same-session tabs', async () => {
  const { browser, page, button } = await fixture();
  try {
    await page.waitForTimeout(650);
    assert.equal(await page.evaluate(() => window.menuClicks), 0);
    await button.click();
    await page.waitForFunction(() => window.opened === 1);
    assert.equal(await page.evaluate(() => window.legacyClicks), 0);
    await button.click();
    await page.waitForFunction(() => window.opened === 2);
    assert.equal(await page.evaluate(() => window.menuClicks), 1);
    await page
      .getByRole('tab', { name: 'Palboo' })
      .evaluate((n) => n.setAttribute('aria-selected', 'false'));
    await page.waitForTimeout(650);
    assert.equal(
      await page.getByRole('tab', { name: 'Palboo' }).getAttribute('aria-selected'),
      'false',
    );
    await page.evaluate(() => window.switchSession('B'));
    await page.waitForFunction(() => window.opened === 3);
    assert.equal(await page.evaluate(() => window.menuClicks), 2);
    await page.getByRole('button', { name: '显示/隐藏侧边面板' }).click();
    await page.waitForTimeout(650);
    assert.equal(await page.locator('#right').isVisible(), false);
    await button.click({ button: 'right' });
    assert.equal(await page.evaluate(() => window.settingsClicks), 1);
    await page.evaluate(() => window.stopBuddy());
    await page.evaluate(() => window.switchSession('C'));
    await page.waitForTimeout(650);
    assert.equal(await page.evaluate(() => window.menuClicks), 2);
  } finally {
    await browser.close();
  }
});
test('missing plugin stops with an error and never opens legacy UI or loops', async () => {
  const { browser, page, button } = await fixture(true, { manualClock: true });
  try {
    await page.evaluate(() => {
      window.pluginAvailable = false;
    });
    await button.click();
    await page.clock.runFor(7000);
    assert.match(await button.getAttribute('aria-description'), /未找到官方 Palboo/);
    await page.evaluate(() => window.switchSession('B'));
    // Let the 250 ms session poll observe B and its 750 ms stability window elapse.
    await page.clock.runFor(1250);
    assert.equal(await page.locator('#right').isVisible(), false);
    assert.equal(await page.evaluate(() => window.menuClicks), 1);
    assert.equal(await page.evaluate(() => window.legacyClicks), 0);
  } finally {
    await browser.close();
  }
});
test('unrelated menus and in-flight session changes are not adopted', async () => {
  const { browser, page, button } = await fixture();
  try {
    await page.evaluate(() => {
      const m = document.createElement('div');
      m.id = 'unrelated';
      m.setAttribute('role', 'menu');
      m.textContent = '其他菜单';
      document.body.append(m);
    });
    await button.click();
    await page.waitForFunction(() =>
      document
        .querySelector('#preview-button')
        .shadowRoot.querySelector('button')
        .getAttribute('aria-description')
        .includes('请先关闭当前菜单'),
    );
    assert.equal(await page.evaluate(() => window.menuClicks), 0);
    await page.locator('#unrelated').evaluate((n) => n.remove());
    await page.evaluate(() => {
      window.createDelay = 500;
    });
    await button.click();
    await page.waitForFunction(() => window.menuClicks === 1);
    await page.evaluate(() => window.switchSession('B'));
    await page.waitForFunction(() =>
      document
        .querySelector('#preview-button')
        .shadowRoot.querySelector('button')
        .getAttribute('aria-description')
        .includes('聊天正在切换'),
    );
    assert.equal(await page.evaluate(() => window.opened), 0);
  } finally {
    await browser.close();
  }
});

test('current host conversation marker and New tab context menu open the plugin without a browser page', async () => {
  const { browser, page, button } = await fixture();
  try {
    await page.evaluate(() => {
      const host = document.querySelector('.app-shell-main-content-frame');
      host.className = 'current-host-layout';
      host.removeAttribute('data-conversation-id');
      const marker = document.createElement('div');
      marker.setAttribute('data-above-composer-conversation-id', 'current-A');
      document.querySelector('.thread-scroll-container').append(marker);
      const plus = document.getElementById('new');
      plus.setAttribute('aria-label', '新标签页');
      // 新版统一标签条位于主工具栏，不在旧 right-panel 容器内。
      document.getElementById('right').removeAttribute('data-app-shell-focus-area');
      const tabs = document.getElementById('tabs');
      tabs.setAttribute('role', 'tablist');
      tabs.setAttribute('aria-label', '任务选项卡');
      document.getElementById('toggle').setAttribute('aria-label', '显示标签页');
      const split = document.createElement('button');
      split.setAttribute('aria-label', '进入分屏视图');
      split.setAttribute('aria-pressed', 'false');
      window.splitOpened = false;
      split.onclick = () => {
        window.splitOpened = true;
        split.setAttribute('aria-pressed', 'true');
      };
      document.body.append(split);
      const menu = plus.onclick;
      window.browserPages = 0;
      plus.onclick = () => window.browserPages++;
      plus.oncontextmenu = (event) => {
        event.preventDefault();
        menu.call(plus, event);
      };
    });
    const split = page.getByRole('button', { name: '进入分屏视图' });
    for (const restriction of ['hidden', 'disabled', 'aria-disabled']) {
      await split.evaluate((node, restriction) => {
        if (restriction === 'hidden') {
          Object.defineProperty(document, 'visibilityState', {
            configurable: true,
            value: 'hidden',
          });
        } else node.setAttribute(restriction, 'true');
      }, restriction);
      await button.click();
      const reason = restriction === 'hidden' ? '当前窗口不可见' : '官方分屏入口当前不可用';
      await page.waitForFunction(
        (reason) =>
          document
            .querySelector('#preview-button')
            .shadowRoot.querySelector('button')
            .getAttribute('aria-description')
            ?.includes(reason),
        reason,
      );
      assert.deepEqual(
        await page.evaluate(() => [window.splitOpened, window.menuClicks, window.opened]),
        [false, 0, 0],
      );
      await split.evaluate((node, restriction) => {
        if (restriction === 'hidden') delete document.visibilityState;
        else node.removeAttribute(restriction);
      }, restriction);
    }
    await button.click();
    await page.waitForFunction(() => window.opened === 1);
    assert.equal(await page.evaluate(() => window.browserPages), 0);
    assert.equal(await page.evaluate(() => window.splitOpened), true);
    assert.equal(await page.evaluate(() => window.menuClicks), 1);
  } finally {
    await browser.close();
  }
});

test('plugin entry requires one identified main chat and uses the visible controls in an empty or existing panel', async () => {
  const sharedBrowser = await chromium.launch({ headless: true });
  try {
    for (const entry of ['existing', 'empty']) {
      for (const marker of ['ancestor', 'composer']) {
        for (const second of ['absent', 'main', 'right-panel', 'dialog']) {
          const { page, button } = await fixture(true, { manualClock: true, sharedBrowser });
          try {
            await page.evaluate(
              ({ marker, second }) => {
                const main = document.querySelector('.app-shell-main-content-frame');
                if (marker === 'composer') {
                  main.removeAttribute('data-conversation-id');
                  const composer = document.createElement('div');
                  composer.setAttribute('data-above-composer-conversation-id', 'A');
                  main.firstElementChild.append(composer);
                }
                if (second !== 'absent') {
                  const other = document.createElement('section');
                  if (second === 'right-panel')
                    other.setAttribute('data-app-shell-focus-area', 'right-panel');
                  if (second === 'dialog') other.setAttribute('role', 'dialog');
                  other.setAttribute('data-conversation-id', 'B');
                  other.innerHTML = '<div class="thread-scroll-container">another fixture</div>';
                  document.body.append(other);
                }
              },
              { marker, second },
            );
            if (entry === 'empty')
              await page.evaluate(() => {
                const plus = document.getElementById('new');
                const right = document.getElementById('right');
                const originalMenu = plus.onclick;
                document.getElementById('toggle').remove();
                plus.remove();
                const start = document.createElement('button');
                start.textContent = '新建标签页';
                start.onclick = () => {
                  start.remove();
                  right.hidden = false;
                  const more = document.createElement('button');
                  more.textContent = '更多工具…';
                  more.setAttribute('aria-haspopup', 'menu');
                  // Match the host's menu primitive: a naked click is not its activation event.
                  more.onkeydown = (event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      originalMenu.call(plus, event);
                    }
                  };
                  right.append(more);
                };
                document.body.append(start);
                const hidden = document.createElement('div');
                hidden.setAttribute('aria-hidden', 'true');
                hidden.innerHTML = '<button aria-label="新建标签页">hidden duplicate</button>';
                document.body.append(hidden);
                const offscreen = document.createElement('button');
                offscreen.textContent = '新建标签页';
                offscreen.style.cssText = 'position:absolute;left:-2000px';
                document.body.append(offscreen);
              });
            await button.evaluate((node) => node.click());
            await page.clock.runFor(6000);
            const expected = second === 'main' ? 0 : 1;
            const label = JSON.stringify({ entry, marker, second });
            assert.deepEqual(
              await page.evaluate(() => [window.opened, window.menuClicks, window.legacyClicks]),
              [expected, expected, 0],
              label,
            );
            if (!expected)
              assert.match(await button.getAttribute('aria-description'), /无法唯一识别/, label);
          } finally {
            await page.close();
          }
        }
      }
    }
  } finally {
    await sharedBrowser.close();
  }
});

test('following stays armed after an interrupted session and a later session can recover', async () => {
  const { browser, page, button } = await fixture(true, { manualClock: true });
  try {
    await button.evaluate((node) => node.click());
    await page.clock.runFor(600);
    await page.waitForFunction(() => window.opened === 1);
    for (const shortLived of ['transient-1', 'transient-2']) {
      await page.evaluate((id) => window.switchSession(id), shortLived);
      await page.clock.runFor(500);
      assert.equal(
        await page.evaluate(() => window.menuClicks),
        1,
        'a transient chat cannot claim the plugin',
      );
    }
    // B never finishes loading its plugin. Navigation to C must cancel B, not disable follow.
    await page.evaluate(() => {
      window.pluginAvailable = false;
      window.switchSession('B');
    });
    await page.clock.runFor(1100);
    assert.equal(await page.evaluate(() => window.menuClicks), 2);
    await page.evaluate(() => {
      document.querySelectorAll('[role="menu"]').forEach((n) => n.remove());
      window.pluginAvailable = true;
      window.switchSession('C');
    });
    await page.clock.runFor(2000);
    assert.equal(await page.evaluate(() => window.opened), 2);
    assert.equal(await page.evaluate(() => window.menuClicks), 3);
    // A real DOM transition between the toggle click and the next control lookup
    // cancels this attempt. The original chat is visible again when cancellation settles.
    await page.evaluate(() => {
      const chat = document.querySelector('.app-shell-main-content-frame');
      window.attemptsByChat = {};
      document.querySelector('#toggle').onclick = () => {
        const id = chat.getAttribute('data-conversation-id');
        window.attemptsByChat[id] = (window.attemptsByChat[id] || 0) + 1;
        chat.setAttribute('data-conversation-id', 'interrupted');
        queueMicrotask(() => chat.setAttribute('data-conversation-id', id));
      };
    });
    const ids = Array.from({ length: 32 }, (_, index) => 'candidate-' + index);
    // The first revisit is still remembered. The 33rd distinct failed chat evicts the oldest.
    const visits = [...ids, ids[0], 'candidate-32', ids[0], ids[31]];
    const expected = {};
    const remembered = [];
    for (const id of visits) {
      const alreadyRetried = remembered.includes(id);
      if (!alreadyRetried) {
        remembered.push(id);
        if (remembered.length > 32) remembered.shift();
      }
      expected[id] = (expected[id] || 0) + (alreadyRetried ? 1 : 2);
      await page.evaluate((id) => window.switchSession(id), id);
      await page.clock.runFor(3000);
      assert.equal(await page.evaluate((id) => window.attemptsByChat[id], id), expected[id], id);
    }
    assert.equal(await page.evaluate(() => window.opened), 2);
  } finally {
    await browser.close();
  }
});

test('plugin selection that hides the chat in full view is restored to split before success', async () => {
  const { browser, page, button } = await fixture();
  try {
    await page.evaluate(() => {
      const plus = document.getElementById('new');
      const openMenu = plus.onclick;
      plus.onclick = (event) => {
        openMenu.call(plus, event);
        const item = document.querySelector('[role="menuitem"]');
        const select = item.onclick;
        item.onclick = (event) => {
          document.querySelector('.app-shell-main-content-frame').setAttribute('hidden', '');
          const split = document.createElement('button');
          split.textContent = '进入分屏视图';
          split.setAttribute('aria-pressed', 'false');
          split.onclick = () => {
            document.querySelector('.app-shell-main-content-frame').removeAttribute('hidden');
            split.setAttribute('aria-pressed', 'true');
          };
          document.body.append(split);
          select.call(item, event);
        };
      };
    });
    await button.click();
    await page.waitForFunction(() => window.opened === 1);
    assert.equal(await page.locator('.app-shell-main-content-frame').isVisible(), true);
  } finally {
    await browser.close();
  }
});

test('occluded duplicate controls do not block the active official control', async () => {
  const { browser, page, button } = await fixture();
  try {
    await page.evaluate(() => {
      const holder = document.createElement('div');
      holder.style.cssText = 'position:fixed;left:0;top:400px;width:220px;height:60px';
      holder.innerHTML =
        '<button aria-label="显示/隐藏侧边面板" aria-pressed="false">covered</button><div style="position:absolute;inset:0;background:gray"></div>';
      document.body.append(holder);
    });
    await button.click();
    await page.waitForFunction(() => window.opened === 1);
    assert.equal(await page.evaluate(() => window.menuClicks), 1);
  } finally {
    await browser.close();
  }
});

test('only explicit preview enables plugin clicks and disabling it cancels session following', async () => {
  const { browser, page, button } = await fixture(false, { manualClock: true });
  try {
    let legacy = 0,
      opened = 0;
    for (const value of [undefined, false, 'true', true, false]) {
      await page.evaluate((value) => window.setPreview(value), value);
      await button.evaluate((node) => node.click());
      await page.clock.runFor(600);
      if (value === true) opened++;
      else legacy++;
      assert.deepEqual(
        await page.evaluate(() => [window.legacyClicks, window.menuClicks, window.opened]),
        [legacy, opened, opened],
        String(value),
      );
      assert.equal(await button.getAttribute('title'), null);
    }
    await page.evaluate(() => window.switchSession('B'));
    await page.clock.runFor(1100);
    assert.deepEqual(await page.evaluate(() => [window.menuClicks, window.opened]), [1, 1]);
  } finally {
    await browser.close();
  }
});
