/*
 * [INPUT]: e2e.mjs 提供的浏览器、宿主、本机 API 和合成建议。
 * [OUTPUT]: checkPopout 的状态投影、宿主强调色同步、呈现握手、阅读接续、交接反转、受限操作及像素检查；失败时保留交接响应与提示。
 * [POS]: 端到端测试的弹出窗口子流程。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
 */
import { diagnosticTimeout, failureStep, reportFixtureFailure } from './e2e-failure.mjs';
import { showWorkbenchView } from './workbench-actions.mjs';

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export async function checkPopout({
  browser,
  desktop,
  api,
  base,
  runtime,
  dataDir,
  output,
  errors,
  record,
  waitFor,
  delay,
  generate,
  suggestions,
}) {
  await generate();
  await desktop.evaluate(() => window.__companionFloatingPanel.setMaterial('native-glass'));
  const position = await desktop.evaluate(() => ({
    ...window.__companionFloatingPanel.state.position,
  }));
  const preferences = await desktop.evaluate(() =>
    window.__companionFloatingPanel.panelPreferences(),
  );
  const popoutHeight = Math.max(440, preferences.height);
  const detachIcon = await desktop.locator('[data-action="detach"] svg').innerHTML();
  const originalAccent = await desktop.evaluate(() => {
    const style = document.documentElement.style;
    const old = style.getPropertyValue('--codex-theme-accent-color');
    style.setProperty('--codex-theme-accent-color', 'rgb(48, 164, 108)');
    return old;
  });
  await desktop.getByRole('button', { name: 'Palboo', exact: true }).dblclick({ delay: 80 });
  await waitFor(
    async () =>
      !(await desktop.evaluate(() => window.__companionFloatingPanel.state.detachPending)),
    'Double-click detach did not finish',
  );
  assert.equal(
    await desktop.evaluate(() => window.__companionFloatingPanel.state.open),
    true,
    'Double click must reverse collapse and leave the panel expanded',
  );
  const opened = await api('panel/open', {});
  assert.equal(opened.status, 200, JSON.stringify(opened.body));
  const lease = opened.body.lease;
  assert.ok(lease);
  assert.notEqual(
    await desktop
      .locator('[data-companion-stepwise-root]')
      .evaluate((node) => getComputedStyle(node).visibility),
    'hidden',
  );
  const context = await browser.newContext({
    locale: 'zh-CN',
    viewport: { width: preferences.width + 24, height: popoutHeight + 24 },
    colorScheme: 'light',
  });
  const pop = await context.newPage();
  pop.on('pageerror', (error) => errors.push(`popout: ${error.message}`));
  const native = [];
  let acknowledgeShow = false;
  const commandResults = [];
  const handoffResponses = [];
  pop.on('response', async (response) => {
    if (response.url().endsWith('/panel/command'))
      commandResults.push(await response.json().catch(() => null));
    const endpoint = new URL(response.url()).pathname.split('/').at(-1);
    if (['ready', 'presented', 'anchor', 'preferences', 'dock'].includes(endpoint)) {
      const result = await response.json().catch(() => null);
      handoffResponses.push({
        endpoint,
        status: response.status(),
        expectedRevision: response.request().postDataJSON()?.expectedRevision,
        revision: result?.revision,
        message: result?.message,
      });
    }
  });
  await pop.exposeFunction('__testNative', async (message) => {
    native.push(message);
    if (message.kind === 'resize') {
      await pop.setViewportSize({ width: 524, height: 504 });
      await pop.waitForFunction(() => window.__companionFloatingPanel.state.height === 480);
      // Model an asynchronous native mouse-up; dimensions can arrive before the gesture ends.
      await delay(150);
      await pop.evaluate(() => window.__companionFloatingPanel.nativeGestureEnded());
    }
    if (message.kind === 'size') {
      await pop.setViewportSize({ width: message.width, height: message.height });
      await pop.evaluate((id) => window.__companionPopout.resized(id), message.id);
    }
    if (message.kind === 'show' && acknowledgeShow) {
      await pop.evaluate(() => window.__companionPopout.presented());
    }
  });
  await pop.addInitScript(() => {
    window.ipc = {
      postMessage: (raw) => {
        void window.__testNative(JSON.parse(raw));
      },
    };
  });
  const dockWithKeyboard = async () => {
    await pop.locator('.csw-panel').hover();
    const pin = pop.locator('[data-action=pin]');
    await pin.focus();
    assert.equal(await pin.evaluate((node) => document.activeElement === node), true);
    await pin.press('Alt+Enter');
  };
  const state = () =>
    pop.evaluate(() => {
      const p = window.__companionFloatingPanel;
      return (
        p && {
          open: p.state.open,
          count: p.state.prompts.length,
          tab: p.state.activeTab,
          busy: !!p.state.morphAnimation || !!p.state.viewTransitioning,
          material: p.state.material,
          theme: p.state.theme,
        }
      );
    });
  const settle = () =>
    waitFor(async () => (await state()) && !(await state()).busy, 'Popout transition stuck');
  const launcherAnchor = () =>
    desktop.getByRole('button', { name: 'Palboo', exact: true }).evaluate((button) => {
      const rect = button.getBoundingClientRect();
      const border = Math.max(0, (outerWidth - innerWidth) / 2);
      const titlebar = Math.max(0, outerHeight - innerHeight - border);
      return {
        x: screenX + border + rect.left,
        y: screenY + titlebar + rect.top,
        width: rect.width,
        height: rect.height,
      };
    });
  try {
    await pop.goto(`${base}/panel#token=${runtime.token}&lease=${lease}`);
    await waitFor(
      async () => native.some((item) => item.kind === 'show') && (await state())?.count === 4,
      'Popout did not become ready',
    );
    assert.equal(pop.url(), `${base}/panel`);
    const prepared = (await api('panel/state', { lease })).body;
    assert.equal(prepared.ready, true);
    assert.equal(prepared.presented, false);
    assert.notEqual(
      await desktop
        .locator('[data-companion-stepwise-root]')
        .evaluate((node) => getComputedStyle(node).visibility),
      'hidden',
      'ready must not hide the source',
    );
    acknowledgeShow = true;
    await pop.evaluate(() => window.__companionPopout.presented());
    assert.equal((await api('panel/state', { lease })).body.presented, true);
    const home = await api('panel/anchor', { lease });
    assert.equal(home.status, 200);
    assert.deepEqual(
      home.body.anchor,
      await launcherAnchor(),
      'Hidden embedded panel must return to the visible rail launcher',
    );
    assert.ok(Number.isFinite(home.body.anchor.x) && Number.isFinite(home.body.anchor.y));
    await desktop.evaluate(() =>
      Object.defineProperty(document, 'hidden', { configurable: true, value: true }),
    );
    try {
      const occluded = (await api('panel/anchor', { lease })).body.anchor;
      assert.deepEqual(
        occluded,
        home.body.anchor,
        'An occluded host must retain the return coordinates',
      );
    } finally {
      await desktop.evaluate(() => delete document.hidden);
    }
    assert.notEqual((await api('panel/anchor', { lease: 'expired' })).status, 200);
    record('内容就绪保留内嵌，原生呈现确认后才交接');

    const accent = (page) =>
      page
        .locator('[data-companion-stepwise-root]')
        .evaluate((node) => getComputedStyle(node).getPropertyValue('--csw-accent').trim());
    await waitFor(
      async () => (await accent(pop)) === 'rgb(48, 164, 108)',
      'Popout lost the host accent on detach',
    );
    for (const color of ['rgb(172, 73, 201)', 'rgb(48, 164, 108)']) {
      await desktop.evaluate((color) => {
        document.documentElement.style.setProperty('--codex-theme-accent-color', color);
      }, color);
      await waitFor(
        async () => (await accent(pop)) === color && (await accent(desktop)) === color,
        'Detached popout did not follow host accent changes',
      );
    }
    await desktop.evaluate((old) => {
      const style = document.documentElement.style;
      if (old) style.setProperty('--codex-theme-accent-color', old);
      else style.removeProperty('--codex-theme-accent-color');
    }, originalAccent);
    await waitFor(
      async () => (await accent(pop)) === (await accent(desktop)),
      'Removing the host accent left a stale popout color',
    );
    for (const [hostToken, panelToken, color] of [
      ['--color-token-text-primary', '--csw-text', 'rgb(30, 35, 40)'],
      ['--color-background-elevated-primary-opaque', '--csw-surface-opaque', 'rgb(245, 239, 230)'],
      ['--color-token-list-hover-background', '--csw-hover', 'rgba(172, 73, 201, 0.1)'],
    ]) {
      const previous = await desktop.evaluate(
        ([token, value]) => {
          const old = document.documentElement.style.getPropertyValue(token);
          document.documentElement.style.setProperty(token, value);
          return old;
        },
        [hostToken, color],
      );
      await waitFor(
        () =>
          pop
            .locator('[data-companion-stepwise-root]')
            .evaluate(
              (node, token) => getComputedStyle(node).getPropertyValue(token).trim(),
              panelToken,
            )
            .then((value) => value === color),
        'Host semantic palette did not reach popout',
      );
      await desktop.evaluate(
        ([token, value]) =>
          value
            ? document.documentElement.style.setProperty(token, value)
            : document.documentElement.style.removeProperty(token),
        [hostToken, previous],
      );
    }
    const retained = await pop.evaluate(async () => {
      const panel = window.__companionFloatingPanel;
      const theme = panel.state.theme;
      const result = await window.__companionPopout.request('state');
      result.snapshot = null;
      await panel.receivePanelState(result, false);
      return [theme, panel.state.theme];
    });
    assert.equal(retained[0], retained[1], 'Missing snapshot retains the last Codex theme');
    record('弹出继承宿主主题色，隐藏内嵌后仍同步换色和默认色恢复');
    await waitFor(
      async () =>
        (await desktop
          .locator('[data-companion-stepwise-root]')
          .evaluate((node) => getComputedStyle(node).visibility)) === 'hidden',
      'Embedded capsule stayed visible',
    );
    // The host has a global border-box reset; the standalone page deliberately does not.
    // Shared controls keep the same geometry; pane sizes follow independent layouts.
    await settle();
    const geometry = () => {
      const names = ['.csw-head', '.csw-body', '[data-refresh="next"]'];
      return names.map((name) => {
        const element = document.querySelector(name),
          style = getComputedStyle(element);
        const rect = element.getBoundingClientRect();
        return {
          name,
          width: rect.width,
          height: rect.height,
          font: style.fontSize,
          padding: style.padding,
          box: style.boxSizing,
        };
      });
    };
    const hostGeometry = await desktop.evaluate(geometry);
    const popGeometry = await pop.evaluate(geometry);
    for (let i = 0; i < hostGeometry.length; i++) {
      if (hostGeometry[i].name === '.csw-head') {
        assert.equal(Math.round(hostGeometry[i].height), 16, 'embedded breathing room');
        assert.equal(Math.round(popGeometry[i].height), 44, 'desktop window toolbar');
        continue;
      }
      if (hostGeometry[i].name !== '.csw-body') {
        assert.ok(
          Math.abs(hostGeometry[i].width - popGeometry[i].width) < 1,
          `host/popout ${hostGeometry[i].name} width differs: ${JSON.stringify({ hostGeometry, popGeometry })}`,
        );
        assert.ok(
          Math.abs(hostGeometry[i].height - popGeometry[i].height) < 1,
          `host/popout ${hostGeometry[i].name} height differs: ${JSON.stringify({ hostGeometry, popGeometry })}`,
        );
      }
      assert.equal(
        hostGeometry[i].font,
        popGeometry[i].font,
        JSON.stringify({ hostGeometry, popGeometry }),
      );
      assert.equal(hostGeometry[i].padding, popGeometry[i].padding);
      assert.equal(popGeometry[i].box, 'border-box');
    }
    assert.equal(await pop.locator('.csw-desktop-source').count(), 0);
    record('内嵌与弹出共享盒模型、标题栏、正文区域及控件字体');
    const visibleEmbedded = await desktop
      .locator('[data-companion-stepwise-root]')
      .evaluate((node) =>
        [...node.querySelectorAll('*')]
          .filter(
            (child) =>
              getComputedStyle(child).visibility === 'visible' && child.getClientRects().length,
          )
          .map((child) => child.className),
      );
    await desktop.screenshot({ path: join(output, 'embedded-detached.png') });
    assert.deepEqual(visibleEmbedded, [], 'Detached capsule descendants must not remain visible');
    assert.equal(
      await desktop.locator('[data-companion-stepwise-root]').evaluate((node) => node.inert),
      true,
    );
    // Compare actual pixels: a hidden SVG/backdrop surface can still leave a compositor artifact.
    for (const theme of ['light', 'dark']) {
      await pop.emulateMedia({ colorScheme: theme === 'dark' ? 'light' : 'dark' });
      await desktop.evaluate(
        (theme) => document.documentElement.classList.toggle('dark', theme === 'dark'),
        theme,
      );
      await waitFor(
        async () => (await state()).theme === theme,
        'Popout system theme did not synchronize',
      );
      for (const material of ['matte', 'frosted', 'native-glass']) {
        await api('panel/preferences', { lease, ui: { ...preferences, material } });
        await waitFor(
          async () =>
            await desktop.evaluate(
              (material) => window.__companionFloatingPanel.state.material === material,
              material,
            ),
          'Detached material did not synchronize',
        );
        const name = `embedded-${theme}-${material}`;
        const detachedImage = await desktop.screenshot({
          path: join(output, `${name}-detached.png`),
        });
        await desktop.locator('[data-companion-stepwise-root]').evaluate((node) => {
          node.style.display = 'none';
        });
        const absentImage = await desktop.screenshot({ path: join(output, `${name}-absent.png`) });
        await desktop.locator('[data-companion-stepwise-root]').evaluate((node) => {
          node.style.removeProperty('display');
        });
        assert.ok(
          detachedImage.equals(absentImage),
          `${name}: detached pixels must match the host with the entire subtree removed`,
        );
      }
    }
    await desktop.evaluate(() => document.documentElement.classList.remove('dark'));
    await pop.emulateMedia({ colorScheme: 'light' });
    await waitFor(async () => (await state()).theme === 'light', 'Theme did not restore');
    assert.equal(await pop.locator('[data-action=theme]').count(), 0);
    const commandCount = commandResults.length;
    await pop.emulateMedia({ colorScheme: 'dark' });
    await delay(500);
    assert.equal((await state()).theme, 'light');
    assert.equal(commandResults.length, commandCount);
    assert.equal(
      native.some((message) => message.kind === 'system-theme'),
      false,
    );
    record('浮窗和宿主主题一致，系统明暗变化不覆盖宿主，不再提供主题控制');
    record('三材质 × 明暗模式：弹出后宿主像素与完整移除胶囊完全一致');
    await desktop.evaluate(() => {
      const p = window.__companionFloatingPanel;
      p.state.root.remove();
      p.renderFloat();
    });
    assert.equal(
      await desktop
        .locator('[data-companion-stepwise-root]')
        .evaluate(
          (node) =>
            node.inert &&
            [...node.querySelectorAll('*')].every(
              (child) => getComputedStyle(child).visibility === 'hidden',
            ),
        ),
      true,
    );
    assert.equal(await pop.locator('[data-companion-stepwise-root]').count(), 1);
    assert.equal(await pop.locator('[data-action="pin"]').count(), 1);
    assert.equal((await api('panel/state', { lease: 'obsolete' })).status, 400);
    assert.equal(
      (
        await api('panel/request', {
          lease,
          request: { id: 'test', path: '/stepwise/generate', payload: {} },
        })
      ).status,
      400,
    );
    await showWorkbenchView(pop, 'next');
    const headerTop = (await pop.locator('.csw-head').boundingBox()).y;
    await pop.locator('[data-view-body=next]').evaluate((body) => {
      body.scrollTop = body.scrollHeight;
    });
    assert.equal((await pop.locator('.csw-head').boundingBox()).y, headerTop);
    const preview = await pop.locator('.csw-prompt-preview').boundingBox();
    assert.ok(preview.y + preview.height <= pop.viewportSize().height);
    await pop.locator('[data-view-body=next]').evaluate((body) => {
      body.scrollTop = 0;
    });
    record('弹出窗口就绪后隐藏宿主、独立页面无重复实例、旧窗口凭据拒绝');

    await pop.locator('.csw-row[data-index="0"]').click();
    const composer = desktop.getByRole('textbox', { name: '测试草稿' });
    await waitFor(
      async () => (await composer.textContent()) === suggestions[0].prompt,
      'Popout did not fill host',
    );
    const submissions = await desktop.evaluate(() => window.submitCount);
    await composer.fill('已有草稿');
    await pop.locator('.csw-row[data-index="1"]').click();
    await waitFor(
      async () => (await composer.innerText()) === '已有草稿\n' + suggestions[1].prompt,
      'Popout append failed',
    );
    assert.equal(await pop.locator('dialog[open]').count(), 0);
    assert.equal(await desktop.evaluate(() => window.submitCount), submissions);
    await composer.fill('');
    record('独立浮窗直接保留并追加草稿，不弹确认、不自动发送');
    await pop.locator('[data-quick-prompt="1"]').click();
    await waitFor(
      async () => (await composer.textContent()) === '执行',
      'Popout shortcut did not fill host',
    );
    assert.equal(await desktop.evaluate(() => window.submitCount), submissions);
    await composer.fill('已有草稿');
    await pop.locator('[data-quick-prompt="0"]').click();
    await waitFor(
      async () => (await composer.innerText()) === '已有草稿\n继续',
      'Shortcut append failed',
    );
    assert.equal(await desktop.evaluate(() => window.submitCount), submissions);
    await composer.fill('');
    record('常用提示词经浮窗填入关联聊天，保持草稿保护且不自动发送');

    await pop.locator('.csw-head').hover();
    await showWorkbenchView(pop, 'outline');
    await settle();
    const beforeWeb = (await api('appearance')).body;
    const webUi = {
      ...beforeWeb.ui,
      material: 'matte',
      liquidVariant: 'clear',
      fontOffset: 3,
      labelOnly: true,
      promptClickMode: 'hybrid',
      viewOrder: ['outline', 'next'],
    };
    const savedWeb = await api('appearance', {
      expectedRevision: beforeWeb.revision,
      ui: webUi,
      alwaysOnTop: true,
    });
    assert.equal(savedWeb.status, 200, JSON.stringify(savedWeb.body));
    await waitFor(
      async () =>
        await pop.evaluate(() => {
          const ui = window.__companionFloatingPanel.panelPreferences();
          return (
            ui.material === 'matte' &&
            ui.liquidVariant === 'clear' &&
            ui.fontOffset === 3 &&
            ui.labelOnly &&
            ui.promptClickMode === 'hybrid' &&
            ui.viewOrder[0] === 'outline'
          );
        }),
      'Web appearance did not reach detached capsule',
    );
    await waitFor(
      async () => native.some((m) => m.kind === 'pin' && m.value === true),
      'Web pin did not reach native window',
    );
    await pop.evaluate(() => {
      window.__companionFloatingPanel.setMaterial('frosted');
    });
    await waitFor(async () => {
      const ui = (await api('appearance')).body.ui;
      return ui.material === 'frosted' && ui.liquidVariant === 'clear' && !('glassStyle' in ui);
    }, 'Detached preferences did not reach Web API');
    const currentWeb = (await api('appearance')).body;
    await api('appearance', {
      expectedRevision: currentWeb.revision,
      ui: beforeWeb.ui,
      alwaysOnTop: beforeWeb.alwaysOnTop,
    });
    await waitFor(
      async () => (await state()).material === beforeWeb.ui.material,
      'Restore detached appearance failed',
    );
    record('Web 与桌面胶囊的全量偏好同步，置顶传入原生窗口');

    const jumpRow = pop.locator('.csw-outline-row').nth(1);
    const jumpId = await jumpRow.getAttribute('data-outline-id');
    assert.ok(jumpId);
    const beforeJump = await desktop.evaluate((id) => {
      const target = document.querySelector(
        `[data-companion-stepwise-outline-id="${CSS.escape(id)}"]`,
      );
      if (!target) throw Error('Expected outline target missing');
      const scroll = target.closest('.thread-scroll-container');
      scroll.scrollTo({ top: 0, behavior: 'instant' });
      window.popoutJumpObserved = false;
      window.popoutJumpObserver = new MutationObserver(() => {
        if (
          target.classList.contains('companion-stepwise-outline-target-flash') &&
          target.getBoundingClientRect().height
        )
          window.popoutJumpObserved = true;
      });
      window.popoutJumpObserver.observe(target, { attributes: true, attributeFilter: ['class'] });
      return scroll.scrollTop;
    }, jumpId);
    assert.equal(beforeJump, 0, 'jump starts at the beginning of the conversation');
    try {
      const response = pop.waitForResponse(
        (r) =>
          r.url().endsWith('/panel/command') &&
          r.request().postDataJSON()?.command?.kind === 'outline-jump',
      );
      await jumpRow.click();
      const result = await (await response).json();
      assert.equal(result.ok, true);
      assert.equal(result.message, undefined, 'successful navigation has no failure message');
      // Deliberately inspect after the transient 1200ms flash has ended.
      await delay(1300);
      await desktop.waitForFunction(
        ({ id, before }) => {
          const target = document.querySelector(
            `[data-companion-stepwise-outline-id="${CSS.escape(id)}"]`,
          );
          const scroll = target?.closest('.thread-scroll-container');
          if (!target || !scroll || !window.popoutJumpObserved) return false;
          const box = target.getBoundingClientRect(),
            viewport = scroll.getBoundingClientRect();
          return (
            Math.abs(scroll.scrollTop - before) > 1 &&
            box.top >= viewport.top - 1 &&
            box.bottom <= viewport.bottom + 1
          );
        },
        { id: jumpId, before: beforeJump },
        { timeout: 6000 },
      );
    } finally {
      await desktop.evaluate(() => {
        window.popoutJumpObserver?.disconnect();
        delete window.popoutJumpObserver;
        delete window.popoutJumpObserved;
      });
    }
    record('浮窗大纲定位到指定正文、高亮可在延迟回读后确认，成功回执无错误文案');
    await pop.locator('.csw-head').hover();
    await showWorkbenchView(pop, 'next');
    await settle();
    const stale = await desktop.evaluate(() => window.__companionFloatingPanel.exportPanelState());
    await desktop.evaluate(() => {
      document
        .querySelector('#answer')
        .append(
          Object.assign(document.createElement('p'), { textContent: '新回答使旧操作失效。' }),
        );
    });
    const rejected = await api('panel/command', {
      lease,
      command: {
        kind: 'fill',
        index: 0,
        instanceId: stale.instanceId,
        context: stale.context,
        viewToken: stale.viewToken,
      },
    });
    assert.equal(rejected.body.ok, false);
    assert.equal(await composer.textContent(), '');
    await waitFor(async () => (await state()).count === 0, 'Old suggestions remained in popout');
    await delay(1600);
    await pop.locator('[data-refresh="next"]').click();
    await waitFor(async () => (await state()).count === 4, 'Generation from popout failed');
    record('大纲回到关联宿主定位，回答变化拒绝旧操作并从桌面窗口重新生成');

    const pinnedBefore = (await api('appearance')).body.alwaysOnTop;
    await pop.locator('.csw-layout-menu summary').evaluate((node) => node.click());
    await pop.locator('[data-action="pin"]').evaluate((node) => node.click());
    await waitFor(
      () => JSON.parse(readFileSync(join(dataDir, 'panel.json'))).alwaysOnTop === !pinnedBefore,
      'Pin toggle not saved',
    );
    await waitFor(
      () => native.findLast((message) => message.kind === 'pin')?.value === !pinnedBefore,
      'Pin toggle did not reach native window',
    );
    await pop.locator('.csw-head').hover();
    await showWorkbenchView(pop, 'settings');
    await settle();
    assert.equal(pop.viewportSize().height, popoutHeight + 24);
    for (const corner of ['bl', 'br']) {
      await pop
        .locator(`.csw-resize-handle[data-corner=${corner}]`)
        .dispatchEvent('pointerdown', { button: 0 });
      await waitFor(() => pop.viewportSize().width === 524, 'Native resize command not received');
      await waitFor(
        async () =>
          (await pop.evaluate(() => window.__companionFloatingPanel.panelPreferences())).height ===
          480,
        'Settings resize ignored',
      );
      await pop.waitForFunction(() => {
        const panel = window.__companionFloatingPanel.state;
        return panel.popover.dataset.resizing !== 'true' && !panel.nativeSizeChanging;
      });
      const saved = () => JSON.parse(readFileSync(join(dataDir, 'panel.json'))).ui;
      await waitFor(
        () => saved().width === 500 && saved().height === 480,
        'Resized settings dimensions not saved',
      );
      await pop.setViewportSize({ width: preferences.width + 24, height: popoutHeight + 24 });
      await waitFor(() => saved().height === popoutHeight, 'Resize did not restore');
    }
    record('弹出设置页左右下角可缩放，尺寸同步布局并持久保存');
    await pop.evaluate(() => {
      document.documentElement.dataset.nativeBackdrop = 'true';
      window.__companionNativeGlass = true;
      window.__companionFloatingPanel.setMaterial('matte');
    });
    // Exercise a transition longer than the former fixed 280 ms sampling delay.
    // Slow/background CI frames must settle before comparing final material styles.
    const slowSurfaceTransition = await pop.addStyleTag({
      content: '.csw-glass { transition-duration: 600ms !important; }',
    });
    const surfaces = [];
    assert.equal(
      await pop.locator('[data-action="detach"]').getAttribute('aria-label'),
      '放回聊天',
    );
    assert.notEqual(await pop.locator('[data-action="detach"] svg').innerHTML(), detachIcon);
    for (const material of ['matte', 'frosted', 'native-glass']) {
      await waitFor(
        async () => (await state()).material === material,
        'Material button did not cycle',
      );
      await waitFor(
        () =>
          pop.locator('.csw-glass').evaluate((node) => {
            // Flush style so pending CSS transitions are included in getAnimations().
            getComputedStyle(node).backgroundColor;
            return node
              .getAnimations()
              .every((animation) => ['finished', 'idle'].includes(animation.playState));
          }),
        `Surface transition did not settle for ${material}`,
      );
      surfaces.push(
        await pop.locator('.csw-glass').evaluate((node) => {
          const s = getComputedStyle(node);
          return [s.backgroundColor, s.backgroundImage, s.boxShadow].join('|');
        }),
      );
      assert.equal(await pop.locator('.csw-displacement-texture, .csw-clear-texture').count(), 0);
      {
        const decoration = await pop.locator('.csw-glass').evaluate((el) => {
          const rim = el.parentElement.querySelector('.csw-rim');
          const effect = getComputedStyle(el, '::before');
          const edge = getComputedStyle(rim);
          return {
            overlay: effect.display,
            shadow: edge.boxShadow,
            radius: parseFloat(edge.borderTopLeftRadius),
            glassRadius: parseFloat(getComputedStyle(el).borderTopLeftRadius),
          };
        });
        if (material !== 'matte') assert.equal(decoration.overlay, 'none');
        if (material !== 'native-glass') {
          assert.equal(decoration.radius, decoration.glassRadius);
          assert.ok(decoration.radius > 0);
          assert.match(decoration.shadow, /0px 2px 6px/);
        } else assert.equal(decoration.shadow, 'none');
      }
      if (material === 'native-glass') {
        const contained = await pop.locator('[data-action=liquid-variant]').evaluate((el) => {
          const star = el.getBoundingClientRect(),
            row = el.parentElement.getBoundingClientRect();
          return (
            star.left >= row.left &&
            star.right < row.right &&
            star.top >= row.top &&
            star.bottom <= row.bottom &&
            getComputedStyle(el.parentElement).borderTopWidth !== '0px'
          );
        });
        assert.ok(contained, 'Clear star must sit inside the shared material control border');
      }
      await pop.screenshot({ path: join(output, `popout-${material}.png`) });
      if (material !== 'native-glass')
        await pop
          .locator('[data-action="material"]')
          .selectOption(material === 'matte' ? 'frosted' : 'native-glass');
    }
    await slowSurfaceTransition.evaluate((node) => node.remove());
    assert.notEqual(surfaces[0], surfaces[1], 'Matte must retain its opaque CSS surface');
    assert.equal(
      surfaces[1],
      surfaces[2],
      'Both native materials share a transparent CSS foreground after transitions finish',
    );
    assert.equal(await pop.locator('[data-action="glass-style"]').count(), 0);
    const savedMaterial = (await api('appearance')).body.ui;
    assert.ok(!('glassStyle' in savedMaterial));
    record('三材质单入口；传统磨砂与液态共用透明前景，液态通过独立星星切换 Regular/Clear');
    for (const material of ['frosted', 'native-glass']) {
      await pop.evaluate((material) => {
        window.__companionNativeGlass = false;
        window.__companionFloatingPanel.setMaterial(material);
      }, material);
      assert.equal(
        await pop.locator('.csw-popover').getAttribute('data-effective-material'),
        material === 'frosted' ? 'native-frosted' : 'matte',
      );
      assert.equal(
        await pop.locator('[data-action=material] option:checked').textContent(),
        material === 'frosted' ? '磨砂' : '液态（当前哑光）',
      );
    }
    await pop.evaluate(() => {
      window.__companionNativeGlass = true;
      window.__companionFloatingPanel.setMaterial('native-glass');
    });

    // Isolate the CSS surface from AppKit: neutral content underneath must not gain a blue cast.
    await pop.evaluate(() => {
      document.body.style.background = '#808080';
    });
    for (const theme of ['light', 'dark']) {
      await pop.emulateMedia({ colorScheme: theme === 'dark' ? 'light' : 'dark' });
      await desktop.evaluate(
        (theme) => document.documentElement.classList.toggle('dark', theme === 'dark'),
        theme,
      );
      await waitFor(
        async () => (await state()).theme === theme,
        'Surface theme did not synchronize',
      );
      for (const material of ['native-glass']) {
        await pop.evaluate(
          (material) => window.__companionFloatingPanel.setMaterial(material),
          material,
        );
        await delay(300);
        const shot = await pop.screenshot({
          path: join(output, `surface-${theme}-${material}-gray.png`),
        });
        const tint = await pop.evaluate(async (base64) => {
          const img = new Image();
          img.src = `data:image/png;base64,${base64}`;
          await img.decode();
          const canvas = document.createElement('canvas');
          canvas.width = img.width;
          canvas.height = img.height;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0);
          const { data } = ctx.getImageData(0, 0, img.width, img.height);
          let spread = 0,
            count = 0;
          for (let y = Math.floor(img.height * 0.65); y < img.height * 0.85; y += 2) {
            for (let x = Math.floor(img.width * 0.25); x < img.width * 0.75; x += 2) {
              const i = (y * img.width + x) * 4;
              spread +=
                Math.max(data[i], data[i + 1], data[i + 2]) -
                Math.min(data[i], data[i + 1], data[i + 2]);
              count++;
            }
          }
          return spread / count;
        }, shot.toString('base64'));
        assert.ok(
          tint <= 1,
          `${theme} ${material}: CSS adds a color cast to neutral gray (${tint.toFixed(2)} channel levels)`,
        );
      }
    }
    await pop.evaluate(() => {
      document.body.style.background = '';
      window.__companionFloatingPanel.setMaterial('matte');
    });
    await desktop.evaluate(() => document.documentElement.classList.remove('dark'));
    record('原生液态透明前景 × 明暗模式：中性灰背景没有被网页前景额外染色');
    await pop.locator('.csw-head').hover();
    await showWorkbenchView(pop, 'next');
    await settle();
    assert.equal(pop.viewportSize().height, popoutHeight + 24);
    const expandedViewport = pop.viewportSize();
    assert.equal(await pop.locator('[data-action=collapse]').count(), 0);
    await pop.locator('.csw-workbench-head').click();
    await pop.keyboard.press('Escape');
    await pop.evaluate(() => window.__companionFloatingPanel.setOpen(false));
    await settle();
    assert.equal(await pop.evaluate(() => window.__companionFloatingPanel.state.open), true);
    assert.deepEqual(pop.viewportSize(), expandedViewport);
    const appearance = (await api('appearance')).body;
    const currentUi = await pop.evaluate(() => window.__companionFloatingPanel.panelPreferences());
    await api('appearance', {
      expectedRevision: appearance.revision,
      ui: { ...currentUi, open: false },
    });
    await settle();
    assert.equal(
      (await api('appearance')).body.ui.open,
      true,
      'detached preferences cannot collapse the window',
    );
    await pop.locator('.csw-row').first().waitFor();
    record('弹出固定展开：点眼睛、Esc、旧接口和偏好更新均不收起，仍可调整窗口尺寸');
    // 强制一次初始投影用于复现同内容阅读接续；后续常规投影不得覆盖用户位置。
    const source = (await api('panel/state', { lease })).body;
    source.snapshot.readingState = {
      ...source.snapshot.readingState,
      activeTab: 'next',
      promptPreviewIndex: 2,
      scrollTop: 0,
      promptScrollTop: 0,
    };
    source.snapshot.readingState.contentToken = await pop.evaluate(
      () => window.__companionFloatingPanel.panelReadingState().contentToken,
    );
    source.preferences.ui.activeTab = 'next';
    await pop.evaluate(
      (value) => window.__companionFloatingPanel.receivePanelState(value, true),
      source,
    );
    assert.equal(
      await pop.evaluate(() => window.__companionFloatingPanel.state.promptPreviewIndex),
      2,
      JSON.stringify(
        await pop.evaluate(() => window.__companionFloatingPanel.panelReadingState()),
      ) +
        ' expected ' +
        JSON.stringify(source.snapshot.readingState),
    );
    await pop.locator('.csw-row').first().hover();
    await pop.waitForFunction(() => window.__companionFloatingPanel.state.promptPreviewIndex === 0);
    await pop.locator('[data-view-body=next]').evaluate((body) => {
      body.scrollTop = Math.min(40, body.scrollHeight - body.clientHeight);
    });
    const reading = await pop.evaluate(() => window.__companionFloatingPanel.panelReadingState());
    source.snapshot.accentColor = 'rgb(48, 164, 108)';
    await pop.evaluate(
      (value) => window.__companionFloatingPanel.receivePanelState(value, false),
      source,
    );
    assert.deepEqual(
      await pop.evaluate(() => window.__companionFloatingPanel.panelReadingState()),
      reading,
    );
    const staleReading = structuredClone(source);
    staleReading.snapshot.readingState.contentToken = 'stale-content';
    if (staleReading.snapshot.readingState.panes)
      staleReading.snapshot.readingState.panes.next.contentToken = 'stale-content';
    await pop.evaluate(
      (value) => window.__companionFloatingPanel.receivePanelState(value, true),
      staleReading,
    );
    assert.equal(
      await pop.evaluate(() => window.__companionFloatingPanel.state.promptPreviewIndex),
      0,
    );
    record('阅读接续保留预览条目与滚动位置，常规投影和过期内容不会覆盖当前阅读');

    await pop.locator('.csw-row').nth(2).hover();
    await pop.waitForFunction(() => window.__companionFloatingPanel.state.promptPreviewIndex === 2);
    const dockReading = await pop.evaluate(() =>
      window.__companionFloatingPanel.panelReadingState(),
    );
    await pop.locator('.csw-head').hover();
    await dockWithKeyboard();
    await waitFor(
      async () =>
        (await desktop
          .locator('[data-companion-stepwise-root]')
          .evaluate((node) => getComputedStyle(node).visibility)) !== 'hidden',
      'Dock did not restore embedded UI',
    );
    await waitFor(
      async () => native.some((item) => item.kind === 'close'),
      'Dock did not finish handoff',
    );
    assert.equal(
      await desktop.locator('[data-companion-stepwise-root]').evaluate((node) => node.inert),
      false,
    );
    assert.equal(
      await desktop.evaluate(() => window.__companionFloatingPanel.state.open),
      true,
      'Double-click dock must restore an expanded panel',
    );
    record('表情双击弹出与收回复用交接流程，100ms 内第二击取消收放，复用窗口交接');
    const restoredReading = await desktop.evaluate(() =>
      window.__companionFloatingPanel.panelReadingState(),
    );
    for (const key of ['viewToken', 'contentToken', 'activeTab', 'promptPreviewIndex'])
      assert.equal(restoredReading[key], dockReading[key], `dock restores ${key}`);
    assert.deepEqual(
      await desktop.evaluate(() => window.__companionFloatingPanel.state.position),
      position,
    );
    assert.equal(
      await desktop.evaluate(() => window.__companionFloatingPanel.state.material),
      'matte',
    );
    assert.equal(JSON.parse(readFileSync(join(dataDir, 'panel.json'))).detached, false);
    assert.equal((await api('panel/state', { lease })).status, 400);
    record('收回恢复原位置并同步偏好，关闭后的窗口不能继续操作');
    const handoff = await desktop.evaluate(async () => {
      const panel = window.__companionFloatingPanel;
      for (let i = 0; i < 3; i++) {
        const hiding = panel.setDetached(true);
        if (i === 1) await new Promise((resolve) => setTimeout(resolve, 40));
        const showing = panel.setDetached(false);
        await Promise.all([hiding, showing]);
      }
      const root = panel.state.root;
      return {
        opacity: getComputedStyle(root).opacity,
        inert: root.inert,
        detached: root.dataset.detached,
        animations: root.getAnimations().length,
      };
    });
    assert.deepEqual(handoff, { opacity: '1', inert: false, detached: 'false', animations: 0 });
    await desktop.emulateMedia({ reducedMotion: 'reduce' });
    await desktop.evaluate(async () => {
      const p = window.__companionFloatingPanel;
      await p.setDetached(true);
      await p.setDetached(false);
    });
    assert.equal(
      await desktop
        .locator('[data-companion-stepwise-root]')
        .evaluate((node) => node.getAnimations().length),
      0,
    );
    await desktop.emulateMedia({ reducedMotion: 'no-preference' });
    record('快速反转与减少动态效果均恢复可操作面板，无透明动画残留');

    // 主界面收起时，左栏首击可能已在 100ms 后展开；双击仍须记住首击前的状态。
    await desktop.evaluate(() => window.__companionFloatingPanel.setOpen(false));
    await settle();
    await desktop.getByRole('button', { name: 'Palboo', exact: true }).dblclick({ delay: 180 });
    await waitFor(
      async () =>
        !(await desktop.evaluate(() => window.__companionFloatingPanel.state.detachPending)),
      'chip detach pending',
    );
    const chipLease = (await api('panel/open', {})).body.lease;
    assert.equal((await api('appearance')).body.returnOpen, false);
    await pop.goto('about:blank');
    await pop.goto(`${base}/panel#token=${runtime.token}&lease=${chipLease}`);
    await waitFor(
      async () => (await api('panel/state', { lease: chipLease })).body.presented,
      'chip popout not presented',
    );
    assert.equal(await pop.evaluate(() => window.__companionFloatingPanel.state.open), true);
    const chipAnchor = (await api('panel/anchor', { lease: chipLease })).body.anchor;
    assert.deepEqual(chipAnchor, await launcherAnchor(), 'Closed workspace returns to the rail');
    await dockWithKeyboard();
    await waitFor(
      async () => !(await desktop.evaluate(() => window.__companionFloatingPanel.state.detached)),
      'chip dock not restored',
    );
    // 宿主先恢复可见，后台确认交接并释放窗口后再核对最终开合状态。
    await waitFor(
      async () => (await api('panel/state', { lease: chipLease })).status === 400,
      'chip window lease was not released',
    );
    assert.equal(await desktop.evaluate(() => window.__companionFloatingPanel.state.open), false);
    assert.equal(JSON.parse(readFileSync(join(dataDir, 'panel.json'))).ui.open, false);
    record('左栏入口慢双击保留首击前的收起状态，窗口收回到同一入口');

    const recoveryLease = (await api('panel/open', {})).body.lease;
    await pop.goto('about:blank');
    await pop.goto(`${base}/panel#token=${runtime.token}&lease=${recoveryLease}`);
    await waitFor(
      async () =>
        (await desktop
          .locator('[data-companion-stepwise-root]')
          .evaluate((node) => getComputedStyle(node).visibility)) === 'hidden',
      'Recovery window did not complete presentation',
    );
    await pop.close();
    await waitFor(
      async () =>
        (await desktop
          .locator('[data-companion-stepwise-root]')
          .evaluate((node) => getComputedStyle(node).visibility)) !== 'hidden',
      'Expired window did not restore host',
      16000,
    );
    assert.equal((await api('panel/state', { lease: recoveryLease })).status, 400);
    assert.equal(JSON.parse(readFileSync(join(dataDir, 'panel.json'))).detached, true);
    const reopened = (await api('panel/open', {})).body.lease;
    assert.notEqual(reopened, recoveryLease);
    assert.equal((await api('panel/dock', { lease: reopened })).status, 200);
    record('窗口心跳消失恢复宿主、保留启动模式、再次打开使用新凭据');
  } catch (error) {
    await reportFixtureFailure(error, {
      POPOUT_SHOW_OBSERVED: () => native.some((message) => message.kind === 'show'),
      POPOUT_COMMANDS: () => JSON.stringify(commandResults),
      POPOUT_HANDOFF: () => JSON.stringify(handoffResponses.slice(-30)),
      POPOUT_STATE: state,
      POPOUT_NOTICE: () =>
        pop.locator('#popout-notice').textContent({ timeout: diagnosticTimeout }),
      POPOUT_SCREENSHOT: async () => {
        await pop.screenshot({
          path: join(output, 'popout-failure.png'),
          timeout: diagnosticTimeout,
        });
      },
    });
    await failureStep('POPOUT_CONTEXT_CLOSE', () => context.close());
    throw error;
  }
  await context.close();
}
