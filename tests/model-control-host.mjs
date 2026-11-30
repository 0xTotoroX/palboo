/*
 * [INPUT]: standalone host.js and isolated Playwright Chromium with a synthetic official host.
 * [OUTPUT]: target/config/capability/cancellation/lifecycle behavior checks; no live model calls.
 * [POS]: Explicit node tests/model-control-host.mjs entry point, no production imports.
 * [PROTOCOL]: Parent task owns integration/maps. Fixtures contain no real chats or credentials.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { records, installModelControlFixture } from './model-control-fixture.mjs';

const source = readFileSync(new URL('../ui/codex/model.js', import.meta.url), 'utf8');

const browser = await chromium.launch({
  executablePath: process.env.PALBOO_CHROME_BIN || process.env.CHROME_PATH || undefined,
  headless: true,
});
async function fixture(page, options = {}) {
  await page.route('http://model-host.test/**', (route) =>
    route.fulfill({ body: '<!doctype html><body></body>', contentType: 'text/html' }),
  );
  if (options.early) await page.addInitScript({ content: source });
  await page.goto('http://model-host.test/c/chat-a');
  const catalog = options.ultraSpeed
    ? records.map((record) =>
        record.model === 'alpha'
          ? {
              ...record,
              serviceTiers: [...record.serviceTiers, { id: 'ultrafast', name: 'Ultrafast' }],
            }
          : record,
      )
    : records;
  await page.evaluate(installModelControlFixture, { records: catalog, options });
  if (!options.early) await page.addScriptTag({ content: source });
  if (!options.noCapabilities && !options.inherited) await page.evaluate(() => capability());
}
const snapshot = (page, refresh = false) =>
  page.evaluate((refresh) => window.__palbooModelControl.snapshot(refresh), refresh);
async function apply(page, selection, extra = {}) {
  const state = await snapshot(page);
  return page.evaluate((args) => window.__palbooModelControl.apply(args), {
    target: state.target,
    expectedRevision: state.revision,
    selection,
    ...extra,
  });
}
async function newChat(page) {
  await page.evaluate(() => {
    history.replaceState(null, '', '/');
    const pane = document.querySelector('section');
    pane.classList.add('thread-pane');
    pane.removeAttribute('data-thread-id');
    pane.querySelector('.thread-scroll-container').remove();
    pane.querySelector('.ProseMirror').setAttribute('data-codex-composer', 'true');
    pane.querySelector('form').setAttribute('data-above-composer-conversation-id', '');
  });
}
const targetBeta = { model: 'beta', reasoning: 'high', speed: 'standard' };
let count = 0;
async function check(name, test, options) {
  const page = await browser.newPage({ locale: 'zh-CN' });
  try {
    await fixture(page, options);
    await test(page);
    assert.deepEqual(await page.evaluate(() => host.unexpected), []);
    console.log(`ok ${++count} - ${name}`);
  } finally {
    await page.close();
  }
}
try {
  await check(
    'a request card hides the picker without taking the chat or submitting its draft',
    async (page) => {
      await page.evaluate(() => {
        const form = document.querySelector('form'),
          editor = form.querySelector('.ProseMirror');
        editor.dataset.codexComposer = '';
        document.querySelector('.thread-scroll-container').append(form);
        const question = document.createElement('div');
        question.dataset.questionTranscript = '';
        question.innerHTML =
          '<div class="ProseMirror" contenteditable="true">Temporary answer</div>';
        form.prepend(question);
        const trigger = form.querySelector('button');
        trigger.hidden = true;
        const send = document.createElement('button');
        send.type = 'submit';
        send.setAttribute('aria-haspopup', 'menu');
        send.dataset.selectedReasoningEffort = 'low';
        form.append(send);
        window.submits = 0;
        form.onsubmit = (e) => {
          e.preventDefault();
          window.submits++;
        };
      });
      const state = await snapshot(page, true);
      assert.equal(state.target.id, 'chat-a');
      assert.equal(state.status, 'unavailable');
      assert.deepEqual(state.models, []);
      assert.equal((await apply(page, targetBeta)).status, 'failed');
      assert.equal(await page.evaluate(() => host.triggerEvents), 0);
      await page.evaluate(() => (document.querySelector('button[hidden]').hidden = false));
      assert.equal((await apply(page, targetBeta)).status, 'success');
      assert.equal(
        await page.locator('[data-question-transcript]').textContent(),
        'Temporary answer',
      );
      assert.equal(await page.evaluate(() => window.submits), 0);
    },
  );
  await check(
    'a tab never inherits an unrelated main route, and duplicate official pickers fail closed',
    async (page) => {
      await page.evaluate(() => {
        const pane = document.querySelector('section');
        pane.setAttribute('role', 'tabpanel');
        pane.removeAttribute('data-thread-id');
      });
      assert.equal((await snapshot(page)).status, 'unavailable');
      await page.evaluate(() => {
        const pane = document.querySelector('section');
        pane.dataset.appShellTabPanelController = 'right';
        pane.dataset.tabId = 'sidechat:temporary';
        const trigger = pane.querySelector('button');
        trigger.after(trigger.cloneNode(true));
      });
      const ambiguous = await snapshot(page, true);
      assert.equal(ambiguous.target.id, 'temporary');
      assert.equal(ambiguous.status, 'unavailable');
      assert.equal(await page.evaluate(() => host.triggerEvents), 0);
    },
  );
  await check(
    'two floating chats require an explicit editor before an official menu can open',
    async (page) => {
      await page.evaluate(() => {
        addChat('first', true);
        addChat('second', true);
      });
      assert.equal((await snapshot(page, true)).status, 'unavailable');
      assert.equal(await page.evaluate(() => host.triggerEvents), 0);
      await page.locator('[data-thread-id="first"] .ProseMirror').focus();
      assert.equal((await apply(page, targetBeta)).snapshot.target.id, 'first');
      assert.equal(await page.evaluate(() => host.changes.every((c) => c.id === 'first')), true);
    },
  );
  for (const interruption of ['closed', 'already applied', 'changed reasoning', 'closed again']) {
    await check(
      `a preset rechecks its speed menu after host redraw: ${interruption}`,
      async (page) => {
        assert.equal((await apply(page, targetBeta)).status, 'success');
        await page.evaluate((interruption) => {
          host.changes.length = 0;
          host.speedOpens = 0;
          document.addEventListener(
            'keydown',
            (event) => {
              if (event.key !== 'ArrowRight' || !event.target.matches('[aria-label^="Speed "]'))
                return;
              host.speedOpens++;
              if (host.speedOpens > 1 && interruption !== 'closed again') return;
              event.stopImmediatePropagation();
              queueMicrotask(() => {
                clearMenus();
                const config = host.configs['chat-a'];
                if (interruption === 'already applied') config.speed = 'ultrafast';
                if (interruption === 'changed reasoning') {
                  config.reasoning = 'high';
                  const trigger = document.querySelector('form button');
                  trigger.dataset.selectedReasoningEffort = 'high';
                  trigger.textContent = 'Alpha high';
                }
              });
            },
            true,
          );
        }, interruption);
        const desired = { model: 'alpha', reasoning: 'low', speed: 'ultrafast' };
        const result = await apply(page, desired);
        const conflict = interruption === 'changed reasoning' || interruption === 'closed again';
        assert.equal(
          result.status,
          conflict ? 'partial' : 'success',
          JSON.stringify(result.diagnostic),
        );
        if (!conflict) assert.deepEqual(result.snapshot.current, desired);
        if (interruption === 'changed reasoning') assert.match(result.message, /官方配置已变化/);
        const changes = [{ id: 'chat-a', ...desired, speed: 'standard' }];
        if (interruption === 'closed') changes.push({ id: 'chat-a', ...desired });
        assert.deepEqual(await page.evaluate(() => host.changes), changes);
        assert.equal(
          await page.evaluate(() => host.speedOpens),
          interruption === 'closed' || interruption === 'closed again' ? 2 : 1,
        );
        assert.equal(await page.locator('[data-fixture-menu]').count(), 0);
      },
      { modern: true, speedFlyout: true, ultraSpeed: true },
    );
  }
  for (const speedLabels of [undefined, { standard: '标准', fast: '快速', ultrafast: '超快' }]) {
    await check(
      `Ultra Fast uses the official ${speedLabels ? 'Chinese' : 'English'} speed flyout`,
      async (page) => {
        assert.equal((await snapshot(page, true)).current.speed, 'standard');
        const before = await snapshot(page);
        assert.equal(before.models.find((model) => model.id === 'alpha').ultrafast, true);
        assert.equal(before.models.find((model) => model.id === 'beta').ultrafast, undefined);
        const ultra = { ...before.current, speed: 'ultrafast' };
        const unsupported = await apply(page, { ...targetBeta, speed: 'ultrafast' });
        assert.equal(unsupported.status, 'failed');
        assert.equal(await page.evaluate(() => host.changes.length), 0);
        const selected = await apply(page, ultra);
        assert.equal(selected.status, 'success', selected.message);
        assert.deepEqual(selected.snapshot.current, ultra);
        assert.deepEqual(await page.evaluate(() => host.changes.map((change) => change.speed)), [
          'ultrafast',
        ]);
        const standard = await apply(page, { ...ultra, speed: 'standard' });
        assert.equal(standard.status, 'success', standard.message);
        assert.equal(standard.snapshot.current.speed, 'standard');
        assert.equal((await apply(page, ultra)).status, 'success');
        const kept = await apply(
          page,
          { ...ultra, reasoning: 'high', speed: 'standard' },
          { preserveSpeed: true },
        );
        assert.equal(kept.status, 'success', kept.message);
        assert.equal(kept.snapshot.current.speed, 'ultrafast');
        const fallback = await apply(page, targetBeta, { preserveSpeed: true });
        assert.equal(fallback.status, 'success', fallback.message);
        assert.deepEqual(fallback.snapshot.current, targetBeta);
      },
      { modern: true, speedFlyout: true, ultraSpeed: true, speedLabels },
    );
  }
  await check(
    'a sibling main transcript owns its composer until the chat is cleared or replaced',
    async (page) => {
      await page.evaluate(() => {
        history.replaceState(null, '', '/fixture');
        const pane = document.querySelector('section');
        pane.dataset.pipAnchorHost = 'codex-main-thread';
        pane.removeAttribute('data-thread-id');
        const thread = document.createElement('main');
        thread.className = 'thread-scroll-container';
        thread.dataset.threadId = 'chat-a';
        thread.textContent = 'Saved conversation';
        pane.querySelector('.thread-scroll-container').replaceWith(thread);
      });
      const saved = await snapshot(page);
      assert.equal(saved.target.id, 'chat-a');
      const savedCommand = { target: saved.target, expectedRevision: saved.revision };
      const message = page.locator('main.thread-scroll-container');
      await message.evaluate((thread) => thread.remove());
      const draft = await snapshot(page);
      assert.match(draft.target.id, /^draft:/);
      assert.equal((await apply(page, targetBeta, savedCommand)).status, 'failed');
      await page.evaluate(() => {
        const thread = document.createElement('main');
        thread.className = 'thread-scroll-container';
        thread.textContent = 'Another conversation';
        thread.dataset.threadId = 'chat-b';
        document.querySelector('form').before(thread);
      });
      assert.equal((await snapshot(page)).target.id, 'chat-b');
      assert.equal(
        (await apply(page, targetBeta, { target: draft.target, expectedRevision: draft.revision }))
          .status,
        'failed',
      );
      await message.evaluate((thread) => thread.after(thread.cloneNode(true)));
      assert.equal(await page.evaluate(() => window.__palbooModelControl.inputTarget()), null);
      assert.equal(await page.locator('.ProseMirror').innerText(), 'Draft chat-a');
      assert.deepEqual(await page.evaluate(() => host.clicks), []);
    },
  );
  await check(
    'an unscoped editor cannot borrow a different pane’s conversation or become a draft',
    async (page) => {
      await page.evaluate(() => {
        const pane = document.querySelector('section');
        pane.classList.add('thread-pane');
        document.body.append(pane.querySelector('form'));
      });
      await page.locator('.ProseMirror').focus();
      assert.equal(await page.evaluate(() => window.__palbooModelControl.inputTarget()), null);
      assert.equal((await apply(page, targetBeta)).status, 'failed');
      assert.deepEqual(await page.evaluate(() => host.clicks), []);
      assert.equal(await page.locator('.ProseMirror').innerText(), 'Draft chat-a');
    },
  );
  await check(
    'unsent new chat supports full model switching without a persisted chat ID',
    async (page) => {
      await newChat(page);
      const before = await snapshot(page);
      assert.match(before.target.id, /^draft:/);
      assert.equal(before.status, 'waiting');
      assert.equal(await page.evaluate(() => host.clicks.length), 0);
      assert.equal((await snapshot(page, true)).status, 'ready');
      const result = await apply(page, targetBeta);
      assert.equal(result.status, 'success', result.message);
      assert.deepEqual(result.snapshot.current, targetBeta);
      assert.deepEqual(await page.evaluate(() => host.configs['chat-a']), targetBeta);
      assert.equal(await page.locator('[role="menu"]').count(), 0);
    },
    { modern: true, openPlaceholder: true, speedFlyout: true },
  );
  for (const kind of ['editor-only', 'dots-root-only']) {
    await check(
      `single official marker supports ${kind} input and model switching`,
      async (page) => {
        await newChat(page);
        await page.evaluate((kind) => {
          const editor = document.querySelector('.ProseMirror'),
            form = document.querySelector('form');
          if (kind === 'editor-only') form.removeAttribute('data-codex-composer-root');
          else {
            editor.removeAttribute('data-codex-composer');
            form.classList.add('messaging-root', 'messaging-embedded');
          }
        }, kind);
        const before = await snapshot(page, true);
        assert.ok(before.target?.id.startsWith('draft:'));
        assert.ok(await page.evaluate(() => window.__palbooModelControl.inputTarget()?.token));
        assert.equal((await apply(page, targetBeta)).status, 'success');
        await page.evaluate(() => {
          window.__companionFloatingPanel = { hostPageAllowed: () => false };
        });
        assert.equal(await page.evaluate(() => window.__palbooModelControl.inputTarget()), null);
        assert.equal((await snapshot(page, true)).status, 'unavailable');
      },
    );
  }
  await check(
    'replacing a new-chat composer invalidates cached selection and old requests',
    async (page) => {
      await newChat(page);
      const before = await snapshot(page, true);
      await page.evaluate(() => {
        const composer = document.querySelector('form');
        composer.replaceWith(composer.cloneNode(true));
      });
      const after = await snapshot(page);
      assert.notEqual(after.target.id, before.target.id);
      assert.equal(after.current, null);
      const result = await apply(page, targetBeta, {
        target: before.target,
        expectedRevision: before.revision,
      });
      assert.equal(result.status, 'failed');
      assert.equal(await page.evaluate(() => host.changes.length), 0);
    },
  );
  await check(
    'new chat acquiring a saved identity aborts the pending menu operation',
    async (page) => {
      await newChat(page);
      await page.evaluate(() => {
        host.onOpen = (pane) => {
          pane.dataset.threadId = 'saved-chat';
        };
      });
      const result = await apply(page, targetBeta);
      assert.equal(result.status, 'failed');
      assert.equal(result.snapshot.target.id, 'saved-chat');
      assert.equal(await page.evaluate(() => host.changes.length), 0);
    },
  );
  await check(
    'draft fallback rejects conflicting identity, unrelated editors and ambiguous composers',
    async (page) => {
      await newChat(page);
      await page.evaluate(() => {
        document.querySelector('section').dataset.threadId = 'chat-a';
        document.querySelector('form').dataset.aboveComposerConversationId = 'chat-b';
      });
      assert.equal((await snapshot(page)).status, 'unavailable');
      await page.evaluate(() => {
        document.querySelector('section').removeAttribute('data-thread-id');
        document.querySelector('form').removeAttribute('data-above-composer-conversation-id');
        document.querySelector('.ProseMirror').removeAttribute('data-codex-composer');
        document.querySelector('form').removeAttribute('data-codex-composer-root');
      });
      assert.equal((await snapshot(page)).status, 'unavailable');
      await page.evaluate(() => {
        document.querySelector('.ProseMirror').setAttribute('data-codex-composer', 'true');
        document.querySelector('section').append(document.querySelector('form').cloneNode(true));
      });
      assert.equal((await snapshot(page)).status, 'unavailable');
      assert.equal(await page.evaluate(() => host.clicks.length), 0);
    },
  );
  await check(
    'new chat and saved chat stay separate and follow the interacted official composer',
    async (page) => {
      await newChat(page);
      const draft = (await snapshot(page)).target;
      await page.evaluate(() => addChat('chat-b'));
      assert.equal((await snapshot(page)).status, 'unavailable');
      await page.locator('[data-thread-id="chat-b"] .ProseMirror').click();
      assert.equal((await snapshot(page)).target.id, 'chat-b');
      assert.equal((await apply(page, targetBeta)).status, 'success');
      await page.locator('.thread-pane .ProseMirror').click();
      assert.equal((await snapshot(page)).target.id, draft.id);
      assert.equal((await apply(page, targetBeta)).status, 'success');
      assert.deepEqual(await page.evaluate(() => host.changes.map((entry) => entry.id)), [
        'chat-b',
        'chat-b',
        'chat-a',
        'chat-a',
      ]);
    },
  );
  await check(
    'new-chat fallback cannot bypass a visible message pane whose input is ambiguous',
    async (page) => {
      await page.evaluate(() => {
        document.querySelector('section').classList.add('thread-pane');
        document.querySelector('.ProseMirror').setAttribute('data-codex-composer', 'true');
        document
          .querySelector('section')
          .append(document.querySelector('.thread-scroll-container').cloneNode(true));
      });
      assert.equal((await snapshot(page)).status, 'unavailable');
      assert.equal(await page.evaluate(() => host.clicks.length), 0);
    },
  );
  await check(
    'Ultra round trips bind the correct model across all supported levels',
    async (page) => {
      await page.evaluate(() => {
        host.records[0].supportedReasoningEfforts = [
          'low',
          'medium',
          'high',
          'xhigh',
          'max',
          'ultra',
        ];
        host.records.push({
          model: 'gamma',
          displayName: 'Gamma',
          supportedReasoningEfforts: [{ reasoningEffort: 'high' }, { reasoningEffort: 'ultra' }],
          serviceTiers: ['standard'],
        });
        capability('ultra-capabilities');
      });
      const initial = await snapshot(page, true);
      assert.deepEqual(initial.models.find((m) => m.id === 'alpha').reasoning, [
        'low',
        'medium',
        'high',
        'xhigh',
        'max',
        'ultra',
      ]);
      for (const model of ['alpha', 'gamma', 'alpha']) {
        const desired = { model, reasoning: 'ultra', speed: 'standard' };
        const result = await apply(page, desired);
        assert.equal(result.status, 'success', result.message);
        assert.deepEqual(result.snapshot.current, desired);
        assert.deepEqual(await page.evaluate(() => host.configs['chat-a']), desired);
        assert.deepEqual((await snapshot(page, true)).current, desired);
      }
      const before = await page.evaluate(() => host.changes.length);
      assert.equal(
        (await apply(page, { model: 'beta', reasoning: 'ultra', speed: 'standard' })).status,
        'failed',
      );
      assert.equal(await page.evaluate(() => host.changes.length), before);
      assert.equal((await apply(page, targetBeta)).status, 'success');
    },
    { modern: true, defaultRecommendation: true, openPlaceholder: true },
  );
  await check(
    'modern same-popup model view, canonical reasoning slider and Fast checkbox round trip',
    async (page) => {
      assert.equal((await snapshot(page, true)).status, 'ready');
      const desired = { model: 'alpha', reasoning: 'high', speed: 'fast' };
      const opens = await page.evaluate(() => host.triggerEvents);
      let result = await apply(page, desired);
      assert.equal(
        await page.evaluate(() => host.triggerEvents),
        opens + 1,
        'one menu session per modern switch',
      );
      assert.equal(result.status, 'success', result.message);
      assert.deepEqual(await page.evaluate(() => host.configs['chat-a']), desired);
      result = await apply(page, targetBeta);
      assert.equal(result.status, 'success', result.message);
      assert.deepEqual(result.snapshot.current, targetBeta);
      assert.equal(await page.locator('[role="menu"]').count(), 0);
    },
    { modern: true, defaultRecommendation: true, openPlaceholder: true, speedFlyout: true },
  );
  for (const evidence of ['unrelated', 'duplicate', 'invalid']) {
    await check(
      `nested Fast control preserves semantic identity checks (${evidence})`,
      async (page) => {
        await page.locator('form button').click();
        await page.locator('[aria-label="Enable fast mode"]').evaluate((control, evidence) => {
          if (evidence === 'invalid') control.setAttribute('aria-checked', 'mixed');
          else {
            const other = control.cloneNode(true);
            if (evidence === 'unrelated') other.setAttribute('aria-label', 'Enable notifications');
            control.parentElement.append(other);
          }
        }, evidence);
        const state = await snapshot(page, true);
        assert.equal(state.status, evidence === 'unrelated' ? 'ready' : 'unavailable');
        assert.equal(await page.evaluate(() => host.changes.length), 0);
        assert.equal(await page.locator('[role="menu"]').count(), 0);
      },
      { modern: true, semanticFastCheckbox: true, semanticFastWrapper: true },
    );
  }
  for (const fastLabel of ['启用快速模式', 'Enable fast mode']) {
    await check(
      `Fast state remains readable when max-power metadata moves to its parent (${fastLabel})`,
      async (page) => {
        const state = await snapshot(page, true);
        assert.equal(state.status, 'ready', state.message);
        assert.deepEqual(state.current, { model: 'alpha', reasoning: 'low', speed: 'standard' });
        assert.equal(await page.evaluate(() => host.changes.length), 0);
        for (const speed of ['fast', 'standard']) {
          const desired = { model: 'alpha', reasoning: 'low', speed };
          const result = await apply(page, desired);
          assert.equal(result.status, 'success', result.message);
          assert.deepEqual(result.snapshot.current, desired);
        }
        assert.equal(await page.locator('[role="menu"]').count(), 0);
      },
      { modern: true, semanticFastCheckbox: true, semanticFastWrapper: true, fastLabel },
    );
    await check(
      `advanced view reads the nested semantic Fast state (${fastLabel})`,
      async (page) => {
        await page.evaluate(() => (host.configs['chat-a'].speed = 'fast'));
        const state = await snapshot(page, true);
        assert.equal(state.status, 'ready', state.message);
        assert.equal(state.current.speed, 'fast');
        assert.equal(await page.evaluate(() => host.changes.length), 0);
        // 高级模式夹具不提供推理滑块，沿用该模型被选中后的首个有效档位。
        const desired = { ...targetBeta, reasoning: 'medium' };
        const result = await apply(page, desired);
        assert.equal(result.status, 'success', result.message);
        assert.deepEqual(result.snapshot.current, desired);
      },
      {
        modern: true,
        advancedOnly: true,
        semanticFastCheckbox: true,
        semanticFastWrapper: true,
        fastLabel,
      },
    );
    await check(
      `new semantic Fast checkbox reads and toggles safely (${fastLabel})`,
      async (page) => {
        assert.equal((await snapshot(page, true)).current.speed, 'standard');
        for (const speed of ['fast', 'standard']) {
          const desired = { model: 'alpha', reasoning: 'low', speed };
          const result = await apply(page, desired);
          assert.equal(result.status, 'success', result.message);
          assert.deepEqual(result.snapshot.current, desired);
        }
        assert.equal(await page.locator('[role="menu"]').count(), 0);
      },
      { modern: true, semanticFastCheckbox: true, fastLabel },
    );
    await check(
      `advanced picker reads hidden semantic Fast evidence (${fastLabel})`,
      async (page) => {
        await page.evaluate(() => (host.configs['chat-a'].speed = 'fast'));
        assert.equal((await snapshot(page, true)).current.speed, 'fast');
        const desired = { ...targetBeta, reasoning: 'medium' };
        const result = await apply(page, desired);
        assert.equal(result.status, 'success', result.message);
        assert.deepEqual(result.snapshot.current, desired);
      },
      { modern: true, advancedOnly: true, semanticFastCheckbox: true, fastLabel },
    );
  }
  await check(
    'semantic Fast item may remount after pointerdown without losing ownership or toggling twice',
    async (page) => {
      for (const speed of ['fast', 'standard']) {
        const desired = { model: 'alpha', reasoning: 'low', speed };
        const result = await apply(page, desired);
        assert.equal(result.status, 'success', result.message);
        assert.deepEqual(result.snapshot.current, desired);
      }
      assert.equal(await page.evaluate(() => host.changes.length), 2);
      assert.equal(await page.locator('[role="menu"]').count(), 0);
    },
    { modern: true, semanticFastCheckbox: true, remountFastOnPointerDown: true },
  );
  await check(
    'Fast reopening waits for the owned menu exit animation before reading back',
    async (page) => {
      for (const speed of ['fast', 'standard']) {
        const desired = { model: 'alpha', reasoning: 'low', speed };
        const result = await apply(page, desired);
        assert.equal(result.status, 'success', result.message);
        assert.deepEqual(result.snapshot.current, desired);
      }
      assert.equal(await page.locator('[data-fixture-menu]').count(), 0);
      assert.equal(await page.evaluate(() => host.changes.length), 2);
    },
    {
      modern: true,
      semanticFastCheckbox: true,
      closeAfterFast: true,
      closingMenuMs: 120,
      removeMenuOnFrame: true,
    },
  );
  await check(
    'completed menu closing is rechecked when a delayed wake crosses the local wait deadline',
    async (page) => {
      const state = await snapshot(page, true);
      assert.equal(state.status, 'ready', state.message);
      assert.deepEqual(state.current, { model: 'alpha', reasoning: 'low', speed: 'standard' });
      assert.equal(await page.evaluate(() => host.changes.length), 0);
      assert.equal(await page.locator('[data-fixture-menu]').count(), 0);
    },
    { modern: true, closeAcrossWaitDeadline: true },
  );
  await check(
    'invisible closed menus do not delay confirmation for a lingering animation',
    async (page) => {
      const state = await snapshot(page, true);
      assert.equal(state.status, 'ready', state.message);
      assert.deepEqual(state.current, { model: 'alpha', reasoning: 'low', speed: 'standard' });
      assert.equal(await page.evaluate(() => host.changes.length), 0);
      assert.ok(
        await page
          .locator('[data-fixture-menu][data-state="closed"]')
          .evaluateAll((menus) =>
            menus.some((menu) =>
              menu.getAnimations().some((animation) => animation.playState === 'running'),
            ),
          ),
        'closed hidden menu still has an active animation',
      );
    },
    { modern: true, closingMenuMs: 5000, invisibleClosingMenu: true },
  );
  await check(
    'newly mounted native menu may be replaced before its first configuration read',
    async (page) => {
      const state = await snapshot(page, true);
      assert.equal(state.status, 'ready', state.message);
      assert.deepEqual(state.current, { model: 'alpha', reasoning: 'low', speed: 'standard' });
      assert.equal(await page.evaluate(() => host.changes.length), 0);
      assert.equal(await page.locator('[role="menu"]').count(), 0);
    },
    { modern: true, semanticFastCheckbox: true, remountMainAfterOpen: true },
  );
  await check(
    'unknown maximum-power checkbox never substitutes for Fast state',
    async (page) => {
      const result = await snapshot(page, true);
      assert.equal(result.current, null);
      assert.equal(result.status, 'unavailable');
      assert.equal(await page.evaluate(() => host.changes.length), 0);
    },
    { modern: true, semanticFastCheckbox: true, fastLabel: 'Enable maximum power' },
  );
  await check(
    'first manual selection preserves actual speed inside one menu session',
    async (page) => {
      await page.evaluate(() => {
        host.configs['chat-a'].speed = 'fast';
      });
      const result = await apply(
        page,
        { model: 'alpha', reasoning: 'high', speed: 'standard' },
        { preserveSpeed: true },
      );
      assert.equal(result.status, 'success', result.message);
      assert.equal(result.snapshot.current.speed, 'fast');
      assert.equal(await page.evaluate(() => host.triggerEvents), 1);
    },
    { modern: true, openPlaceholder: true, speedFlyout: true },
  );
  await check(
    'already-open advanced picker reads configuration without selecting a model',
    async (page) => {
      await page.locator('form button').click();
      await page.locator('[data-model-picker-view-toggle]').click();
      assert.equal((await snapshot(page, true)).status, 'ready');
      assert.equal(await page.evaluate(() => host.changes.length), 0);
      const result = await apply(page, targetBeta);
      assert.equal(result.status, 'success', result.message);
    },
    { modern: true, openPlaceholder: true },
  );
  await check(
    'newly opened menu uses its trigger label when aria-controls points inside the popup',
    async (page) => {
      const state = await snapshot(page, true);
      assert.equal(state.status, 'ready', state.message);
      const result = await apply(page, targetBeta);
      assert.equal(result.status, 'success', result.message);
      assert.deepEqual(result.snapshot.current, targetBeta);
      assert.equal(await page.locator('[role="menu"]').count(), 0);
    },
    { modern: true, labelledMenu: true },
  );
  await check(
    'advanced-only picker reads live hidden Fast metadata and switches without returning to simple',
    async (page) => {
      await page.evaluate(() => {
        host.configs['chat-a'].speed = 'fast';
      });
      const state = await snapshot(page, true);
      assert.equal(state.status, 'ready', state.message);
      assert.deepEqual(state.current, { model: 'alpha', reasoning: 'low', speed: 'fast' });
      assert.equal(state.diagnostic.mutated, false);
      assert.equal(await page.evaluate(() => host.changes.length), 0);
      const desired = { ...targetBeta, reasoning: 'medium' };
      const result = await apply(page, desired);
      assert.equal(result.status, 'success', result.message);
      assert.deepEqual(result.snapshot.current, desired);
      assert.equal(await page.evaluate(() => host.changes.length), 1);
      assert.equal(await page.locator('[role="menu"]').count(), 0);
    },
    { modern: true, openPlaceholder: true, advancedOnly: true, checkedModelBehavior: 'stay' },
  );
  for (const checkedModelBehavior of ['stay', 'close']) {
    await check(
      `advanced picker with ${checkedModelBehavior} checked item does not block refresh or switching`,
      async (page) => {
        await page.locator('form button').click();
        await page.locator('[data-model-picker-view-toggle]').click();
        const state = await snapshot(page, true);
        assert.equal(state.status, 'ready', state.message);
        assert.equal(state.diagnostic.mutated, false);
        assert.equal(await page.evaluate(() => host.changes.length), 0);
        await page.locator('form button').click();
        await page.locator('[data-model-picker-view-toggle]').click();
        const result = await apply(page, targetBeta);
        assert.equal(result.status, 'success', result.message);
        assert.deepEqual(result.snapshot.current, targetBeta);
        assert.equal(await page.locator('[role="menu"]').count(), 0);
      },
      {
        modern: true,
        openPlaceholder: true,
        checkedModelBehavior,
        modelViewAfterSelection: 'advanced',
      },
    );
  }
  for (const metadata of ['missing', 'conflicting', 'duplicate']) {
    await check(
      `advanced-only picker rejects ${metadata} Fast evidence without changing configuration`,
      async (page) => {
        await page.locator('form button').click();
        await page.locator('[data-fast-mode-enabled]').evaluate((node, metadata) => {
          if (metadata === 'missing') node.remove();
          else if (metadata === 'conflicting') node.setAttribute('aria-checked', 'true');
          else node.after(node.cloneNode(true));
        }, metadata);
        const state = await snapshot(page, true);
        assert.equal(state.status, 'unavailable');
        assert.match(state.message, /完整配置/);
        assert.doesNotMatch(state.message, /读取当前配置|返回简洁/);
        assert.equal(state.diagnostic.failure.phase, '读取当前配置');
        assert.equal(await page.evaluate(() => host.changes.length), 0);
        assert.equal(await page.locator('[role="menu"]').count(), 0);
      },
      { modern: true, openPlaceholder: true, advancedOnly: true },
    );
  }
  await check(
    'same model closing its picker confirms unchanged selection before adjusting reasoning',
    async (page) => {
      const desired = { model: 'alpha', reasoning: 'high', speed: 'standard' };
      const result = await apply(page, desired);
      assert.equal(result.status, 'success', result.message);
      assert.deepEqual(result.snapshot.current, desired);
      assert.equal(await page.locator('[role="menu"]').count(), 0);
    },
    { modern: true, checkedModelBehavior: 'close' },
  );
  await check(
    'inline model submenu without Model prefix and flat reasoning options',
    async (page) => {
      assert.equal((await snapshot(page, true)).status, 'ready');
      const result = await apply(page, targetBeta);
      assert.equal(result.status, 'success', result.message);
      assert.deepEqual(result.snapshot.current, targetBeta);
      assert.equal(await page.locator('[role="menu"]').count(), 0);
    },
    { inlineModel: true, flatReasoning: true },
  );
  await check(
    'locked advanced choices are not selected and their menu is cleaned',
    async (page) => {
      const result = await apply(page, targetBeta);
      assert.notEqual(result.status, 'success');
      assert.match(result.message, /锁定/);
      assert.equal(await page.evaluate(() => host.changes.length), 0);
      assert.equal(await page.locator('[role="menu"]').count(), 0);
    },
    { modern: true, lockedModel: 'beta' },
  );
  await check(
    'an already-open modern picker is adopted and closed',
    async (page) => {
      await page.locator('form button').click();
      const count = await page.evaluate(() => host.triggerEvents);
      assert.equal((await snapshot(page, true)).status, 'ready');
      assert.equal(await page.evaluate(() => host.triggerEvents), count);
      assert.equal(await page.locator('[role="menu"]').count(), 0);
      assert.equal((await apply(page, targetBeta)).status, 'success');
    },
    { modern: true },
  );
  await check(
    'unrecognized owned popup is cleaned after parsing fails and repeat remains usable',
    async (page) => {
      for (let attempt = 0; attempt < 2; attempt++) {
        const result = await snapshot(page, true);
        assert.equal(result.status, 'unavailable');
        assert.match(result.message, /完整配置/);
        assert.equal(result.diagnostic.failure.phase, '读取当前配置');
        assert.equal(result.diagnostic.failure.ownedMenus, 1);
        assert.equal('target' in result.diagnostic, false);
        assert.equal(await page.locator('[role="menu"]').count(), 0);
        assert.equal(await page.evaluate(() => host.changes.length), 0);
      }
    },
    { unknownMenu: true },
  );
  await check(
    'permanent listboxes and closing overlays do not occupy the official model menu',
    async (page) => {
      await page.evaluate(() => {
        const list = document.createElement('div');
        list.id = 'tasks';
        list.setAttribute('role', 'listbox');
        list.textContent = 'Task list';
        document.body.append(list);
        const closing = document.createElement('div');
        closing.setAttribute('role', 'listbox');
        closing.dataset.state = 'closed';
        closing.textContent = 'Closing popup';
        document.body.append(closing);
      });
      const result = await apply(page, targetBeta);
      assert.equal(result.status, 'success');
      assert.deepEqual(result.snapshot.current, targetBeta);
      assert.equal(await page.locator('#tasks').isVisible(), true);
    },
  );
  await check(
    'existing target model menu is adopted instead of rejected or toggled shut',
    async (page) => {
      await page.locator('form button').click();
      const opened = await page.evaluate(() => host.triggerEvents);
      assert.equal((await snapshot(page, true)).status, 'ready');
      assert.equal(await page.evaluate(() => host.triggerEvents), opened);
      assert.equal(await page.locator('[role="menu"]').count(), 0);
      await page.locator('form button').click();
      const result = await apply(page, targetBeta);
      assert.equal(result.status, 'success');
      assert.deepEqual(await page.evaluate(() => host.configs['chat-a']), targetBeta);
    },
  );
  await check(
    'existing target submenu closes before parent and does not poison the next readback',
    async (page) => {
      await page.locator('form button').click();
      await page.locator('[role="menuitem"]').first().click();
      await page.evaluate(() => {
        const submenu = document.getElementById('sub-chat-a');
        submenu.addEventListener('keydown', (event) => {
          if (event.key === 'Escape') {
            event.stopPropagation();
            host.clicks.push({ action: 'close-child' });
            submenu.remove();
          }
        });
      });
      assert.equal((await snapshot(page, true)).status, 'ready');
      const closes = await page.evaluate(() =>
        host.clicks.filter((v) => v.action.startsWith('close')).map((v) => v.action),
      );
      assert.deepEqual(closes, ['close-child', 'close']);
      assert.equal((await apply(page, targetBeta)).status, 'success');
    },
  );
  await check(
    'foreign open menu is preserved and never closes or mutates another chat',
    async (page) => {
      await page.locator('form button').click();
      await page.evaluate(() => {
        const foreign = document.createElement('div');
        foreign.id = 'foreign-menu';
        foreign.setAttribute('role', 'menu');
        foreign.dataset.state = 'open';
        foreign.textContent = 'Unrelated menu';
        foreign.addEventListener('keydown', () => host.unexpected.push('foreign-key'));
        document.body.append(foreign);
      });
      const result = await apply(page, targetBeta);
      assert.equal(result.status, 'failed');
      assert.match(result.message, /另一个官方菜单/);
      assert.equal(await page.locator('#foreign-menu').isVisible(), true);
      assert.equal(await page.locator('#main-chat-a').isVisible(), true);
      assert.equal(await page.evaluate(() => host.changes.length), 0);
    },
  );
  await check(
    'composer identity survives references to another conversation and generic trigger labels',
    async (page) => {
      await page.evaluate(() => {
        const pane = document.querySelector('section');
        pane.removeAttribute('data-thread-id');
        pane.querySelector('form').setAttribute('data-above-composer-conversation-id', 'chat-a');
        pane.querySelector('.thread-scroll-container').innerHTML =
          '<div data-response-annotation-conversation="referenced-chat">Reference</div>';
        pane.querySelector('button').setAttribute('aria-label', 'Choose model');
        pane.querySelector('button').removeAttribute('data-selected-reasoning-effort');
      });
      assert.equal((await snapshot(page)).target.id, 'chat-a');
      assert.equal((await apply(page, targetBeta)).status, 'success');
      assert.deepEqual(await page.evaluate(() => host.configs['chat-a']), targetBeta);
    },
  );
  await check(
    'conflicting composer and ancestor identities never fall back to a guessed target',
    async (page) => {
      await page.evaluate(() =>
        document
          .querySelector('form')
          .setAttribute('data-above-composer-conversation-id', 'another-chat'),
      );
      assert.equal((await snapshot(page)).status, 'unavailable');
      assert.equal((await apply(page, targetBeta)).status, 'failed');
      assert.equal(await page.evaluate(() => host.changes.length), 0);
    },
  );
  await check(
    'passive snapshot has no clicks/focus changes; explicit refresh reads full config and restores focus',
    async (page) => {
      await page.locator('.ProseMirror').focus();
      const first = await snapshot(page);
      assert.equal(first.status, 'waiting');
      assert.equal(first.current, null);
      assert.equal(first.models.length, 2);
      assert.equal(await page.evaluate(() => host.clicks.length), 0);
      assert.equal(await page.evaluate(() => document.activeElement.matches('.ProseMirror')), true);
      const state = await snapshot(page, true);
      assert.equal(state.status, 'ready');
      assert.deepEqual(state.current, { model: 'alpha', reasoning: 'low', speed: 'standard' });
      assert.equal(await page.evaluate(() => document.activeElement.matches('.ProseMirror')), true);
      const clicks = await page.evaluate(() => host.clicks.length);
      const { diagnostic, ...passiveState } = state;
      assert.equal(diagnostic.failure, null);
      assert.deepEqual(await snapshot(page), passiveState);
      assert.equal(await page.evaluate(() => host.clicks.length), clicks);
    },
  );
  await check(
    'first apply works without refresh; full preset survives model resetting defaults',
    async (page) => {
      const result = await apply(page, targetBeta);
      assert.equal(result.status, 'success', result.message);
      assert.deepEqual(result.snapshot.current, targetBeta);
      assert.deepEqual(result.previous, { model: 'alpha', reasoning: 'low', speed: 'standard' });
      const restore = await apply(page, result.previous, { restore: true });
      assert.equal(restore.status, 'success');
      assert.deepEqual(restore.snapshot.current, result.previous);
    },
  );
  await check(
    'fast selection and unsupported full preset rejects before any menu mutation',
    async (page) => {
      for (const selection of [
        { ...targetBeta, speed: 'fast' },
        { ...targetBeta, reasoning: 'ultra' },
        { model: 'alpha', speed: 'standard' },
        { ...targetBeta, model: 'missing' },
      ])
        assert.equal((await apply(page, selection)).status, 'failed');
      assert.equal((await apply(page, targetBeta, { agent: 'retired-agent' })).status, 'failed');
      assert.equal(await page.evaluate(() => host.clicks.length), 0);
      const selection = { model: 'alpha', reasoning: 'high', speed: 'fast' };
      assert.deepEqual((await apply(page, selection)).snapshot.current, selection);
      assert.deepEqual((await apply(page, targetBeta)).snapshot.current, targetBeta);
    },
  );
  await check(
    'ambiguous split targets refuse; last interacted composer overrides unrelated locked workbench',
    async (page) => {
      assert.equal((await snapshot(page)).status, 'unavailable');
      await page.evaluate(() => {
        window.__codexCompanion = {
          activeContext: { sessionId: 'chat-a' },
          chatBinding: { mode: 'locked', sessionId: 'chat-a' },
        };
      });
      await page.locator('[data-thread-id="chat-b"] .ProseMirror').click();
      assert.equal((await snapshot(page)).target.id, 'chat-b');
      const result = await apply(page, targetBeta);
      assert.equal(result.status, 'success');
      assert.equal(
        (await page.evaluate(() => host.changes)).every((entry) => entry.id === 'chat-b'),
        true,
      );
    },
    { two: true },
  );
  await check('foreground chat wins; unknown foreground modal refuses', async (page) => {
    await page.locator('.ProseMirror').click();
    await page.evaluate(() => addChat('foreground', true));
    assert.equal((await snapshot(page)).target.id, 'foreground');
    assert.equal((await apply(page, targetBeta)).status, 'success');
    await page.evaluate(() => {
      const modal = document.createElement('div');
      modal.setAttribute('role', 'dialog');
      modal.setAttribute('aria-modal', 'true');
      modal.textContent = 'Settings';
      document.body.append(modal);
    });
    assert.equal((await snapshot(page)).status, 'unavailable');
  });
  await check(
    'stable explicit identity required; duplicate identities refuse; pane index is never identity',
    async (page) => {
      await page.evaluate(() => {
        history.replaceState(null, '', '/');
        document.querySelector('section').removeAttribute('data-thread-id');
      });
      assert.equal((await snapshot(page)).target.id, '');
      await page.evaluate(() => {
        document.querySelector('section').dataset.threadId = 'chat-a';
        addChat('chat-a');
      });
      assert.equal((await snapshot(page)).status, 'unavailable');
    },
  );
  await check('stale revisions and old document nonce reject without clicks', async (page) => {
    const before = await snapshot(page);
    await page.evaluate(() => window.__palbooModelControl.dispose());
    await page.addScriptTag({ content: source });
    await page.evaluate(() => capability());
    assert.notEqual((await snapshot(page)).revision, before.revision);
    const result = await apply(page, targetBeta, { expectedRevision: before.revision });
    assert.equal(result.status, 'failed');
    assert.equal(await page.evaluate(() => host.clicks.length), 0);
  });
  await check(
    'target switch after model selection aborts with partial and no more clicks',
    async (page) => {
      await page.evaluate(() => {
        host.onSelect = () => {
          const pane = addChat('chat-b');
          pane.querySelector('.ProseMirror').focus();
        };
      });
      const result = await apply(page, targetBeta);
      assert.equal(result.status, 'partial');
      assert.equal(result.snapshot.target.id, 'chat-b');
      assert.equal(result.snapshot.current, null);
      assert.equal((await page.evaluate(() => host.clicks)).at(-1).action, 'select:model:beta');
    },
  );
  await check(
    'composer replacement while opening submenu aborts before selection',
    async (page) => {
      await page.evaluate(() => {
        host.onSubmenu = (_, pane) =>
          pane
            .querySelector('.ProseMirror')
            .replaceWith(pane.querySelector('.ProseMirror').cloneNode(true));
      });
      const result = await apply(page, targetBeta);
      assert.equal(result.status, 'failed');
      assert.equal(await page.evaluate(() => host.changes.length), 0);
      assert.equal((await page.evaluate(() => host.clicks)).at(-1).action, 'model');
    },
  );
  await check(
    'delayed official commit is awaited before reasoning and full readback',
    async (page) => {
      await page.evaluate(() => {
        host.delay = 200;
      });
      const result = await apply(page, targetBeta);
      assert.equal(result.status, 'success', result.message);
      assert.deepEqual(result.snapshot.current, targetBeta);
      assert.deepEqual(
        (await page.evaluate(() => host.changes)).map((entry) => entry.reasoning),
        ['medium', 'high'],
      );
    },
  );
  await check(
    'stale legacy menu after delayed commit reopens and confirms without replaying writes',
    async (page) => {
      const fast = { model: 'alpha', reasoning: 'high', speed: 'fast' };
      assert.equal((await apply(page, fast)).status, 'success');
      await page.evaluate(() => {
        host.changes.length = 0;
        host.clicks.length = 0;
        host.forcedOverlap = false;
        host.holdCommit = true;
        host.onOpen = () => {
          if (!host.pendingCommit) return;
          const commit = host.pendingCommit;
          host.pendingCommit = null;
          host.holdCommit = false;
          host.onOpen = null;
          queueMicrotask(() => {
            const menu = document.getElementById('main-chat-a');
            commit();
            host.forcedOverlap = Boolean(
              menu &&
              menu.textContent.includes('Alpha') &&
              document.querySelector('form button')?.dataset.selectedReasoningEffort === 'medium',
            );
          });
        };
      });
      const result = await apply(page, targetBeta);
      assert.equal(await page.evaluate(() => host.forcedOverlap), true);
      assert.equal(result.status, 'success', result.message);
      assert.deepEqual(result.snapshot.current, targetBeta);
      assert.deepEqual(await page.evaluate(() => host.configs['chat-a']), targetBeta);
      assert.deepEqual(await page.evaluate(() => host.changes), [
        { id: 'chat-a', model: 'beta', reasoning: 'medium', speed: 'standard' },
        { id: 'chat-a', ...targetBeta },
      ]);
      assert.equal(
        await page.evaluate(
          () => host.clicks.filter((entry) => entry.action === 'select:model:beta').length,
        ),
        1,
      );
      assert.equal(await page.locator('[data-fixture-menu]').count(), 0);
    },
    { openPlaceholder: true },
  );
  await check(
    'transient modern menu lag behind trigger settles in place without reopening or writes',
    async (page) => {
      const fast = { model: 'alpha', reasoning: 'high', speed: 'fast' };
      assert.equal((await apply(page, fast)).status, 'success');
      const opensBefore = await page.evaluate(() => host.triggerEvents);
      await page.evaluate(() => {
        host.changes.length = 0;
        host.onOpen = () => {
          host.onOpen = null;
          queueMicrotask(() => {
            const trigger = document.querySelector('form button');
            host.configs['chat-a'] = { model: 'beta', reasoning: 'medium', speed: 'standard' };
            trigger.textContent = 'Beta medium';
            trigger.dataset.selectedReasoningEffort = 'medium';
            setTimeout(() => {
              const toggle = document.querySelector('[data-model-picker-view-toggle]');
              if (toggle) toggle.innerHTML = '<span>Beta</span><span>medium</span>';
              document.querySelector('[role="menuitemcheckbox"]')?.remove();
            }, 40);
          });
        };
      });
      const state = await snapshot(page, true);
      assert.equal(state.status, 'ready', state.message);
      assert.deepEqual(state.current, { model: 'beta', reasoning: 'medium', speed: 'standard' });
      assert.equal(await page.evaluate(() => host.triggerEvents), opensBefore + 1);
      assert.equal(await page.evaluate(() => host.changes.length), 0);
      assert.equal(await page.locator('[data-fixture-menu]').count(), 0);
    },
    { modern: true, semanticFastCheckbox: true },
  );
  await check(
    'persistent trigger/menu mismatch stops after bounded reopens and cleans owned menus',
    async (page) => {
      await page.evaluate(() => {
        host.configs['chat-a'] = { model: 'alpha', reasoning: 'high', speed: 'fast' };
        const mismatch = () => {
          const trigger = document.querySelector('form button');
          trigger.textContent = 'Beta medium';
          trigger.dataset.selectedReasoningEffort = 'medium';
        };
        mismatch();
        host.onOpen = () => queueMicrotask(mismatch);
        host.triggerEvents = 0;
        host.changes.length = 0;
      });
      const state = await snapshot(page, true);
      assert.equal(state.status, 'unavailable');
      assert.match(state.message, /不一致|完整配置/);
      assert.equal(await page.evaluate(() => host.triggerEvents), 3);
      assert.equal(await page.evaluate(() => host.changes.length), 0);
      assert.equal(await page.locator('[data-fixture-menu]').count(), 0);
    },
  );
  await check(
    'hot attachment reads the modern bridge without opening menus, then applies a saved preset',
    async (page) => {
      await page.locator('.ProseMirror').focus();
      const draft = await page.locator('.ProseMirror').textContent();
      await snapshot(page);
      await page.waitForFunction(
        () => document[Symbol.for('palboo.modelCapabilities.v2')]?.length === 2,
      );
      const recovered = await snapshot(page);
      assert.equal(recovered.models.length, 2);
      assert.equal(recovered.message, '');
      assert.equal(await page.evaluate(() => host.clicks.length), 0);
      assert.equal(
        await page.locator('.ProseMirror').evaluate((node) => node === document.activeElement),
        true,
      );
      assert.equal(await page.locator('.ProseMirror').textContent(), draft);
      for (let i = 0; i < 10; i++) await snapshot(page);
      assert.equal(await page.evaluate(() => host.catalogRequests.length), 1);
      assert.equal((await apply(page, targetBeta)).status, 'success');
      assert.deepEqual(await page.evaluate(() => host.configs['chat-a']), targetBeta);
      assert.equal(await page.locator('.ProseMirror').textContent(), draft);
    },
    { noCapabilities: true, bridge: true },
  );
  await check(
    'catalog reads share a request, validate host and identity, and publish complete paginated results',
    async (page) => {
      for (let i = 0; i < 10; i++) await snapshot(page);
      assert.equal(await page.evaluate(() => host.catalogRequests.length), 1);
      await page.evaluate(() => {
        const id = host.catalogRequests[0].id;
        catalogResponse('unknown', { data: host.records });
        catalogResponse(id, { data: host.records }, 'remote');
        catalogResponse(id, { data: host.records }, null);
      });
      assert.equal((await snapshot(page)).models.length, 0);
      await page.evaluate(() => {
        const id = host.catalogRequests[0].id;
        catalogResponse(id, { data: host.records.slice(0, 1), nextCursor: 'page-2' });
        catalogResponse(id, { data: host.records });
      });
      assert.equal((await snapshot(page)).models.length, 0);
      assert.equal(await page.evaluate(() => host.catalogRequests.length), 2);
      assert.equal(await page.evaluate(() => host.catalogRequests[1].params.cursor), 'page-2');
      await page.evaluate(() =>
        catalogResponse(host.catalogRequests[1].id, {
          data: host.records.slice(1),
          nextCursor: null,
        }),
      );
      assert.deepEqual(
        (await snapshot(page)).models.map((model) => model.id),
        ['alpha', 'beta'],
      );
      assert.equal(await page.evaluate(() => host.catalogAbandoned.length), 0);
      assert.equal(await page.evaluate(() => host.clicks.length), 0);
    },
    { noCapabilities: true, bridge: true, manualCatalog: true },
  );
  await check(
    'catalog timeout is bounded and throttled; explicit refresh retries without waiting for the cooldown',
    async (page) => {
      await page.clock.install();
      await snapshot(page);
      await page.clock.runFor(3501);
      const first = await page.evaluate(() => host.catalogRequests[0].id);
      assert.deepEqual(await page.evaluate(() => host.catalogAbandoned), [first]);
      await page.evaluate(() =>
        catalogResponse(host.catalogRequests[0].id, { data: host.records }),
      );
      for (let i = 0; i < 10; i++) await snapshot(page);
      assert.equal((await snapshot(page)).models.length, 0);
      assert.equal(await page.evaluate(() => host.catalogRequests.length), 1);
      await page.evaluate(() => {
        window.refreshing = window.__palbooModelControl.snapshot(true);
      });
      await page.waitForFunction(() => host.catalogRequests.length === 2);
      await page.evaluate(() =>
        catalogResponse(host.catalogRequests[1].id, { data: host.records }),
      );
      await page.clock.runFor(500);
      const recovered = await page.evaluate(() => window.refreshing);
      assert.equal(recovered.status, 'ready', recovered.message);
      assert.equal(recovered.models.length, 2);
      assert.deepEqual(await page.evaluate(() => host.changes), []);
      assert.equal(await page.locator('[role="menu"]').count(), 0);
    },
    { noCapabilities: true, bridge: true, manualCatalog: true },
  );
  await check(
    'account and connection changes cancel old reads and recover without inheriting stale capabilities',
    async (page) => {
      await snapshot(page);
      for (const type of ['account/updated', 'codex-app-server-connection-changed']) {
        await page.evaluate((type) => {
          const id = host.catalogRequests.at(-1).id;
          const data =
            type === 'account/updated'
              ? { type: 'mcp-notification', hostId: 'local', method: type }
              : { type, hostId: 'local' };
          window.dispatchEvent(new MessageEvent('message', { data }));
          catalogResponse(id, { data: host.records });
        }, type);
        assert.equal((await snapshot(page)).models.length, 0);
      }
      assert.equal(await page.evaluate(() => host.catalogAbandoned.length), 2);
      await page.evaluate(() =>
        catalogResponse(host.catalogRequests.at(-1).id, { data: host.records }),
      );
      assert.equal((await snapshot(page)).models.length, 2);
      await page.evaluate(() =>
        window.dispatchEvent(
          new MessageEvent('message', {
            data: {
              type: 'mcp-notification',
              hostId: 'local',
              notification: { method: 'account/updated' },
            },
          }),
        ),
      );
      assert.equal((await snapshot(page)).models.length, 0);
      assert.equal(
        await page.evaluate(() => document[Symbol.for('palboo.modelCapabilities.v2')].length),
        0,
      );
    },
    { noCapabilities: true, bridge: true, manualCatalog: true },
  );
  await check(
    'catalog failures retry on later reads and cancellation/disposal abandon only owned requests',
    async (page) => {
      await page.clock.install();
      await page.evaluate(() => {
        host.rejectCatalog = true;
      });
      await snapshot(page);
      await page.waitForFunction(() => host.catalogAbandoned.length === 1);
      await page.evaluate(() => {
        host.rejectCatalog = false;
      });
      await snapshot(page);
      assert.equal(await page.evaluate(() => host.catalogRequests.length), 1);
      await page.clock.runFor(30001);
      await snapshot(page);
      assert.equal(await page.evaluate(() => host.catalogRequests.length), 2);
      await page.evaluate(() => {
        window.__palbooModelControl.cancel();
        catalogResponse(host.catalogRequests.at(-1).id, { data: host.records });
      });
      assert.equal((await snapshot(page)).models.length, 0);
      await page.clock.runFor(30001);
      await snapshot(page);
      await page.evaluate(() => {
        window.__palbooModelControl.dispose();
        catalogResponse(host.catalogRequests.at(-1).id, { data: host.records });
      });
      assert.equal(
        await page.evaluate(() => document[Symbol.for('palboo.modelCapabilities.v2')].length),
        0,
      );
      assert.deepEqual(
        await page.evaluate(() => host.catalogAbandoned),
        await page.evaluate(() => host.catalogRequests.map(({ id }) => id)),
      );
      assert.equal(await page.evaluate(() => host.clicks.length), 0);
    },
    { noCapabilities: true, bridge: true, manualCatalog: true },
  );
  await check(
    'partial catalog loops are discarded and an older bridge read cannot replace newer observed capabilities',
    async (page) => {
      await page.clock.install();
      await snapshot(page);
      await page.evaluate(() => {
        catalogResponse(host.catalogRequests[0].id, {
          data: host.records.slice(0, 1),
          nextCursor: 'repeat',
        });
        catalogResponse(host.catalogRequests[1].id, {
          data: host.records.slice(1),
          nextCursor: 'repeat',
        });
      });
      assert.equal((await snapshot(page)).models.length, 0);
      assert.equal(await page.evaluate(() => host.catalogRequests.length), 2);
      await page.clock.runFor(30001);
      await snapshot(page);
      await page.evaluate(() => {
        capability('newer-observed', host.records.slice(1));
        catalogResponse(host.catalogRequests.at(-1).id, { data: host.records });
      });
      assert.deepEqual(
        (await snapshot(page)).models.map(({ id }) => id),
        ['beta'],
      );
      assert.equal(await page.evaluate(() => host.clicks.length), 0);
    },
    { noCapabilities: true, bridge: true, manualCatalog: true },
  );
  await check(
    'directory reads wait for an eligible unique input',
    async (page) => {
      await page.evaluate(() => {
        addChat('second');
      });
      assert.equal((await snapshot(page)).status, 'unavailable');
      assert.equal(await page.evaluate(() => host.catalogRequests.length), 0);
      await page.locator('.ProseMirror').first().focus();
      await snapshot(page);
      assert.equal(await page.evaluate(() => host.catalogRequests.length), 1);
    },
    { noCapabilities: true, bridge: true, manualCatalog: true },
  );
  await check(
    'unmatched/wrong-method/replayed/out-of-order model/list responses do not change capabilities',
    async (page) => {
      const empty = await snapshot(page);
      assert.equal(empty.models.length, 0);
      await page.evaluate((records) => {
        window.dispatchEvent(
          new MessageEvent('message', {
            data: { type: 'mcp-response', message: { id: 'foreign', result: { data: records } } },
          }),
        );
        window.dispatchEvent(
          new CustomEvent('codex-message-from-view', {
            detail: { type: 'mcp-request', request: { id: 'wrong', method: 'thread/list' } },
          }),
        );
        window.dispatchEvent(
          new MessageEvent('message', {
            data: { type: 'mcp-response', message: { id: 'wrong', result: { data: records } } },
          }),
        );
        host.unexpected.length = 0;
      }, records);
      assert.equal((await snapshot(page)).models.length, 0);
      await page.evaluate(() => capability('known'));
      assert.equal((await snapshot(page)).models.length, 2);
      await page.evaluate(() => {
        const request = (id) =>
          window.dispatchEvent(
            new CustomEvent('codex-message-from-view', {
              detail: { type: 'mcp-request', request: { id, method: 'model/list' } },
            }),
          );
        const response = (id, data) =>
          window.dispatchEvent(
            new MessageEvent('message', {
              data: { type: 'mcp-response', response: { id, result: { data } } },
            }),
          );
        response('known', []);
        request('old');
        request('new');
        response('new', host.records.slice(1));
        response('old', host.records);
        host.unexpected.length = 0;
      });
      assert.deepEqual(
        (await snapshot(page)).models.map((model) => model.id),
        ['beta'],
      );
    },
    { noCapabilities: true },
  );
  await check(
    'empty refresh reports timeout and a retry waits for delayed capabilities before readback',
    async (page) => {
      const empty = await snapshot(page, true);
      assert.equal(empty.status, 'unavailable');
      assert.match(empty.message, /未收到官方模型列表/);
      assert.equal(await page.locator('[role="menu"]').count(), 0);
      await page.evaluate(() => {
        host.onOpen = () => setTimeout(() => capability('late'), 400);
      });
      const recovered = await snapshot(page, true);
      assert.equal(recovered.status, 'ready');
      assert.equal(recovered.models.length, 2);
      assert.deepEqual(recovered.current, { model: 'alpha', reasoning: 'low', speed: 'standard' });
      assert.equal(recovered.diagnostic.mutated, false);
      assert.deepEqual(await page.evaluate(() => host.changes), []);
      assert.equal(await page.locator('[role="menu"]').count(), 0);
    },
    { noCapabilities: true },
  );
  await check(
    'active legacy conflict preserves plugin and inherited cache; external removal enables operation',
    async (page) => {
      assert.equal((await snapshot(page)).status, 'conflict');
      assert.equal((await snapshot(page)).models.length, 2);
      assert.equal((await apply(page, targetBeta)).status, 'failed');
      assert.equal(await page.evaluate(() => host.clicks.length), 0);
      await page.evaluate(() => {
        delete window.__codexPlusQuickModelPresets;
      });
      assert.equal((await apply(page, targetBeta)).status, 'success');
    },
    { inherited: true },
  );
  await check(
    'generation polls ignore reply-action geometry and recognize only a visible host stop signal',
    async (page) => {
      await page.evaluate(() => {
        const thread = document.querySelector('.thread-scroll-container');
        window.actionReads = { geometry: 0, descendants: 0 };
        for (let i = 0; i < 160; i++) {
          const action = document.createElement('button');
          action.setAttribute('aria-label', 'Copy');
          action.innerHTML = '<svg><path d="M0 0"/></svg>';
          for (const [name, key] of [
            ['getBoundingClientRect', 'geometry'],
            ['querySelectorAll', 'descendants'],
          ]) {
            const original = action[name];
            action[name] = function (...args) {
              window.actionReads[key]++;
              return original.apply(this, args);
            };
          }
          thread.append(action);
        }
      });
      assert.equal((await snapshot(page)).generating, false);
      assert.deepEqual(await page.evaluate(() => actionReads), { geometry: 0, descendants: 0 });
      await page.evaluate(() => {
        const stop = document.createElement('button');
        stop.id = 'stop-icon';
        stop.innerHTML =
          '<svg><path d="M0 0 H14.25C14.9404 4.5 15.5 5.05964 15.5 5.75V14.25C15.5 14.9404 Z"/></svg>';
        document.querySelector('form').append(stop);
      });
      assert.equal((await snapshot(page)).generating, true);
      await page.evaluate(() => (document.getElementById('stop-icon').hidden = true));
      assert.equal((await snapshot(page)).generating, false);
      await page.evaluate(() => {
        const own = document.createElement('div');
        own.setAttribute('data-palboo-dock', '');
        own.innerHTML = '<button aria-label="Stop generating">Stop</button>';
        document.querySelector('form').append(own);
        const marker = document.createElement('span');
        marker.id = 'stream-marker';
        marker.dataset.isStreaming = 'true';
        marker.textContent = 'Streaming';
        document.querySelector('form').append(marker);
      });
      assert.equal((await snapshot(page)).generating, true);
      await page.evaluate(
        () => (document.getElementById('stream-marker').dataset.isStreaming = 'false'),
      );
      assert.equal((await snapshot(page)).generating, false);
      assert.deepEqual(await page.evaluate(() => actionReads), { geometry: 0, descendants: 0 });
    },
  );
  await check(
    'generation alone permits next-configuration changes; disabled official controls still refuse',
    async (page) => {
      await page.evaluate(() => {
        const stop = document.createElement('button');
        stop.textContent = 'Stop';
        document.querySelector('form').append(stop);
      });
      assert.equal((await snapshot(page)).generating, true);
      assert.equal((await apply(page, targetBeta)).status, 'success');
      assert.equal(await page.getByRole('button', { name: 'Stop', exact: true }).count(), 1);
      await page.evaluate(() => {
        document.querySelector('form button').disabled = true;
      });
      const changes = await page.evaluate(() => host.changes.length);
      assert.equal(
        (await apply(page, { model: 'alpha', reasoning: 'high', speed: 'standard' })).status,
        'failed',
      );
      assert.equal(await page.evaluate(() => host.changes.length), changes);
    },
  );
  await check(
    'partial failure reports actual changed config, previous, and never fake rollback',
    async (page) => {
      await page.evaluate(() => {
        host.disabled = 'reasoning:high';
      });
      const result = await apply(page, targetBeta);
      assert.equal(result.status, 'partial');
      assert.deepEqual(result.snapshot.current, { ...targetBeta, reasoning: 'medium' });
      assert.equal(result.previous.model, 'alpha');
      assert.equal(await page.evaluate(() => host.changes.length), 1);
    },
  );
  await check(
    'one operation at a time, busy passive snapshots, explicit cancel stops pending clicks',
    async (page) => {
      await page.evaluate(() => {
        host.block = 'model';
      });
      const state = await snapshot(page);
      await page.evaluate(
        (args) => {
          window.pending = window.__palbooModelControl.apply(args);
        },
        { target: state.target, expectedRevision: state.revision, selection: targetBeta },
      );
      await page.waitForFunction(() => host.clicks.some((entry) => entry.action === 'model'));
      assert.equal((await snapshot(page)).status, 'busy');
      assert.equal((await apply(page, targetBeta)).status, 'failed');
      await page.evaluate(() => window.__palbooModelControl.cancel());
      const result = await page.evaluate(() => window.pending);
      assert.equal(result.status, 'failed');
      const clicks = await page.evaluate(() => host.clicks.length);
      await page.waitForTimeout(150);
      assert.equal(await page.evaluate(() => host.clicks.length), clicks);
    },
  );
  await check(
    'dispose cancels waits/restores observer hook, old API cannot click and new installation rejects old revision',
    async (page) => {
      await page.evaluate(() => {
        host.block = 'open';
      });
      const state = await snapshot(page);
      await page.evaluate(
        (args) => {
          window.oldAPI = window.__palbooModelControl;
          window.pending = oldAPI.apply(args);
        },
        { target: state.target, expectedRevision: state.revision, selection: targetBeta },
      );
      await page.waitForFunction(() => host.clicks.length > 0);
      await page.evaluate(() => oldAPI.dispose());
      assert.equal((await page.evaluate(() => pending)).status, 'failed');
      assert.equal(await page.evaluate(() => window.dispatchEvent === host.originalDispatch), true);
      assert.equal((await page.evaluate(() => oldAPI.snapshot(true))).status, 'unavailable');
      assert.equal(await page.evaluate(() => host.clicks.length), 1);
    },
  );
  await check(
    'new-document installation and hidden trigger labels still resolve without guessing current selection',
    async (page) => {
      await page.evaluate(() => {
        const button = document.querySelector('form button');
        button.innerHTML =
          '选择强度GPT-6 Astra高<span hidden>无极低轻度中高极高最高Ultra持续</span>';
        button.dataset.selectedReasoningEffort = 'high';
      });
      const state = await snapshot(page);
      assert.equal(state.target.id, 'chat-a');
      assert.equal(state.current, null);
      assert.equal((await apply(page, targetBeta)).status, 'success');
    },
    { early: true },
  );
  await check(
    'caller mutation after apply cannot alter the validated full preset',
    async (page) => {
      const state = await snapshot(page);
      const result = await page.evaluate(async (state) => {
        const selection = { model: 'beta', reasoning: 'high', speed: 'standard' };
        const pending = window.__palbooModelControl.apply({
          target: state.target,
          expectedRevision: state.revision,
          selection,
        });
        selection.speed = 'fast';
        selection.reasoning = 'ultra';
        return pending;
      }, state);
      assert.equal(result.status, 'success');
      assert.deepEqual(result.snapshot.current, targetBeta);
    },
  );
  await check(
    'DOM detach and reinsert during submenu is an invalidated frozen identity',
    async (page) => {
      await page.evaluate(() => {
        host.onSubmenu = (_, pane) => {
          const editor = pane.querySelector('.ProseMirror');
          editor.remove();
          pane.querySelector('form').append(editor);
        };
      });
      const result = await apply(page, targetBeta);
      assert.equal(result.status, 'failed');
      assert.equal(await page.evaluate(() => host.changes.length), 0);
    },
  );
  await check(
    'reinjection preserves capabilities, resets current and revision, and new documents start empty',
    async (page) => {
      const before = await snapshot(page, true);
      assert.ok(before.current);
      await page.evaluate(() => {
        host.clicks.length = 0;
        host.triggerEvents = 0;
        window.__palbooModelControl.dispose();
      });
      await page.addScriptTag({ content: source });
      const reloaded = await snapshot(page);
      assert.deepEqual(reloaded.models, before.models);
      assert.equal(reloaded.current, null);
      assert.notEqual(reloaded.revision, before.revision);
      assert.equal(
        (await apply(page, targetBeta, { expectedRevision: before.revision })).status,
        'failed',
      );
      assert.equal(await page.evaluate(() => host.triggerEvents), 0);
      assert.deepEqual((await snapshot(page, true)).current, before.current);
      assert.deepEqual(await page.evaluate(() => host.changes), []);
      await fixture(page, { early: true, noCapabilities: true });
      assert.equal((await snapshot(page)).models.length, 0);
      assert.equal((await snapshot(page)).current, null);
    },
  );
  await check('capability change after selection aborts without more menu events', async (page) => {
    await page.evaluate(() => {
      host.onSelect = () => capability('new-capabilities', host.records.slice(1));
    });
    const result = await apply(page, targetBeta);
    assert.equal(result.status, 'partial');
    assert.equal(result.snapshot.current, null);
    assert.match(result.message, /能力/);
    assert.equal((await page.evaluate(() => host.clicks)).at(-1).action, 'select:model:beta');
  });
  await check(
    'late commit after target switch cannot become the new target current config',
    async (page) => {
      await page.evaluate(() => {
        host.delay = 200;
        host.onSelect = () => addChat('chat-b').querySelector('.ProseMirror').focus();
      });
      const result = await apply(page, targetBeta);
      assert.equal(result.status, 'partial');
      const count = await page.evaluate(() => host.triggerEvents);
      await page.waitForTimeout(300);
      assert.equal(await page.evaluate(() => host.triggerEvents), count);
      const state = await snapshot(page);
      assert.equal(state.target.id, 'chat-b');
      assert.equal(state.current, null);
      assert.deepEqual(await page.evaluate(() => host.configs['chat-b']), {
        model: 'alpha',
        reasoning: 'low',
        speed: 'standard',
      });
    },
  );
  await check('11 second absolute deadline cancels all later adapter clicks', async (page) => {
    await page.evaluate(() => {
      host.onSelect = () => {
        const original = performance.now.bind(performance);
        performance.now = () => original() + 11001;
      };
    });
    const started = Date.now();
    const result = await apply(page, targetBeta);
    const elapsed = Date.now() - started;
    assert.equal(result.status, 'partial');
    assert.match(result.message, /模型切换超时/);
    assert.doesNotMatch(result.message, /11 秒/);
    assert.ok(elapsed < 12000, `apply exceeded deadline: ${elapsed}ms`);
    assert.equal(result.snapshot.current, null);
    const clicks = await page.evaluate(
      () => host.triggerEvents + host.clicks.filter((entry) => entry.action !== 'open').length,
    );
    await page.waitForTimeout(1700);
    assert.equal(
      await page.evaluate(
        () => host.triggerEvents + host.clicks.filter((entry) => entry.action !== 'open').length,
      ),
      clicks,
    );
  });
  await check(
    'input targeting works in existing and empty chats without sampling model telemetry',
    async (page) => {
      const target = () =>
        page.evaluate(() => {
          const input = window.__palbooModelControl.inputTarget();
          return {
            editor: input?.composer?.matches('.ProseMirror'),
            trigger: input?.trigger?.isConnected,
            token: Boolean(input?.token),
            sampledSelection: Boolean(input && 'selection' in input),
          };
        });
      const expected = { editor: true, trigger: true, token: true, sampledSelection: false };
      assert.deepEqual(await target(), expected);
      await newChat(page);
      assert.deepEqual(await target(), expected);
      assert.equal((await snapshot(page)).current, null);
      assert.equal(await page.evaluate(() => host.triggerEvents), 0);
    },
  );
  await check(
    'modern Fast icon changes invalidate the cached writable configuration',
    async (page) => {
      assert.equal((await snapshot(page, true)).current.speed, 'standard');
      await page.evaluate(() => {
        window.__palbooModelControl
          .inputTarget()
          .trigger.insertAdjacentHTML(
            'afterbegin',
            '<svg class="ModelPickerTriggerInlineModeIcon-test"><path d="M11.9125 21.4125Z"/></svg>',
          );
      });
      assert.equal((await snapshot(page)).current, null);
    },
  );
  console.log(`${count} synthetic host checks passed`);
} finally {
  await browser.close();
}
