/*
 * [INPUT]: 实际 React PanelSettings 与隔离浏览器中的合成外观 API。
 * [OUTPUT]: 内容/容器及分形式字体、默认关闭的新聊天/Dots开关逐字段保存，保留旧字体/布局/材质/尺寸并核对数值范围。
 * [POS]: Web 设置交互契约，不连接真实宿主。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright';

test('workbench settings save only their own preference fields', { timeout: 75000 }, async () => {
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { flushSync } from 'react-dom';
        import { PanelSettings } from './ui/settings/panel-settings';
        const root = createRoot(document.getElementById('root')); window.renderSettings = (value, advanced = true, desktopActive = true) => flushSync(() => root.render(
          <><PanelSettings value={value} outsideAvailable={true} advanced={advanced} desktopActive={desktopActive} /><PanelSettings value={value} section="next" /></>));`,
      resolveDir: new URL('..', import.meta.url).pathname,
      loader: 'tsx',
    },
    bundle: true,
    write: false,
    format: 'iife',
  });

  const browser = await chromium.launch({
    executablePath: process.env.PALBOO_CHROME_BIN || undefined,
  });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(10000);
    const saves = [];
    let prefs = {
      revision: 0,
      webRevision: 0,
      detached: false,
      alwaysOnTop: false,
      position: null,
      ui: {
        open: true,
        activeTab: 'next',
        width: 510,
        height: 600,
        layoutMode: 'capsule',
        dockWidth: 340.6875,
        splitRatio: 0.45,
        dockOpen: true,
        material: 'frosted',
        liquidVariant: 'regular',
        fontOffset: 10.130000000000003,
        labelOnly: false,
        promptClickMode: 'fill',
        viewOrder: ['next', 'outline'],
      },
    };
    await page.route('http://settings.test/**', async (route) => {
      if (route.request().url().endsWith('/api/appearance')) {
        const input = route.request().postDataJSON();
        saves.push(input);
        assert.equal(input.expectedRevision, prefs.revision);
        prefs = {
          ...prefs,
          ...input,
          revision: prefs.revision + 1,
          webRevision: prefs.webRevision + 1,
          ui: { ...prefs.ui, ...input.ui },
        };
        await route.fulfill({ json: prefs });
        await page.evaluate((value) => window.renderSettings(value), prefs);
      } else {
        await route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' });
      }
    });
    await page.goto('http://settings.test/');
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.evaluate((value) => {
      window.notices = [];
      window.renderSettings(value);
    }, prefs);
    await page.locator('#settings-surfaces-more summary').click();
    for (const [label, key, fallback, next] of [
      ['单击', 'launcherAction', 'inside', 'outside'],
      ['双击', 'launcherDoubleAction', 'toggle', 'settings'],
      ['右键', 'launcherContextAction', 'settings', 'inside'],
    ]) {
      const control = page.getByLabel(label, { exact: true });
      assert.equal(await control.inputValue(), fallback);
      await control.selectOption(next);
      await page.waitForFunction(() => !document.querySelector('#launcher-click-action').disabled);
      assert.deepEqual(Object.keys(saves.at(-1)).sort(), ['expectedRevision', key].sort());
      assert.equal(saves.at(-1)[key], next);
    }
    await page.locator('#settings-fonts').waitFor({ state: 'visible' });
    await page.locator('#settings-fonts > summary').click();
    await page.locator('#typography-surface').selectOption('sidebar');
    const mode = page.locator('#typography-sidebar-mode');
    const source = page.locator('#typography-sidebar-source');
    const scale = page.locator('#typography-sidebar-scale');
    assert.equal(await mode.inputValue(), 'follow');
    assert.equal(await source.inputValue(), 'body');
    const newChat = page.getByRole('switch', { name: '在新聊天中启用 Palboo', exact: true });
    const dots = page.getByRole('switch', { name: '在 Dots 中启用 Palboo', exact: true });
    assert.equal(await newChat.getAttribute('aria-checked'), 'false');
    assert.equal(await dots.getAttribute('aria-checked'), 'false');
    await newChat.click();
    await page.waitForFunction(
      () =>
        document.querySelector('#sidebar-new-chat [role=switch]')?.getAttribute('aria-checked') ===
        'true',
    );
    assert.deepEqual(saves.at(-1).ui, { sidebarNewChat: true });
    assert.equal(await dots.getAttribute('aria-checked'), 'false');
    await dots.click();
    await page.waitForFunction(
      () =>
        document.querySelector('#sidebar-dots [role=switch]')?.getAttribute('aria-checked') ===
        'true',
    );
    assert.deepEqual(saves.at(-1).ui, { sidebarDots: true });
    await newChat.click();
    await page.waitForFunction(
      () =>
        document.querySelector('#sidebar-new-chat [role=switch]')?.getAttribute('aria-checked') ===
        'false',
    );
    assert.deepEqual(saves.at(-1).ui, { sidebarNewChat: false });
    assert.equal(await dots.getAttribute('aria-checked'), 'true');
    const width = page.getByLabel('侧栏宽度', { exact: true });
    assert.equal(await width.inputValue(), '341');
    assert.equal(prefs.ui.dockWidth, 340.6875, 'displaying a legacy width must not rewrite it');
    for (const [input, rounded, writes] of [
      ['341.2', 341, 0],
      ['510.49', 510, 1],
      ['510.5', 511, 1],
      ['510.99', 511, 0],
      ['640', 640, 1],
    ]) {
      const before = saves.length;
      const previous = prefs;
      await width.fill(input);
      const saved = writes
        ? page.waitForResponse((r) => r.url().endsWith('/api/appearance'))
        : null;
      await width.press('Tab');
      if (saved) await (await saved).finished();
      await page.waitForFunction(() => !document.querySelector('#dock-width').matches(':disabled'));
      assert.equal(await width.inputValue(), String(rounded), input);
      assert.equal(saves.length - before, writes, input);
      if (writes) {
        assert.deepEqual(saves.at(-1).ui, { dockWidth: rounded });
        // A late snapshot of the previous revision must not undo the acknowledged width.
        for (const snapshot of [previous, prefs]) {
          await page.evaluate((value) => window.renderSettings(value), snapshot);
          assert.equal(await width.inputValue(), String(rounded), input);
        }
        assert.equal(saves.length - before, 1, input);
      }
    }
    await source.selectOption('session');
    await scale.fill('115');
    await scale.blur();
    await page.waitForFunction(() =>
      [...document.querySelectorAll('fieldset')].every((f) => !f.disabled),
    );
    await page.getByLabel('内容显示', { exact: true }).selectOption('true');
    await page.getByLabel('指令执行模式', { exact: true }).selectOption('hybrid');
    assert.equal(await page.getByText('已有草稿时只追加。', { exact: true }).count(), 0);
    await page.waitForFunction(() =>
      [...document.querySelectorAll('fieldset')].every((field) => !field.disabled),
    );
    await page.getByRole('switch', { name: '桌面窗口置顶' }).click();
    await page.waitForFunction(
      () =>
        document.querySelector('#window-pinning [role=switch]').getAttribute('aria-checked') ===
        'true',
    );
    assert.equal(prefs.ui.dockWidth, 640);
    assert.deepEqual(prefs.surfaceTypography.sidebar, {
      fontFamily: '',
      mode: 'follow',
      source: 'session',
      scale: 115,
      customSize: 16,
    });
    assert.equal(prefs.ui.fontOffset, 10.130000000000003);
    assert.equal(prefs.typography, undefined, 'surface edits do not rewrite legacy typography');
    assert.deepEqual(Object.keys(prefs.surfaceTypography), ['sidebar']);
    await mode.selectOption('custom');
    const font = page.locator('#typography-sidebar-size');
    await font.fill('18.5');
    await font.blur();
    await page.waitForFunction(() =>
      [...document.querySelectorAll('fieldset')].every((f) => !f.disabled),
    );
    assert.equal(prefs.surfaceTypography.sidebar.customSize, 18.5);
    await mode.selectOption('follow');
    assert.equal(await scale.inputValue(), '115');
    await mode.selectOption('custom');
    assert.equal(await font.inputValue(), '18.5');
    assert.equal(prefs.ui.fontSizes, undefined);
    assert.equal(prefs.ui.labelOnly, true);
    assert.equal(prefs.ui.promptClickMode, 'hybrid');
    assert.equal(prefs.alwaysOnTop, true);
    assert.equal(await page.getByLabel('入口位置', { exact: true }).count(), 0);
    for (const save of saves) {
      assert.equal('dockLayout' in (save.ui || {}), false);
      assert.equal('popoutLayout' in (save.ui || {}), false);
      assert.equal('material' in (save.ui || {}), false);
      assert.equal('layoutMode' in (save.ui || {}), false);
    }
    assert.equal(prefs.ui.width, 510);
    assert.equal(prefs.ui.height, 600);
    assert.equal(prefs.ui.material, 'frosted');
    assert.equal(await page.getByLabel('点击胶囊后展开为').count(), 0);
    await width.fill('200');
    await width.press('Tab');
    await page.getByRole('alert').waitFor();
    assert.equal(prefs.ui.dockWidth, 640);

    const beforeModeChange = saves.length;
    const windowOptions = page.locator('#settings-surfaces-more');
    const updateOptions = (advanced, desktopActive) =>
      page.evaluate(
        ({ value, advanced, desktopActive }) =>
          window.renderSettings(value, advanced, desktopActive),
        {
          value: prefs,
          advanced,
          desktopActive,
        },
      );
    await updateOptions(false, false);
    const pinning = page.getByRole('switch', { name: '桌面窗口置顶' });
    assert.equal(await newChat.isVisible(), prefs.ui.sidebarNewChat === true);
    assert.equal(await dots.isVisible(), prefs.ui.sidebarDots === true);
    assert.equal(await pinning.isVisible(), false);
    assert.equal(await width.isVisible(), false);
    await updateOptions(false, true);
    await windowOptions.waitFor();
    assert.equal(await pinning.isChecked(), true);
    assert.equal(await width.isVisible(), false);
    await updateOptions(true, false);
    assert.equal(await width.inputValue(), '640');
    assert.equal(saves.length, beforeModeChange, 'advanced visibility does not write preferences');
  } finally {
    await browser.close();
  }
});
