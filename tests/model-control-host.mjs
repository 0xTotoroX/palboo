/*
 * [INPUT]: native model.js, the ordinary Chat picker and isolated Playwright Chromium fixtures.
 * [OUTPUT]: target/config/capability/cancellation/lifecycle behavior checks; no live model calls.
 * [POS]: Explicit node tests/model-control-host.mjs entry point. Exercises the shipped DOM adapters.
 * [PROTOCOL]: Parent task owns integration/maps. Fixtures contain no real chats or credentials.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';
import {
  records,
  installModelControlFixture,
  installWebModelMenu,
} from './model-control-fixture.mjs';

const source = readFileSync(new URL('../ui/codex/model.js', import.meta.url), 'utf8');

const browser = await chromium.launch({
  executablePath: process.env.PALBOO_CHROME_BIN || process.env.CHROME_PATH || undefined,
  headless: true,
});
// Browser clocks and init scripts outlive navigation. Retire those tabs after the case.
const retire = new WeakSet();
async function installClock(page) {
  retire.add(page);
  await page.clock.install();
}
async function fixture(page, options = {}, origin = new URL(page.url()).origin) {
  if (options.early) {
    retire.add(page);
    await page.addInitScript({ content: source });
  }
  await page.goto(origin + '/c/chat-a');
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
function combinations(dimensions) {
  let rows = [{}];
  for (const [key, values] of Object.entries(dimensions))
    rows = rows.flatMap((row) => values.map((value) => ({ ...row, [key]: value })));
  return rows;
}
const cases = [];
function check(name, test, options) {
  cases.push({ name, test, options, index: cases.length });
}
async function runCases(queue) {
  let page;
  try {
    for (const { name, test, options, index } of queue) {
      if (!page) {
        page = await browser.newPage({ locale: 'zh-CN' });
        await page.route('http://*.model-host.test/**', (route) =>
          route.fulfill({ body: '<!doctype html><body></body>', contentType: 'text/html' }),
        );
      }
      // Each case gets a fresh document and origin, even when the renderer stays warm.
      await fixture(page, options, `http://case-${index}.model-host.test`);
      try {
        await test(page);
        assert.deepEqual(await page.evaluate(() => host.unexpected), []);
      } catch (error) {
        throw new Error(name, { cause: error });
      }
      console.log(`ok ${++count} - ${name}`);
      if (retire.has(page)) {
        await page.close();
        page = null;
      }
    }
  } finally {
    await page?.close();
  }
}
try {
  check(
    'the committed Codex picker provides current capabilities without legacy IPC',
    async (page) => {
      await page.evaluate(() => {
        host.rejectCatalog = true;
        host.pickerRecords = host.records.slice();
        const trigger = document.querySelector('button[aria-haspopup="menu"]');
        const root = { stateNode: {} };
        root.stateNode.current = root;
        const owner = {
          return: root,
          memoizedProps: {
            get models() {
              return host.pickerRecords;
            },
            get model() {
              return host.configs['chat-a'].model;
            },
            get reasoningEffort() {
              return host.configs['chat-a'].reasoning;
            },
            selectedServiceTier: null,
            serviceTierOptions: [{ value: null, iconKind: null }],
            powerSelections: [],
            onSelectModel: () => {
              throw Error('Host operation must use the menu');
            },
            onCommitPower: () => {
              throw Error('Host operation must use the menu');
            },
          },
        };
        root.child = owner;
        trigger.__reactFiber$fixture = owner.child = { return: owner, memoizedProps: {} };
      });
      const before = await snapshot(page);
      assert.equal(before.status, 'ready');
      assert.deepEqual(
        before.models.map((model) => model.id),
        ['alpha', 'beta'],
      );
      assert.equal(
        (await page.evaluate(() => window.__palbooModelControl.codexCatalog())).models.length,
        2,
      );
      assert.equal(await page.evaluate(() => host.catalogRequests.length), 0);

      const changed = await apply(page, targetBeta);
      assert.equal(changed.status, 'success', JSON.stringify(changed.diagnostic));
      assert.deepEqual(changed.snapshot.current, targetBeta);

      const stale = await page.evaluate(async (selection) => {
        const api = window.__palbooModelControl;
        const { target, revision } = await api.snapshot(false);
        const clicks = host.clicks.length;
        host.pickerRecords = host.records.slice(1);
        const result = await api.apply({ target, expectedRevision: revision, selection });
        return { result, extraClicks: host.clicks.length - clicks };
      }, targetBeta);
      assert.equal(stale.result.status, 'failed');
      assert.equal(stale.extraClicks, 0);
      assert.deepEqual(
        stale.result.snapshot.models.map((model) => model.id),
        ['beta'],
      );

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
      await page.evaluate(() => {
        host.pickerRecords = host.records.slice();
      });
      assert.equal((await snapshot(page)).models.length, 2);
    },
    { noCapabilities: true, bridge: true },
  );
  check('Chat confirms the requested model key after reopening a same-label menu', async (page) => {
    const adapter = readFileSync(
      new URL('../ui/codex/chat-model-picker.js', import.meta.url),
      'utf8',
    );
    await page.evaluate(async (source) => {
      window.chatAdapter = await import('data:text/javascript,' + encodeURIComponent(source));
    }, adapter);
    const identities = {
      sharedLabel: [false, true],
      order: [
        ['a', 'b'],
        ['b', 'a'],
      ],
      key: ['a', 'b'],
    };
    const inputs = [
      ...combinations({
        ...identities,
        redraw: ['reopen', 'reverse'],
        evidence: [
          'requested',
          'other',
          'both',
          'trigger alone',
          'unknown trigger',
          'accessible trigger',
          'conflicting trigger',
          'requested with stale trigger',
          'renamed',
          'rekeyed',
          'duplicate',
        ],
      }),
      ...combinations({
        ...identities,
        redraw: ['in place'],
        evidence: ['requested', 'both', 'renamed', 'duplicate'],
      }),
      ...combinations({ ...identities, evidence: ['cancelled'] }),
      ...combinations({
        ...identities,
        inspect: [true],
        initial: ['none', 'requested', 'both', 'duplicate'],
      }),
      ...combinations({
        ...identities,
        inspect: [false],
        initial: ['requested', 'both', 'duplicate'],
      }),
    ];
    assert.equal(inputs.length, 272);
    for (const input of inputs) {
      await page.evaluate(installWebModelMenu, input);
      const row = await page.evaluate(async () => {
        const { chatModelTarget, readChatModels } = window.chatAdapter;
        let selected, error;
        try {
          const entries = await readChatModels(
            chatModelTarget(),
            [],
            webMenu.choice,
            () => webMenu.current,
          );
          selected = entries.filter((e) => e.selected).map((e) => e.key);
        } catch (e) {
          error = e.message;
        }
        return {
          selected,
          error,
          writes: webMenu.writes,
          opens: webMenu.opens,
          closed: !document.getElementById('picker'),
          draft: document.querySelector('textarea').value,
        };
      });
      const note = JSON.stringify({ ...input, ...row });
      const firstMenuOnly = input.initial !== undefined;
      if (input.initial === 'duplicate' || input.initial === 'both')
        assert.match(row.error || '', /无法读取 ChatGPT 的模型菜单/, note);
      else if (input.initial === 'none') assert.deepEqual(row.selected, [], note);
      else if (
        input.initial === 'requested' ||
        input.evidence === 'requested' ||
        input.evidence === 'requested with stale trigger' ||
        (['trigger alone', 'accessible trigger'].includes(input.evidence) && !input.sharedLabel)
      )
        assert.deepEqual(row.selected, [input.key], note);
      else assert.match(row.error || '', /模型切换结果尚未确认/, note);
      assert.deepEqual(row.writes, firstMenuOnly ? [] : [input.key], note);
      const reopens =
        !firstMenuOnly && input.evidence !== 'cancelled' && input.redraw !== 'in place';
      assert.equal(row.opens, reopens ? 2 : 1, note);
      assert.equal(row.closed, true, note);
      assert.equal(row.draft, 'Temporary draft', note);
    }
  });
  check(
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
  check(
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
  check(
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
    check(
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
    check(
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
  check(
    "a saved sibling, cleared draft and replacement cannot accept each other's writes",
    async (page) => {
      const results = await page.evaluate(async (selection) => {
        const adapter = window.__palbooModelControl;
        const pane = document.querySelector('section');
        const form = pane.querySelector('form');
        const editor = form.querySelector('.ProseMirror');
        history.replaceState(null, '', '/fixture');
        pane.removeAttribute('data-thread-id');
        pane.querySelector('.thread-scroll-container').remove();
        const results = [];
        for (const tag of ['main', 'div']) {
          for (const boundary of ['pip', 'thread-pane']) {
            pane.classList.toggle('thread-pane', boundary === 'thread-pane');
            if (boundary === 'pip') pane.dataset.pipAnchorHost = 'codex-main-thread';
            else delete pane.dataset.pipAnchorHost;
            for (const card of [
              null,
              'data-question-transcript',
              'data-codex-composer-request',
              'data-codex-composer-request-navigation',
            ]) {
              const aux = document.createElement('div');
              if (card) {
                aux.setAttribute(card, '');
                aux.innerHTML =
                  '<div contenteditable="true" class="ProseMirror" data-above-composer-conversation-id="foreign">Temporary answer</div>';
                form.prepend(aux);
              }
              const transcript = document.createElement(tag);
              transcript.className = 'thread-scroll-container';
              transcript.dataset.threadId = 'chat-a';
              transcript.textContent = 'Saved conversation';
              form.before(transcript);
              const saved = await adapter.snapshot(false);
              transcript.remove();
              const draft = await adapter.snapshot(false);
              const applyFrom = (s) =>
                adapter.apply({ target: s.target, expectedRevision: s.revision, selection });
              const staleSaved = await applyFrom(saved);
              transcript.dataset.threadId = 'chat-b';
              form.before(transcript);
              const replaced = await adapter.snapshot(false);
              const staleDraft = await applyFrom(draft);
              const duplicate = transcript.cloneNode(true);
              transcript.after(duplicate);
              results.push({
                tag,
                boundary,
                card,
                saved: saved.target.id,
                draft: draft.target.id,
                replaced: replaced.target.id,
                staleSaved: staleSaved.status,
                staleDraft: staleDraft.status,
                ambiguous: adapter.inputTarget() === null,
                editor: editor.innerText,
                answer: aux.textContent,
                clicks: host.clicks.length,
              });
              transcript.remove();
              duplicate.remove();
              aux.remove();
            }
          }
        }
        return results;
      }, targetBeta);
      for (const row of results) {
        const note = JSON.stringify(row);
        assert.equal(row.saved, 'chat-a', note);
        assert.match(row.draft, /^draft:/, note);
        assert.equal(row.replaced, 'chat-b', note);
        assert.equal(row.staleSaved, 'failed', note);
        assert.equal(row.staleDraft, 'failed', note);
        assert.equal(row.ambiguous, true, note);
        assert.equal(row.editor, 'Draft chat-a', note);
        assert.equal(row.answer, row.card ? 'Temporary answer' : '', note);
        assert.equal(row.clicks, 0, note);
      }
      assert.equal(results.length, 16);
    },
  );
  check(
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
  for (const refresh of [true, false]) {
    check(
      refresh
        ? 'unsent new chat supports full model switching without a persisted chat ID'
        : 'unsent new chat accepts the first selection before an explicit refresh',
      async (page) => {
        await newChat(page);
        const before = await snapshot(page);
        assert.match(before.target.id, /^draft:/);
        assert.equal(before.status, 'waiting');
        assert.equal(await page.evaluate(() => host.clicks.length), 0);
        await page.evaluate(() => {
          window.submits = 0;
          document.querySelector('form').addEventListener('submit', (e) => {
            e.preventDefault();
            window.submits++;
          });
        });
        if (refresh) assert.equal((await snapshot(page, true)).status, 'ready');
        const result = await apply(page, targetBeta);
        assert.equal(result.status, 'success', result.message);
        assert.deepEqual(result.snapshot.current, targetBeta);
        assert.equal(result.snapshot.target.id, before.target.id);
        assert.deepEqual(await page.evaluate(() => host.configs['chat-a']), targetBeta);
        assert.equal(await page.locator('.ProseMirror').innerText(), 'Draft chat-a');
        assert.equal(await page.evaluate(() => window.submits), 0);
        assert.equal(await page.locator('[role="menu"]').count(), 0);
      },
      { modern: true, openPlaceholder: true, speedFlyout: true },
    );
  }
  for (const kind of ['editor-only', 'dots-root-only']) {
    check(`single official marker supports ${kind} input and model switching`, async (page) => {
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
    });
  }
  check(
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
  check('new chat acquiring a saved identity aborts the pending menu operation', async (page) => {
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
  });
  check(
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
  check(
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
  check(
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
  check(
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
  check(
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
  check(
    'Persistent and High presets chain the returned revision across delayed picker and label updates',
    async (page) => {
      await page.evaluate(() => {
        const trigger = document.querySelector('form button');
        const config = host.configs['chat-a'];
        config.model = host.records[1].model;
        config.reasoning = 'high';
        trigger.textContent = host.records[1].displayName + ' high';
        trigger.dataset.selectedReasoningEffort = 'high';
        const root = { stateNode: {} };
        root.stateNode.current = root;
        const props = {
          models: host.records,
          model: config.model,
          reasoningEffort: 'high',
          selectedServiceTier: null,
          serviceTierOptions: [{ value: null, iconKind: null }],
          powerSelections: ['high', 'max', 'persistent'].map((reasoningEffort) => ({
            model: config.model,
            reasoningEffort,
          })),
          onSelectModel() {},
          onCommitPower() {},
        };
        trigger.__reactFiber$test = root.child = { return: root, memoizedProps: props };
        let timer;
        new MutationObserver(() => {
          // 模拟进入持续时短暂缺档，退出时先读到上一档。
          if (config.reasoning === 'persistent' && !host.holdPicker)
            props.reasoningEffort = undefined;
          clearTimeout(timer);
          timer = setTimeout(() => {
            if (!host.holdPicker) props.reasoningEffort = config.reasoning;
            trigger.title = host.records[1].displayName + ' · ' + config.reasoning;
          }, 20);
        }).observe(trigger, {
          attributes: true,
          attributeFilter: ['data-selected-reasoning-effort'],
        });
      });
      let state = await snapshot(page);
      for (let i = 0; i < 16; i++) {
        const selection = { ...targetBeta, reasoning: i % 2 ? 'high' : 'persistent' };
        const result = await page.evaluate(
          async ({ state, selection }) => {
            const trigger = document.querySelector('form button');
            trigger.title = 'Model ' + host.configs['chat-a'].reasoning;
            return window.__palbooModelControl.apply({
              target: state.target,
              expectedRevision: state.revision,
              selection,
            });
          },
          { state, selection },
        );
        assert.equal(result.status, 'success', JSON.stringify(result.diagnostic));
        assert.deepEqual(result.snapshot.current, selection);
        state = result.snapshot;
      }
      const toggles = () =>
        page.evaluate(() => host.clicks.filter((c) => c.action === 'persistent').length);
      assert.equal(await toggles(), 16);
      await page.evaluate(() => {
        host.holdPicker = true;
      });
      const unconfirmed = await apply(page, { ...targetBeta, reasoning: 'persistent' });
      assert.equal(unconfirmed.status, 'partial');
      assert.equal(await toggles(), 17, 'no replay when the committed picker never catches up');
    },
    { modern: true, persistent: 'redraw' },
  );
  for (const persistent of ['redraw', 'close', 'delayed']) {
    check(
      `Persistent beside a regular track switches both ways through menu ${persistent}`,
      async (page) => {
        const mode = { ...targetBeta, reasoning: 'persistent' };
        for (const selection of [
          mode,
          mode,
          targetBeta,
          { ...targetBeta, reasoning: 'max' },
          mode,
        ]) {
          const result = await apply(page, selection);
          assert.equal(result.status, 'success', JSON.stringify(result.diagnostic));
          assert.deepEqual(result.snapshot.current, selection);
          assert.equal(await page.locator('[role="menu"]').count(), 0);
        }
        assert.equal(
          await page.evaluate(() => host.clicks.filter((e) => e.action === 'persistent').length),
          3,
        );
      },
      { modern: true, persistent, persistentLabel: persistent === 'close' ? '持续' : 'Persistent' },
    );
  }
  check(
    'only a matching active Persistent selection can restore the official level',
    async (page) => {
      const mode = { ...targetBeta, reasoning: 'persistent' };
      const exit = { exitPersistent: true };
      assert.equal((await apply(page, mode, exit)).status, 'failed');
      assert.equal(await page.evaluate(() => host.triggerEvents), 0);
      assert.equal((await apply(page, mode)).status, 'success');
      const restored = await apply(page, mode, exit);
      assert.equal(restored.status, 'success');
      assert.deepEqual(restored.snapshot.current, { ...targetBeta, reasoning: 'max' });
      assert.equal((await apply(page, mode, exit)).status, 'failed');
      assert.equal(
        await page.evaluate(() => host.clicks.filter((e) => e.action === 'persistent').length),
        2,
      );
    },
    { modern: true, persistent: 'close' },
  );
  for (const persistent of ['disabled', 'duplicate', 'mixed', 'ignored']) {
    check(
      `Persistent ${persistent} never silently succeeds or retries a toggle`,
      async (page) => {
        const result = await apply(page, { ...targetBeta, reasoning: 'persistent' });
        assert.equal(result.status, 'partial');
        assert.deepEqual(result.snapshot.current, { ...targetBeta, reasoning: 'max' });
        assert.equal(
          await page.evaluate(() => host.clicks.filter((e) => e.action === 'persistent').length),
          persistent === 'ignored' ? 1 : 0,
        );
        assert.equal(await page.locator('[role="menu"]').count(), 0);
      },
      { modern: true, persistent },
    );
  }
  for (const evidence of ['unrelated', 'duplicate', 'invalid']) {
    check(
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
  for (const fastLabel of ['快速', 'Fast']) {
    check(
      'two-tier Astra uses the checkbox around its speed glyph (' + fastLabel + ')',
      async (page) => {
        for (const speed of ['fast', 'standard']) {
          const desired = { model: 'alpha', reasoning: 'low', speed };
          const result = await apply(page, desired);
          assert.equal(result.status, 'success', result.message);
          assert.deepEqual(result.snapshot.current, desired);
        }
        assert.deepEqual(await page.evaluate(() => host.changes.map((c) => c.speed)), [
          'fast',
          'standard',
        ]);
      },
      {
        modern: true,
        semanticFastCheckbox: true,
        nestedFastMarker: true,
        fastLabel,
        standardLabel: fastLabel,
      },
    );
  }
  for (const fastLabel of ['启用快速模式', 'Enable fast mode']) {
    check(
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
    check(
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
    check(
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
    check(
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
  check(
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
  check(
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
  for (const closeMode of ['deadline crossing', 'hidden animation']) {
    const options =
      closeMode === 'hidden animation'
        ? { closingMenuMs: 5000, invisibleClosingMenu: true }
        : { closeAcrossWaitDeadline: true };
    check(
      `completed menu exit permits verified readback (${closeMode})`,
      async (page) => {
        const state = await snapshot(page, true);
        assert.equal(state.status, 'ready', state.message);
        assert.deepEqual(state.current, { model: 'alpha', reasoning: 'low', speed: 'standard' });
        assert.equal(await page.evaluate(() => host.changes.length), 0);
        if (closeMode === 'deadline crossing') {
          assert.equal(await page.locator('[data-fixture-menu]').count(), 0);
        } else {
          const running = await page
            .locator('[data-fixture-menu][data-state="closed"]')
            .evaluateAll((menus) =>
              menus.some((menu) =>
                menu.getAnimations().some((animation) => animation.playState === 'running'),
              ),
            );
          assert.ok(running, 'closed hidden menu still has an active animation');
        }
      },
      { modern: true, ...options },
    );
  }
  check(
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
  check(
    'unknown maximum-power checkbox never substitutes for Fast state',
    async (page) => {
      const result = await snapshot(page, true);
      assert.equal(result.current, null);
      assert.equal(result.status, 'unavailable');
      assert.equal(await page.evaluate(() => host.changes.length), 0);
    },
    { modern: true, semanticFastCheckbox: true, fastLabel: 'Enable maximum power' },
  );
  check(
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
  check(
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
  check(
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
  check(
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
    check(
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
    check(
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
  check(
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
  check(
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
  check(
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
  check(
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
  check(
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
  check(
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
  check(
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
  check(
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
  check('foreign open menu is preserved and never closes or mutates another chat', async (page) => {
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
  });
  check(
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
  check(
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
  check(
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
  check(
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
  for (const modern of [false, true]) {
    check(
      `official ${modern ? 'modern' : 'legacy'} picker negotiates only advertised complete presets`,
      async (page) => {
        const counters = () =>
          page.evaluate(() => [host.triggerEvents, host.clicks.length, host.changes.length]);
        for (const selection of [
          { ...targetBeta, speed: 'fast' },
          { ...targetBeta, reasoning: 'ultra' },
          { model: 'alpha', speed: 'standard' },
          { ...targetBeta, model: 'missing' },
        ])
          assert.equal((await apply(page, selection)).status, 'failed');
        assert.equal((await apply(page, targetBeta, { agent: 'retired-agent' })).status, 'failed');
        assert.deepEqual(await counters(), [0, 0, 0]);

        // Independently declare the two official records' capabilities; do not derive expectations from snapshot.
        const supported = { alpha: ['low', 'high'], beta: ['medium', 'high'] };
        const selections = combinations({
          model: ['alpha', 'beta'],
          reasoning: ['low', 'medium', 'high', 'ultra'],
          speed: ['standard', 'fast'],
        });
        for (const selection of selections) {
          const before = await counters();
          const result = await apply(page, selection);
          const note = JSON.stringify({ modern, selection, message: result.message });
          if (
            !supported[selection.model].includes(selection.reasoning) ||
            (selection.model === 'beta' && selection.speed === 'fast')
          ) {
            assert.equal(result.status, 'failed', note);
            assert.deepEqual(await counters(), before, note);
          } else {
            assert.equal(result.status, 'success', note);
            assert.deepEqual(result.snapshot.current, selection, note);
            assert.deepEqual(await page.evaluate(() => host.configs['chat-a']), selection, note);
          }
          assert.equal(await page.locator('[data-fixture-menu]').count(), 0, note);
        }
        assert.equal(selections.length, 16);
      },
      { modern, openPlaceholder: modern, speedFlyout: modern },
    );
  }
  check(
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

      // 从 B 导航回 A。标题栏模型按钮和一条历史菜单就足以复现切页前的逐行几何读取。
      await page.evaluate(() => {
        const [a, b] = document.querySelectorAll('section');
        a.hidden = true;
        for (const pane of [a, b])
          pane.querySelector('header').append(pane.querySelector('form button'));
        history.replaceState(null, '', '/c/chat-b');
        const rowMenu = document.createElement('button');
        rowMenu.setAttribute('aria-haspopup', 'menu');
        b.querySelector('.thread-scroll-container').append(rowMenu);
        const rect = rowMenu.getBoundingClientRect.bind(rowMenu);
        let reads = 0;
        rowMenu.getBoundingClientRect = () => {
          reads++;
          return rect();
        };

        const nav = document.createElement('button');
        nav.textContent = 'Switch to chat A';
        document.body.prepend(nav);
        host.navigationReads = {};
        const resetReads = () => {
          reads = 0;
        };
        const recordReads = (event) => {
          host.navigationReads[event.type] = reads;
        };
        for (const type of ['pointerdown', 'focusin']) {
          window.addEventListener(type, resetReads, { capture: true, once: true });
          nav.addEventListener(type, recordReads, { once: true });
        }
        nav.onclick = () => {
          b.hidden = true;
          a.hidden = false;
          history.replaceState(null, '', '/c/chat-a');
        };
      });
      await page.getByRole('button', { name: 'Switch to chat A' }).click();
      assert.deepEqual(await page.evaluate(() => host.navigationReads), {
        pointerdown: 0,
        focusin: 0,
      });
      assert.equal(
        await page
          .locator('[data-thread-id="chat-a"] header button')
          .evaluate((button) => window.__palbooModelControl.inputTarget()?.trigger === button),
        true,
      );
    },
    { two: true },
  );
  check('foreground chat wins; unknown foreground modal refuses', async (page) => {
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
  check(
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
  check('composer replacement while opening submenu aborts before selection', async (page) => {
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
  });
  check('delayed official commit is awaited before reasoning and full readback', async (page) => {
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
  });
  check(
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
  check(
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
  check(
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
  check(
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
  check(
    'catalog reads share a request, validate host and identity, and publish complete paginated results',
    async (page) => {
      for (let i = 0; i < 10; i++) await snapshot(page);
      assert.equal(await page.evaluate(() => host.catalogRequests.length), 1);
      await page.evaluate(() => {
        const request = host.catalogRequests[0];
        const id = request.id;
        // A bridge can echo its outgoing request on the observed DOM channel.
        sendHostEvent({ type: 'mcp-request', hostId: 'local', request });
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
  check(
    'catalog timeout is bounded and throttled; explicit refresh retries without waiting for the cooldown',
    async (page) => {
      await installClock(page);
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
  check(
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
  check(
    'model catalog retry and reply ages use elapsed time across system clock changes',
    async (page) => {
      const results = await page.evaluate(async () => {
        const reset = () =>
          window.dispatchEvent(
            new MessageEvent('message', { data: { type: 'codex-app-server-connection-changed' } }),
          );
        let elapsed = 1000;
        let wall = Date.UTC(2026, 0, 1);
        Object.defineProperty(performance, 'now', { value: () => elapsed });
        Date.now = () => wall;
        const read = () => window.__palbooModelControl.snapshot(false);
        const rows = [];
        for (const correction of [-86_400_000, -1, 0, 1, 86_400_000]) {
          for (const gap of [0, 29_999, 30_000, 30_001, 59_999, 60_000, 60_001]) {
            reset();
            await read();
            const count = host.catalogRequests.length;
            catalogResponse(host.catalogRequests.at(-1).id, { data: [] });
            const id = 'observed-' + rows.length;
            const message = { type: 'mcp-request', request: { id, method: 'model/list' } };
            window.dispatchEvent(new CustomEvent('codex-message-from-view', { detail: message }));
            if (host.unexpected.pop() !== message) throw Error('Missing fixture catalog request');
            elapsed += gap;
            wall += gap + correction;
            await read();
            const retried = host.catalogRequests.length - count;
            catalogResponse(id, { data: host.records });
            const received = (await read()).models.length;
            rows.push({ correction, gap, retried, received });
          }
        }
        reset();
        return rows;
      });
      for (const row of results) {
        assert.equal(row.retried, Number(row.gap >= 30_000), JSON.stringify(row));
        assert.equal(row.received, row.gap <= 60_000 ? records.length : 0, JSON.stringify(row));
      }
    },
    { noCapabilities: true, bridge: true, manualCatalog: true },
  );
  check(
    'catalog failures retry on later reads and cancellation/disposal abandon only owned requests',
    async (page) => {
      await installClock(page);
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
  check(
    'partial catalog loops are discarded and an older bridge read cannot replace newer observed capabilities',
    async (page) => {
      await installClock(page);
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
  check(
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
  check(
    'host catalog pages preserve the previous list until a matching complete chain arrives',
    async (page) => {
      const cases = await page.evaluate(() => {
        let elapsed = 0;
        Object.defineProperty(performance, 'now', { value: () => elapsed });
        const ids = () => document[Symbol.for('palboo.modelCapabilities.v2')].map((r) => r.model);
        const request = (id, cursor, includeHidden = false) =>
          sendHostEvent({
            type: 'mcp-request',
            request: { method: 'model/list', id, params: { cursor, includeHidden } },
          });
        const reset = () =>
          window.dispatchEvent(
            new MessageEvent('message', { data: { type: 'codex-app-server-connection-changed' } }),
          );
        const rows = [];
        for (const reverse of [false, true]) {
          const [first, second] = reverse ? [...host.records].reverse() : host.records;
          for (const finish of [
            'complete',
            'middle',
            'orphan',
            'loop',
            'expired',
            'newer',
            'account',
            'other-scope',
          ]) {
            reset();
            capability('baseline', [{ ...first, model: 'baseline' }]);
            request('first', null);
            catalogResponse('first', { data: [first], nextCursor: 'two' });
            const afterFirst = ids();
            if (finish === 'expired') elapsed += 60001;
            request('second', finish === 'orphan' ? 'unknown' : 'two', finish === 'other-scope');
            if (finish === 'newer') capability('fresh', [{ ...first, model: 'newer' }]);
            if (finish === 'account') reset();
            catalogResponse('second', {
              data: [second],
              nextCursor: finish === 'loop' ? 'two' : finish === 'middle' ? 'three' : null,
            });
            if (finish === 'middle') {
              const middle = ids();
              request('third', 'three');
              catalogResponse('third', { data: [], nextCursor: null });
              rows.push({ finish: 'intermediate', got: middle, expected: ['baseline'] });
            }
            const expected =
              finish === 'complete' || finish === 'middle'
                ? [first.model, second.model]
                : finish === 'newer'
                  ? ['newer']
                  : finish === 'account'
                    ? []
                    : ['baseline'];
            rows.push(
              { finish: 'first', got: afterFirst, expected: ['baseline'] },
              { finish, got: ids(), expected },
            );
          }
        }
        for (const requestOrder of ['older-first', 'newer-first']) {
          for (const sameCursor of [false, true]) {
            reset();
            capability('baseline', [{ ...host.records[0], model: 'baseline' }]);
            request('older', null);
            request('newer', null);
            const roots = requestOrder === 'older-first' ? ['older', 'newer'] : ['newer', 'older'];
            for (const id of roots)
              catalogResponse(id, {
                data: [{ ...host.records[0], model: id }],
                nextCursor: sameCursor ? 'shared' : id + '-tail',
              });
            const cursor = sameCursor ? 'shared' : 'newer-tail';
            request('next', cursor);
            catalogResponse('next', { data: host.records.slice(1) });
            rows.push({
              finish: requestOrder + ' ' + cursor,
              got: ids(),
              expected: sameCursor ? ['baseline'] : ['newer', 'beta'],
            });
          }
        }
        return rows;
      });
      for (const row of cases) assert.deepEqual(row.got, row.expected, row.finish);
    },
  );
  check(
    'an eligible snapshot fills an incomplete observed list without publishing or reloading its partial rows',
    async (page) => {
      await page.evaluate(() => {
        const request = (id, cursor = null) =>
          sendHostEvent({
            type: 'mcp-request',
            request: { id, method: 'model/list', params: { cursor } },
          });
        request('stale');
        request('complete');
        catalogResponse('stale', { data: host.records.slice(0, 1), nextCursor: 'stale-tail' });
        request('tail', 'stale-tail');
        catalogResponse('complete', { data: host.records });
        catalogResponse('tail', { data: host.records.slice(1) });
      });
      assert.deepEqual(
        (await snapshot(page)).models.map((m) => m.id),
        ['alpha', 'beta'],
      );
      assert.equal(
        await page.evaluate(() => host.catalogRequests.length),
        0,
        'a stale continuation cannot schedule a new read after a newer root was accepted',
      );
      await page.evaluate(() => {
        for (const id of ['older-complete', 'partial'])
          sendHostEvent({ type: 'mcp-request', request: { id, method: 'model/list' } });
        catalogResponse('partial', { data: host.records.slice(0, 1), nextCursor: 'more' });
        // This complete but older result must not suppress recovery of the missing page.
        catalogResponse('older-complete', { data: host.records });
      });
      assert.equal(await page.evaluate(() => host.catalogRequests.length), 0);
      for (let i = 0; i < 3; i++)
        assert.deepEqual(
          (await snapshot(page)).models.map((m) => m.id),
          ['alpha', 'beta'],
        );
      assert.equal(await page.evaluate(() => host.catalogRequests.length), 1);
      await page.evaluate(() =>
        catalogResponse(host.catalogRequests[0].id, { data: host.records.slice(1) }),
      );
      assert.deepEqual(
        (await snapshot(page)).models.map((m) => m.id),
        ['beta'],
      );
      assert.equal(await page.evaluate(() => host.catalogRequests.length), 1);
      assert.equal(await page.evaluate(() => host.clicks.length), 0);
    },
    { bridge: true, manualCatalog: true },
  );
  check(
    'observed catalog replies belong to the outstanding local method and request identifier',
    async (page) => {
      const results = await page.evaluate(() => {
        const rows = [];
        const ids = () => document[Symbol.for('palboo.modelCapabilities.v2')].map((r) => r.model);
        for (const id of [1, '1']) {
          for (const op of ['abandon', 'other-method']) {
            for (const hostId of [null, 'local', 'remote']) {
              for (const same of [true, false]) {
                capability('baseline', host.records.slice(0, 1));
                sendHostEvent({ type: 'mcp-request', request: { id, method: 'model/list' } });
                const other = same ? id : id === 1 ? '1' : 1;
                sendHostEvent(
                  op === 'abandon'
                    ? { type: 'mcp-request-abandon', hostId, requestId: other }
                    : {
                        type: 'mcp-request',
                        hostId,
                        request: { id: other, method: 'thread/list' },
                      },
                );
                catalogResponse(id, { data: host.records.slice(1) });
                rows.push({ id, op, hostId, same, ids: ids() });
              }
            }
          }
        }
        return rows;
      });
      for (const row of results) {
        assert.deepEqual(
          row.ids,
          [row.same && row.hostId !== 'remote' ? 'alpha' : 'beta'],
          JSON.stringify(row),
        );
      }
    },
  );
  check(
    'the bounded observed catalog retains the most recent distinct outstanding identifiers',
    async (page) => {
      const results = await page.evaluate(() => {
        const rows = [];
        for (const size of [127, 128]) {
          for (const repeated of [0, 63, size - 1]) {
            for (const extend of [false, true]) {
              const order = Array.from({ length: size }, (_, i) => i);
              order.push(repeated);
              if (extend) order.push(size);
              for (const probe of new Set([0, 1, repeated, size - 1, size])) {
                window.dispatchEvent(
                  new MessageEvent('message', {
                    data: { type: 'codex-app-server-connection-changed' },
                  }),
                );
                for (const id of order)
                  sendHostEvent({ type: 'mcp-request', request: { id, method: 'model/list' } });
                catalogResponse(probe, { data: host.records });
                const present = document[Symbol.for('palboo.modelCapabilities.v2')].length > 0;
                const newest = [...new Set([...order].reverse())].slice(0, 128);
                rows.push({
                  size,
                  repeated,
                  extend,
                  probe,
                  present,
                  expected: newest.includes(probe),
                });
              }
            }
          }
        }
        return rows;
      });
      for (const row of results) assert.equal(row.present, row.expected, JSON.stringify(row));
    },
  );
  check(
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
  check(
    'empty refresh reports timeout and a retry waits for delayed capabilities before readback',
    async (page) => {
      await installClock(page);
      await page.evaluate(() => {
        window.reading = window.__palbooModelControl.snapshot(true);
      });
      await page.waitForFunction(() => host.triggerEvents > 0);
      await page.clock.runFor(3501);
      const empty = await page.evaluate(() => window.reading);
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
  check(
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
  check(
    'poll geometry is independent of reply count; only visible host stop signals count',
    async (page) => {
      const results = await page.evaluate(async () => {
        const thread = document.querySelector('.thread-scroll-container');
        const form = document.querySelector('form');
        // A Palboo-owned stop remains present while the host control hides or finishes streaming.
        form.insertAdjacentHTML(
          'beforeend',
          '<div data-palboo-dock><button aria-label="Stop generating">Stop</button></div>',
        );
        const results = [];
        const reads = { geometry: 0, descendants: 0 };
        let count = 0;
        for (const replies of [0, 1, 16, 160]) {
          while (count < replies) {
            const action = document.createElement('button');
            action.setAttribute('aria-label', 'Copy');
            action.innerHTML = '<svg><path d="M0 0"/></svg>';
            for (const [method, key] of [
              ['getBoundingClientRect', 'geometry'],
              ['querySelectorAll', 'descendants'],
            ]) {
              const original = action[method];
              action[method] = function (...args) {
                reads[key]++;
                return original.apply(this, args);
              };
            }
            thread.append(action);
            count++;
          }
          for (const [signal, html] of [
            ['none', '<span data-is-streaming="false">Streaming</span>'],
            ['label', '<button aria-label="停止生成"></button>'],
            [
              'icon',
              '<button><svg><path d="M0 0 H14.25C14.9404 4.5 15.5 5.05964 15.5 5.75V14.25C15.5 14.9404 Z"/></svg></button>',
            ],
            ['stream', '<span data-is-streaming="true">Streaming</span>'],
          ]) {
            const container = document.createElement('div');
            container.innerHTML = html;
            form.append(container);
            const states = ['host', 'hidden', 'palboo'];
            if (signal === 'stream') states.push('finished');
            for (const owner of states) {
              container.hidden = owner === 'hidden';
              container.toggleAttribute('data-palboo-dock', owner === 'palboo');
              if (owner === 'finished') container.firstElementChild.dataset.isStreaming = 'false';
              reads.geometry = reads.descendants = 0;
              const { generating } = await window.__palbooModelControl.snapshot(false);
              results.push({ replies, signal, owner, generating, ...reads });
            }
            container.remove();
          }
        }
        return results;
      });
      for (const row of results) {
        const note = JSON.stringify(row);
        assert.equal(row.generating, row.signal !== 'none' && row.owner === 'host', note);
        assert.equal(row.geometry, 0, note);
        assert.equal(row.descendants, 0, note);
      }
      assert.equal(results.length, 52);
    },
  );
  check(
    'back-to-back model writes survive generation changes but reject changed controls',
    async (page) => {
      const results = await page.evaluate(async () => {
        const api = window.__palbooModelControl;
        let state = await api.snapshot(true);
        const results = [];
        for (let i = 0; i < 32; i++) {
          document.querySelector('header').dataset.streaming = String(i % 2 === 0);
          const selection = {
            model: i % 2 ? 'alpha' : 'beta',
            reasoning: i % 2 ? 'low' : 'high',
            speed: 'standard',
          };
          const result = await api.apply({
            target: state.target,
            expectedRevision: state.revision,
            selection,
          });
          state = result.snapshot;
          results.push([result.status, state.generating, state.current]);
        }
        return results;
      });
      for (const [i, [status, generating, current]] of results.entries()) {
        assert.equal(status, 'success');
        assert.equal(generating, i % 2 === 0);
        assert.deepEqual(
          current,
          i % 2 ? { model: 'alpha', reasoning: 'low', speed: 'standard' } : targetBeta,
        );
      }
      const before = await snapshot(page);
      const clicks = await page.evaluate(() => {
        document.querySelector('form button').dataset.selectedReasoningEffort = 'high';
        return host.triggerEvents;
      });
      const refused = await apply(page, targetBeta, { expectedRevision: before.revision });
      assert.equal(refused.status, 'failed');
      assert.equal(await page.evaluate(() => host.triggerEvents), clicks);
    },
    { modern: true },
  );
  check(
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
  check(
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
  for (const { stage, interrupt } of combinations({
    stage: ['open', 'model'],
    interrupt: ['cancel', 'dispose'],
  })) {
    check(`${interrupt} at ${stage} revokes all pending menu writes`, async (page) => {
      await installClock(page);
      await page.evaluate((stage) => {
        host.block = stage;
      }, stage);
      const state = await snapshot(page);
      await page.evaluate(
        (command) => {
          window.oldAPI = window.__palbooModelControl;
          window.pending = oldAPI.apply(command);
        },
        { target: state.target, expectedRevision: state.revision, selection: targetBeta },
      );
      await page.waitForFunction(
        (stage) => host.clicks.some((entry) => entry.action === stage),
        stage,
      );
      assert.equal((await snapshot(page)).status, 'busy');
      assert.equal((await apply(page, targetBeta)).status, 'failed');
      await page.evaluate((interrupt) => oldAPI[interrupt](), interrupt);
      assert.equal((await page.evaluate(() => pending)).status, 'failed');
      const clicks = await page.evaluate(() => host.clicks);
      if (stage === 'open') assert.equal(clicks.length, 1);
      if (interrupt === 'dispose') {
        assert.equal(
          await page.evaluate(() => window.dispatchEvent === host.originalDispatch),
          true,
        );
        assert.equal((await page.evaluate(() => oldAPI.snapshot(true))).status, 'unavailable');
      }
      await page.clock.runFor(150);
      assert.deepEqual(await page.evaluate(() => host.clicks), clicks);
      assert.deepEqual(await page.evaluate(() => host.changes), []);
    });
  }
  check(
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
  check('caller mutation after apply cannot alter the validated full preset', async (page) => {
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
  });
  check(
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
  check(
    'reinjection preserves capabilities, resets current and revision, and new documents start empty',
    async (page) => {
      for (const refresh of [false, true]) {
        const before = await snapshot(page, refresh);
        assert.deepEqual(
          before.models.map((m) => m.id),
          ['alpha', 'beta'],
        );
        if (refresh) assert.ok(before.current);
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
        if (!refresh) await page.evaluate(() => capability());
        assert.equal(
          (await apply(page, targetBeta, { expectedRevision: before.revision })).status,
          'failed',
        );
        assert.equal(await page.evaluate(() => host.clicks.length), 0);
        assert.equal(await page.evaluate(() => host.triggerEvents), 0);
        if (refresh) assert.deepEqual((await snapshot(page, true)).current, before.current);
      }
      assert.deepEqual(await page.evaluate(() => host.changes), []);
      await fixture(page, { early: true, noCapabilities: true });
      assert.equal((await snapshot(page)).models.length, 0);
      assert.equal((await snapshot(page)).current, null);
    },
  );
  check('capability change after selection aborts without more menu events', async (page) => {
    await page.evaluate(() => {
      host.onSelect = () => capability('new-capabilities', host.records.slice(1));
    });
    const result = await apply(page, targetBeta);
    assert.equal(result.status, 'partial');
    assert.equal(result.snapshot.current, null);
    assert.match(result.message, /能力/);
    assert.equal((await page.evaluate(() => host.clicks)).at(-1).action, 'select:model:beta');
  });
  for (const commitDelay of [0, 200]) {
    check(
      `switching owner after selection blocks later clicks (commit delay ${commitDelay} ms)`,
      async (page) => {
        await page.evaluate((delay) => {
          host.delay = delay;
          host.onSelect = () => addChat('chat-b').querySelector('.ProseMirror').focus();
        }, commitDelay);
        const result = await apply(page, targetBeta);
        assert.equal(result.status, 'partial');
        assert.equal(result.snapshot.target.id, 'chat-b');
        assert.equal(result.snapshot.current, null);
        const stateOfHost = () =>
          page.evaluate(() => ({ clicks: host.clicks, opens: host.triggerEvents }));
        const before = await stateOfHost();
        assert.equal(before.clicks.at(-1).action, 'select:model:beta');
        if (commitDelay) await page.waitForTimeout(300);
        assert.deepEqual(await stateOfHost(), before);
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
  }
  check('11 second absolute deadline cancels all later adapter clicks', async (page) => {
    await installClock(page);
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
    await page.clock.runFor(1700);
    assert.equal(
      await page.evaluate(
        () => host.triggerEvents + host.clicks.filter((entry) => entry.action !== 'open').length,
      ),
      clicks,
    );
  });
  check(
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
  check('modern Fast icon changes invalidate the cached writable configuration', async (page) => {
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
  });
  const queue = cases.values();
  const workers = await Promise.allSettled(Array.from({ length: 4 }, () => runCases(queue)));
  for (const worker of workers) if (worker.status === 'rejected') throw worker.reason;
  console.log(`${count} synthetic host checks passed`);
} finally {
  await browser.close();
}
