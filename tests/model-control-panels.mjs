/* [INPUT]: Real Palboo feature owner/API, isolated CDP renderer with temporary official-style composers.
 * [OUTPUT]: Click-through model selection and readback, scoped menus and drafts in each host layout.
 * [POS]: model-control-e2e scenarios. No user profile or live model request. */
import assert from 'node:assert/strict';
import { build } from 'esbuild';

export function prepareModelPanel(kind) {
  const pane = document.querySelector('[data-thread-id="chat-a"]');
  const editor = pane.querySelector('.ProseMirror');
  const form = pane.querySelector('form');
  const thread = pane.querySelector('.thread-scroll-container');
  editor.dataset.codexComposer = '';
  editor.innerHTML = '<p>Temporary <strong>draft</strong></p>';
  window.submits = 0;
  document.addEventListener(
    'submit',
    (e) => {
      e.preventDefault();
      window.submits++;
    },
    true,
  );
  if (kind === 'Work') {
    const transcript = document.createElement('div');
    transcript.dataset.questionTranscript = '';
    transcript.innerHTML = '<div class="ProseMirror" contenteditable="true">Temporary answer</div>';
    form.prepend(transcript);
    thread.append(form);
  }
  if (kind === 'Codex') {
    const notes = document.createElement('textarea');
    notes.value = 'temporary annotation';
    const transcript = document.createElement('main');
    transcript.className = thread.className;
    transcript.dataset.threadId = pane.dataset.threadId;
    transcript.append(...thread.childNodes, notes);
    thread.replaceWith(transcript);
    pane.removeAttribute('data-thread-id');
    pane.dataset.pipAnchorHost = 'codex-main-thread';
  }
  if (kind === 'Dots' || kind === 'new') {
    pane.removeAttribute('data-thread-id');
    thread.remove();
    pane.classList.add(
      ...(kind === 'Dots' ? ['messaging-root', 'messaging-embedded'] : ['thread-pane']),
    );
    form.removeAttribute('data-codex-composer-root');
    if (kind === 'new') {
      const toolbar = document.createElement('div');
      pane.append(toolbar);
      toolbar.append(form.querySelector('button'));
    }
  }
  if (kind === 'tab' || kind === 'floating') {
    const other = addChat('background');
    if (kind === 'tab') {
      form.dataset.pickerHeader = 'true';
      pane.setAttribute('role', 'tabpanel');
      pane.dataset.appShellTabPanelController = 'right';
      pane.dataset.tabId = 'sidechat:chat-a';
      pane.removeAttribute('data-thread-id');
    } else {
      pane.setAttribute('role', 'dialog');
      pane.className = 'floatingSurface';
    }
    other.querySelector('.ProseMirror').textContent = 'another temporary draft';
  }
  const frame = document.createElement('main');
  frame.className = 'app-shell-main-content-frame';
  frame.style.cssText = 'height:96vh;width:98vw';
  const row = document.createElement('div');
  row.style.cssText = 'display:flex;height:100%';
  pane.style.cssText = 'flex:1;min-width:0';
  pane.before(frame);
  frame.append(row);
  row.append(pane);
  if (kind === 'floating') {
    const dialog = document.createElement('section');
    frame.before(dialog);
    dialog.className = 'floatingSurface';
    dialog.setAttribute('role', 'dialog');
    pane.removeAttribute('role');
    pane.className = '';
    dialog.append(frame);
  }
  editor.focus();
}

