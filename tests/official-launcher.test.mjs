/* [INPUT]: Real launcher adapter in a synthetic host rail with delegated navigation.
 * [OUTPUT]: Official navigation/cleanup and a single Palboo entry without a separate website icon.
 * [POS]: Isolated integration test, no real host or plugin calls.
 * [PROTOCOL]: Keep tests/AGENTS.md in sync. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright';
const result = await build({
  stdin: {
    contents: `import {syncLauncher,stopLauncher,launcherButton,openPluginSettings} from './ui/surfaces/embedded/launcher.js';window.openSettings=openPluginSettings;window.stopLauncher=stopLauncher;window.launcherButton=launcherButton;window.refresh=()=>syncLauncher({reuseOfficial:window.reuseOfficial!==false,open:false,root:null,canUseOfficial:()=>window.chatReady,click:()=>window.toggles++,pointerDown:()=>{},keyDown:()=>{},settingsBrowser:()=>window.browserSettings++,settings:()=>window.externalSettings++,sites:window.sitesOptions});window.refresh();`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  format: 'iife',
  define: { PALBOO_DEVELOPMENT: 'true' },
});
async function fixture() {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  await page.setContent(
    '<nav class="group/sidebar-rail"><button id="official" aria-label="Palboo 看板">Palboo</button><button id="other">Other</button></nav><div class="app-shell-main-content-frame" data-conversation-id="A"><div class="thread-scroll-container">Fixture</div></div><button id="toggle" aria-label="显示/隐藏侧边面板" aria-pressed="false">Panel</button><div id="right" data-app-shell-focus-area="right-panel" hidden><button id="new" aria-label="打开侧边面板标签页">New</button><div id="tabs"></div></div>',
  );
  await page.evaluate(() => {
    window.chatReady = true;
    const right = document.getElementById('right'),
      toggle = document.getElementById('toggle');
    toggle.onclick = () => {
      right.hidden = !right.hidden;
      toggle.setAttribute('aria-pressed', String(!right.hidden));
    };
    window.createdTabs = 0;
    document.getElementById('new').onclick = () => {
      const menu = document.createElement('div');
      menu.setAttribute('role', 'menu');
      const item = document.createElement('button');
      item.setAttribute('role', 'menuitem');
      item.textContent = 'Palboo';
      item.onclick = () => {
        window.createdTabs++;
        menu.remove();
        document.getElementById('tabs').innerHTML =
          '<button role="tab" aria-selected="true">Palboo</button>';
      };
      menu.append(item);
      document.body.append(menu);
    };

    window.toggles =
      window.navigation =
      window.nativeSettings =
      window.externalSettings =
      window.browserSettings =
        0;
    document.body.addEventListener('click', (e) => {
      if (e.target.closest('#official')) window.navigation++;
    });
    document.body.addEventListener('contextmenu', (e) => {
      if (e.target.closest('#official')) {
        e.preventDefault();
        window.nativeSettings++;
      }
    });
  });
  await page.addScriptTag({ content: result.outputFiles[0].text });
  return { page, browser };
}
test('product rail keeps only Palboo without a separate website icon', async () => {
  const { page, browser } = await fixture();
  try {
    await page.evaluate(() => {
      window.reuseOfficial = false;
      window.sitesOptions = { enabled: true };
      window.refresh();
    });
    assert.equal(await page.locator('[data-palboo-launcher]').count(), 1);
    assert.equal(await page.locator('.palboo-sites-launcher,.palboo-sites-popover').count(), 0);
    assert.equal(await page.locator('[data-palboo-launcher] .csw-launcher-face').count(), 1);
  } finally {
    await browser.close();
  }
});
test('official entry toggles without navigation, removes duplicate icon and keeps native right-click and opens settings through the explicit action', async () => {
  const { page, browser } = await fixture();
  try {
    assert.equal(await page.locator('[data-palboo-launcher]').count(), 0);
    await page.locator('#official').click();
    await page.locator('#official').press('Enter');
    assert.deepEqual(
      await page.evaluate(() => ({ toggles: window.toggles, navigation: window.navigation })),
      { toggles: 2, navigation: 0 },
    );
    await page.locator('#official').evaluate((node) => {
      node.removeAttribute('aria-label');
      node.textContent = 'Palboo';
      node.title = 'Palboo';
    });
    await page.locator('#official').click({ button: 'right' });
    assert.equal(await page.evaluate(() => window.nativeSettings), 1);
    assert.equal(await page.locator('#right').isVisible(), false);
    await page.locator('#official').click({ button: 'right', modifiers: ['Alt'] });
    assert.equal(await page.evaluate(() => window.browserSettings), 1);
    assert.equal(await page.evaluate(() => window.nativeSettings), 1);
    assert.equal(await page.evaluate(() => window.toggles), 2);
    let created = 0;
    for (const [aria, text, title] of [
      [null, 'Palboo', 'Palboo'],
      ['Palboo 看板', 'Board', 'Host title'],
      [null, '', 'PALBOO'],
    ]) {
      await page.locator('#official').evaluate(
        (node, [aria, text, title]) => {
          if (aria === null) node.removeAttribute('aria-label');
          else node.setAttribute('aria-label', aria);
          node.textContent = text;
          node.title = title;
        },
        [aria, text, title],
      );
      for (const existing of [false, true]) {
        await page.evaluate((existing) => {
          if (!existing) {
            document.querySelector('#tabs').replaceChildren();
            document.querySelector('#right').hidden = true;
            document.querySelector('#toggle').setAttribute('aria-pressed', 'false');
          }
          delete document.querySelector('#official').dataset.buddySettingsStatus;
          window.openSettings();
        }, existing);
        await page.waitForFunction(
          () =>
            document.querySelector('#official').dataset.buddySettingsStatus ===
            '设置已在官方侧边页签打开。',
        );
        if (!existing) created++;
        assert.equal(await page.evaluate(() => window.createdTabs), created);
        assert.equal(await page.locator('#right [role=tab][aria-selected=true]').count(), 1);
        assert.equal(await page.locator('#right').isVisible(), true);
        assert.equal(await page.locator('[data-palboo-launcher]').count(), 0);
        assert.deepEqual(
          await page
            .locator('#official')
            .evaluate((node) => [
              window.launcherButton() === node,
              node.getAttribute('aria-label'),
              node.textContent,
              node.title,
            ]),
          [true, aria, text, title],
        );
      }
    }
    assert.deepEqual(
      await page.evaluate(() => ({
        native: window.nativeSettings,
        external: window.externalSettings,
        navigation: window.navigation,
        toggles: window.toggles,
      })),
      { native: 1, external: 0, navigation: 0, toggles: 2 },
    );
    await page.evaluate(() => {
      document.querySelector('[data-conversation-id]').setAttribute('data-conversation-id', 'B');
      document.getElementById('tabs').replaceChildren();
      document.getElementById('right').hidden = true;
      document.getElementById('toggle').setAttribute('aria-pressed', 'false');
    });
    await page.waitForTimeout(1200);
    assert.equal(await page.locator('#right').isVisible(), false);
    await page.evaluate(() => window.stopLauncher());
    await page.locator('#official').click();
    assert.equal(await page.evaluate(() => window.navigation), 1);
    await page.locator('#official').click({ button: 'right' });
    assert.equal(await page.evaluate(() => window.nativeSettings), 2);
  } finally {
    await browser.close();
  }
});
test('rail replacement rebinds once and non-chat pages retain native navigation', async () => {
  const { page, browser } = await fixture();
  try {
    await page.locator('nav').evaluate((n) => {
      n.innerHTML = '<button id="official" aria-label="PALBOO">PALBOO</button>';
    });
    await page.waitForFunction(
      () => window.launcherButton() === document.getElementById('official'),
    );
    await page.locator('#official').click();
    assert.equal(await page.evaluate(() => window.toggles), 1);
    await page.evaluate(() => {
      window.chatReady = false;
    });
    await page.locator('#official').click();
    assert.equal(await page.evaluate(() => window.navigation), 1);
    await page.evaluate(() => {
      window.chatReady = true;
      document.getElementById('official').setAttribute('aria-label', 'Another plugin');
    });
    await page.locator('#official').click();
    assert.equal(await page.evaluate(() => window.toggles), 1);
  } finally {
    await browser.close();
  }
});
test('ambiguous official buttons are not intercepted', async () => {
  const { page, browser } = await fixture();
  try {
    await page
      .locator('nav')
      .evaluate((n) =>
        n.insertAdjacentHTML('beforeend', '<button aria-label="Palboo">Second</button>'),
      );
    await page.waitForSelector('[data-palboo-launcher]');
    await page.locator('#official').click();
    assert.equal(await page.evaluate(() => window.navigation), 1);
    assert.equal(await page.evaluate(() => window.toggles), 0);
  } finally {
    await browser.close();
  }
});

test('default product entry works independently with the plugin button present or absent', async () => {
  const { page, browser } = await fixture();
  try {
    await page.evaluate(() => {
      window.reuseOfficial = false;
      window.refresh();
    });
    const eye = page
      .locator('[data-palboo-launcher]')
      .getByRole('button', { name: 'Palboo', exact: true });
    await eye.click();
    assert.equal(await page.evaluate(() => window.toggles), 1);
    await page.locator('#official').click();
    assert.equal(await page.evaluate(() => window.navigation), 1);
    await page.locator('#official').evaluate((node) => node.remove());
    await eye.click();
    assert.equal(await page.evaluate(() => window.toggles), 2);
    await eye.click({ button: 'right', modifiers: ['Alt'] });
    assert.equal(await page.evaluate(() => window.browserSettings), 1);
  } finally {
    await browser.close();
  }
});

test('new-chat sidebar actions open settings on right-click and retain native left click', async () => {
  const { page, browser } = await fixture();
  try {
    await page.evaluate(() => {
      document.body.insertAdjacentHTML(
        'beforeend',
        '<aside class="app-shell-left-panel"><nav><div data-codex-tab-conversation-drop-target><button id="new-chat-action"><span>新聊天</span></button></div><button id="icon" aria-label="New chat"></button><section data-app-action-sidebar-section><button id="project-new" aria-label="在 Palboo 中开启新聊天"></button></section><div data-app-action-sidebar-thread-row><button id="thread" aria-label="New chat"></button></div></nav></aside>',
      );
      document.querySelector('#new-chat-action').onclick = () => window.toggles++;
    });
    for (const target of ['#new-chat-action span', '#icon', '#project-new'])
      await page.locator(target).dispatchEvent('contextmenu', { button: 2 });
    assert.equal(await page.evaluate(() => window.browserSettings), 3);
    await page.locator('#new-chat-action').click();
    await page.locator('#thread').dispatchEvent('contextmenu', { button: 2 });
    assert.deepEqual(await page.evaluate(() => [window.browserSettings, window.toggles]), [3, 1]);
    await page.evaluate(() => window.stopLauncher());
    await page.locator('#new-chat-action').dispatchEvent('contextmenu', { button: 2 });
    assert.equal(await page.evaluate(() => window.browserSettings), 3);
  } finally {
    await browser.close();
  }
});