export async function exercisePanels({ page, api, request, waitFor, fixtureOrigin, record }) {
  async function reveal() {
    await page.waitForFunction(() => window.__companionFloatingPanel?.state.settingsLoaded);
    const opened = await request('features', { op: 'reveal', id: 'model' });
    assert.equal(opened.status, 200, JSON.stringify(opened.body));
  }
  async function navigate(kind, nativeChat = false, pickerParams = {}) {
    const url = new URL('/fixture?modern', fixtureOrigin);
    url.searchParams.set('modelSurface', kind);
    if (nativeChat) url.searchParams.set('chatPicker', '');
    for (const [name, value] of Object.entries(pickerParams)) url.searchParams.set(name, value);
    await page.goto(url.href);
    await page.waitForFunction(() => window.__palbooModelControl && window.host);
    await page.evaluate(() => capability('panel'));
  }
  await navigate('Work');
  // The settings scenario leaves the workspace on the overlay. These cases exercise the sidebar.
  const placement = await request('features', { op: 'main-placement', placement: 'sidebar' });
  assert.equal(placement.status, 200, JSON.stringify(placement.body));
  await waitFor(async () => {
    const { body } = await request('features', { op: 'state' });
    return body.mainPlacement === 'sidebar' && !body.pendingPlacement;
  }, 'sidebar placement confirmed before exercising model panels');
  const prefs = await api('state');
  await api('preferences', {
    revision: prefs.revision,
    patch: { enabled: true, pinned: ['beta'] },
  });
  const chatBundle = (
    await build({
      entryPoints: ['tests/model-control-chat-fixture.jsx'],
      bundle: true,
      write: false,
      jsx: 'automatic',
      define: { 'process.env.NODE_ENV': '"production"' },
    })
  ).outputFiles[0].text;
  for (const kind of ['Work', 'Codex', 'Dots', 'new', 'tab', 'floating']) {
    if (kind !== 'Work') await navigate(kind);
    await reveal();
    const state = await waitFor(async () => {
      const s = (await api('state')).snapshot;
      return s.target?.id && s.status !== 'busy' && s;
    }, 'model source ' + kind);
    const target = state.target.id;
    if (kind === 'new' || kind === 'Dots') assert.match(target, /^draft:/);
    else assert.equal(target, 'chat-a');
    const button = page.locator(
      '[data-feature="model"] [data-model="beta"][data-reasoning="high"]',
    );
    if (kind === 'Work') {
      const dock = page.locator('[data-palboo-dock]');
      await dock.waitFor({ state: 'visible' });
      const duplicate = await page.evaluateHandle(() => {
        const editor = document.querySelector('[data-codex-composer]');
        const other = editor.cloneNode(false);
        editor.after(other);
        return other;
      });
      await dock.waitFor({ state: 'detached' });
      await duplicate.evaluate((node) => node.remove());
      await duplicate.dispose();
      await dock.waitFor({ state: 'visible' });
      const matrix = dock.locator('[data-feature="model"]');
      const persistent = matrix.locator(
        '.model-choices [data-model="beta"][data-reasoning="persistent"]',
      );
      await persistent.waitFor();
      await persistent.scrollIntoViewIfNeeded();
      const heading = dock.locator('.model-persistent-heading');
      await heading.waitFor();
      await waitFor(async () => {
        const [title, cell] = await Promise.all([heading.boundingBox(), persistent.boundingBox()]);
        return title && cell && Math.abs(title.x + title.width / 2 - cell.x - cell.width / 2) < 1;
      }, 'Persistent heading aligns with the last column after sidebar remount');
      assert.equal(await matrix.locator('.model-name [data-reasoning="persistent"]').count(), 0);
      assert.equal(
        await dock.locator('[data-reasoning-label]').filter({ hasText: 'Persistent' }).count(),
        0,
      );
      await persistent.click();
      await waitFor(
        async () => (await persistent.getAttribute('aria-pressed')) === 'true',
        'sidebar confirms Persistent after switching models',
      );
      assert.deepEqual((await api('state')).snapshot.current, {
        model: 'beta',
        reasoning: 'persistent',
        speed: 'standard',
      });
      await persistent.press('Enter');
      await waitFor(
        async () =>
          (await matrix
            .locator('[data-model="beta"][data-reasoning="max"]')
            .getAttribute('aria-pressed')) === 'true',
        'second activation restores the ordinary level from the host',
      );
      assert.equal((await api('state')).snapshot.current.reasoning, 'max');
      await persistent.click();
      await waitFor(
        async () => (await persistent.getAttribute('aria-pressed')) === 'true',
        're-enter Persistent',
      );
      record(
        'sidebar switches model and toggles Persistent in the last column, restoring the host level',
      );
    }
    await button.click();
    await waitFor(
      async () => (await button.getAttribute('aria-pressed')) === 'true',
      'panel confirmed ' + kind,
    );
    const read = await api('state');
    assert.deepEqual(read.snapshot.current, {
      model: 'beta',
      reasoning: 'high',
      speed: 'standard',
    });
    assert.equal(read.snapshot.target.id, target);
    assert.equal(
      await page.locator('[data-codex-composer]').innerHTML(),
      '<p>Temporary <strong>draft</strong></p>',
    );
    assert.equal(await page.evaluate(() => window.submits), 0);
    assert.equal(await page.evaluate(() => host.changes.every((c) => c.id === 'chat-a')), true);
    record('panel click, backend and selected composer readback: ' + kind);
  }
  // Work exercises a late picker mount. Tabs and popouts get their official picker on page load.
  await page.addInitScript({
    content: `if (new URLSearchParams(location.search).has('chatPicker')) {
      document.addEventListener('DOMContentLoaded', () => { ${chatBundle} }, { once: true });
    }`,
  });
  await navigate('new', true, { initialPower: 'Standard', powerCommit: 'split' });
  await reveal();
  const chatPanel = page.locator('[data-palboo-dock] [data-feature="model"]');
  const newTrigger = page.getByRole('button', { name: 'Select ChatGPT model' });
  const newComposer = page.locator('[data-codex-composer]');
  const newDraft = await newComposer.innerHTML();
  const newBefore = await waitFor(async () => {
    const { snapshot } = await api('state');
    return snapshot.source === 'chatgpt' && snapshot.status === 'ready' && snapshot;
  }, 'official model list in an unsent new chat');
  assert.match(newBefore.target.id, /^draft:/);
  assert.deepEqual(newBefore.selectedModelIds, ['chat-instant']);
  for (const version of ['older-thinking', 'chat-instant']) {
    const choice = chatPanel.locator(`[data-chatgpt-model="${version}"]`);
    await choice.click();
    const selected = await waitFor(async () => {
      const { snapshot } = await api('state');
      return (
        snapshot.status === 'ready' &&
        snapshot.selectedModelIds[0] === version &&
        (await choice.getAttribute('aria-pressed')) === 'true' &&
        snapshot
      );
    }, `new chat model ${version} read back`);
    assert.equal(selected.target.id, newBefore.target.id);
    assert.equal(await newTrigger.getAttribute('data-selected-power-id'), version + '/Standard');
    assert.equal(await newComposer.innerHTML(), newDraft);
    assert.equal(await page.evaluate(() => window.submits), 0);
  }
  assert.deepEqual(await page.evaluate(() => host.changes), [
    { id: 'older-thinking' },
    { id: 'chat-instant' },
  ]);
  record('official new-chat model panel switches both ways with the exact power and unsent draft');

  await navigate('Dots');
  await page
    .locator('[data-codex-composer] + button[data-selected-reasoning-effort]')
    .evaluate((button) => button.remove());
  await reveal();
  const unavailable = await waitFor(async () => {
    const { snapshot } = await api('state');
    return snapshot.status === 'unavailable' && snapshot.target.id && snapshot;
  }, 'Dots without an official model picker');
  assert.match(unavailable.target.id, /^draft:/);
  assert.notEqual(unavailable.target.id, newBefore.target.id);
  assert.deepEqual(unavailable.models, []);
  assert.match(unavailable.message, /官方.*模型.*不可用|official.*model.*unavailable/i);
  await chatPanel.getByText('请打开带有模型菜单的聊天。', { exact: true }).waitFor();
  assert.equal(
    await chatPanel.getByRole('button', { name: '刷新模型列表', exact: true }).count(),
    0,
  );
  assert.equal(await chatPanel.locator('[data-chatgpt-model], [data-model]').count(), 0);
  assert.equal(await page.locator('[data-codex-composer]').innerHTML(), newDraft);
  assert.equal(await page.evaluate(() => window.submits), 0);
  assert.deepEqual(await page.evaluate(() => host.changes), []);
  record(
    'Dots without an official picker reports unavailable and clears the previous model choices',
  );

  for (const kind of ['Work', 'tab', 'floating']) {
    await navigate(kind, kind !== 'Work');
    if (kind === 'Work') await page.addScriptTag({ content: chatBundle });
    await reveal();
    const buttons = page.locator('[data-feature="model"] [data-chatgpt-model]');
    await buttons.first().waitFor();
    const before = (await api('state')).snapshot;
    assert.equal(before.source, 'chatgpt');
    assert.deepEqual(
      before.models.map((m) => m.id),
      ['chat-instant', 'chat-thinking', 'older-thinking'],
    );
    assert.deepEqual(before.selectedModelIds, ['chat-instant']);
    const denied = await api('apply', {
      source: 'chatgpt',
      target: before.target,
      expectedRevision: before.revision,
      selection: { model: 'limited-version' },
    });
    assert.equal(denied.result.status, 'failed');
    assert.deepEqual(await page.evaluate(() => host.changes), []);
    const codexCatalog = await page.evaluate(() => window.__palbooModelControl.codexCatalog());
    assert.deepEqual(
      codexCatalog.models.map((m) => m.id),
      ['alpha', 'beta'],
    );
    const button = page.locator('[data-feature="model"] [data-chatgpt-model="older-thinking"]');
    await button.click();
    await waitFor(
      async () => (await button.getAttribute('aria-pressed')) === 'true',
      'ChatGPT selected option readback',
    );
    const after = (await api('state')).snapshot;
    assert.deepEqual(after.selectedModelIds, ['older-thinking']);
    assert.equal(
      await page
        .locator('[aria-label="Select ChatGPT model"]')
        .getAttribute('data-selected-reasoning-effort'),
      'high',
    );
    assert.equal(after.target.id, before.target.id);
    assert.deepEqual(await page.evaluate(() => host.changes), [{ id: 'older-thinking' }]);
    assert.equal(await page.locator('[data-feature="model"] [data-model="beta"]').count(), 0);
    assert.equal(
      await page.locator('[data-codex-composer]').innerHTML(),
      '<p>Temporary <strong>draft</strong></p>',
    );
    assert.equal(await page.evaluate(() => window.submits), 0);
    const stale = await api('apply', {
      source: 'chatgpt',
      target: before.target,
      expectedRevision: before.revision,
      selection: { model: 'chat-thinking' },
    });
    assert.equal(stale.result.status, 'failed');
    assert.equal(await page.evaluate(() => host.changes.length), 1);
    const current = (await api('state')).snapshot;
    const partial = await api('apply', {
      source: 'chatgpt',
      target: current.target,
      expectedRevision: current.revision,
      selection: { model: 'chat-thinking' },
    });
    assert.equal(partial.result.status, 'partial');
    assert.match(partial.result.message, /回答档位/);
    assert.deepEqual(partial.result.snapshot.selectedModelIds, ['chat-thinking']);
    assert.equal(
      await page
        .locator('[aria-label="Select ChatGPT model"]')
        .getAttribute('data-selected-reasoning-effort'),
      'none',
    );
    assert.equal(await page.evaluate(() => window.submits), 0);
    record(
      'native ChatGPT picker: real panel/backend, same-label option, confirmed selection and intact draft: ' +
        (kind === 'Work' ? 'main' : kind),
    );
  }
  for (const level of ['Standard', 'Pro']) {
    await navigate('tab', true, { initialPower: level, powerCommit: 'split' });
    await reveal();
    const trigger = page.getByRole('button', { name: 'Select ChatGPT model' });
    const composer = page.locator('[data-codex-composer]');
    const background = page.locator('[data-thread-id="background"] .ProseMirror');
    const originalDraft = await composer.innerHTML();
    for (const version of ['chat-instant', 'older-thinking', 'chat-instant']) {
      const button = page.locator(`[data-feature="model"] [data-chatgpt-model="${version}"]`);
      if ((await button.getAttribute('aria-pressed')) !== 'true') {
        await button.click();
        await page.waitForFunction((id) => host.lastPowerReset === id, version);
        await waitFor(
          async () => (await button.getAttribute('aria-pressed')) === 'true',
          'Palboo selected ' + version,
        );
      }
      assert.equal(await trigger.getAttribute('data-selected-power-id'), version + '/' + level);
      assert.equal(await trigger.getAttribute('data-selected-reasoning-effort'), 'medium');
      assert.equal(await composer.innerHTML(), originalDraft);
      assert.equal(await background.innerHTML(), 'another temporary draft');
      assert.equal(await page.evaluate(() => window.submits), 0);
    }
    assert.deepEqual(await page.evaluate(() => host.changes), [
      { id: 'older-thinking' },
      { id: 'chat-instant' },
    ]);
    record(
      'split version and power commits preserve exact ' + level + ' level and draft both ways',
    );
    if (level === 'Pro') {
      const before = (await api('state')).snapshot;
      const { result } = await api('apply', {
        source: 'chatgpt',
        target: before.target,
        expectedRevision: before.revision,
        selection: { model: 'chat-thinking' },
      });
      assert.equal(result.status, 'partial');
      assert.match(result.message, /回答档位/);
      assert.deepEqual(result.snapshot.selectedModelIds, ['chat-thinking']);
      await page.waitForFunction(() => host.lastPowerReset === 'chat-thinking');
      assert.equal(await trigger.getAttribute('data-selected-power-id'), 'Instant');
      assert.equal(await composer.innerHTML(), originalDraft);
      assert.equal(await background.innerHTML(), 'another temporary draft');
      assert.equal(await page.evaluate(() => window.submits), 0);
      record('missing Pro is reported even when Standard has the same nominal effort');
    }
  }
  for (const scenario of [
    {
      powerCommit: 'stale',
      initialPower: 'Standard',
      expectedId: 'chat-instant/Standard',
      status: 'partial',
      name: 'persistently stale power reports partial model switch without guessing a slider position',
    },
    {
      powerCommit: 'keep-id',
      initialPower: 'Extended',
      expectedId: 'Extended',
      status: 'success',
      name: 'already selected unique power ID needs no slider position or keystroke',
    },
  ]) {
    const { initialPower, powerCommit } = scenario;
    await navigate('tab', true, { initialPower, powerCommit });
    await reveal();
    // A concurrent panel read can return the previous document's snapshot marked busy.
    const before = await waitFor(async () => {
      const { snapshot } = await api('state');
      return snapshot.status === 'ready' && snapshot.source === 'chatgpt' && snapshot;
    }, 'initial Chat picker readback for ' + powerCommit);
    assert.equal(before.target.id, 'chat-a');
    assert.deepEqual(before.selectedModelIds, ['chat-instant']);
    const composer = page.locator('[data-codex-composer]');
    const originalDraft = await composer.innerHTML();
    const { result } = await api('apply', {
      source: 'chatgpt',
      target: before.target,
      expectedRevision: before.revision,
      selection: { model: 'older-thinking' },
    });
    assert.equal(result.status, scenario.status, result.message);
    if (scenario.status === 'partial') assert.match(result.message, /回答档位/);
    assert.deepEqual(result.snapshot.selectedModelIds, ['older-thinking']);
    assert.equal(
      await page
        .getByRole('button', { name: 'Select ChatGPT model' })
        .getAttribute('data-selected-power-id'),
      scenario.expectedId,
    );
    assert.equal(await page.evaluate(() => host.powerKeyCount || 0), 0);
    assert.equal(await composer.innerHTML(), originalDraft);
    assert.equal(await page.evaluate(() => window.submits), 0);
    record(scenario.name);
  }
}
