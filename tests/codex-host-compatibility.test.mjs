/* [INPUT]: 上游探针契约、合成多输入框 DOM、外部 CLI 模型菜单、多轮对话与新聊天按钮、用量控件和实际适配资源。
 * [OUTPUT]: 快切过滤未就绪候选并保留当前选择、Agent 隔离、缺失/未知/异常协议拒绝、外部 CLI 模型/思考快切、新会话 CLI 切换、来源项目/全局新聊天入口消歧、已锁定会话新建聊天上下文交接切换及官方目录隔离。
 * [POS]: 不调用真实 CodexHost、不写聊天或模型。
 * [PROTOCOL]: 变更时同步 tests/AGENTS.md。 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { records, installModelControlFixture } from './model-control-fixture.mjs';
const source = readFileSync(new URL('../ui/codex/codex-host.js', import.meta.url), 'utf8');
test('usage UI stays hidden after a composer remount, including an already open popover', async (t) => {
  const browser = await chromium.launch({
    executablePath: process.env.PALBOO_CHROME_BIN || undefined,
  });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent(`
    <div data-codexhost-usage-control style="display:inline-flex"><button>CH</button></div>
    <div id="codexhost-composer-fixture-1-usage-popover" role="dialog" popover>TPS</div>
    <button data-codexhost-agent-control>Agent</button><button data-codexhost-credits-control>Credits</button>
    <button data-composer-navigation-target="context">Context</button>
    <div id="native-usage-popover" role="dialog" popover="manual">Native usage</div>`);
  await page
    .locator('[popover]')
    .evaluateAll((nodes) => nodes.forEach((node) => node.showPopover()));
  const style = await page.addStyleTag({
    path: new URL('../ui/codex/codex-host.css', import.meta.url).pathname,
  });
  const usage = page.locator('[data-codexhost-usage-control]');
  assert.equal(await usage.isVisible(), false);
  assert.equal(
    await page.locator('#codexhost-composer-fixture-1-usage-popover').isVisible(),
    false,
  );
  for (const selector of [
    '[data-codexhost-agent-control]',
    '[data-codexhost-credits-control]',
    '[data-composer-navigation-target]',
    '#native-usage-popover',
  ])
    assert.equal(await page.locator(selector).isVisible(), true);
  await usage.evaluate((node) => node.replaceWith(node.cloneNode(true)));
  assert.equal(await usage.isVisible(), false);
  await style.evaluate((node) => node.remove());
  assert.equal(await usage.isVisible(), true);
});
test('CLI handoff chooses Codex entries without opening the ChatGPT new-chat action', async (t) => {
  const browser = await chromium.launch({
    executablePath: process.env.PALBOO_CHROME_BIN || undefined,
    headless: true,
  });
  const cases = [
    {
      name: 'Chinese ChatGPT entry is excluded in favor of Codex Recents',
      sidebar:
        '<button id="global">新聊天</button><section data-app-action-sidebar-section data-app-action-sidebar-section-heading="Recents"><button id="recent" aria-label="新聊天"></button></section>',
      expected: 'recent',
    },
    {
      name: 'English ChatGPT entry is excluded in favor of Codex Recents',
      sidebar:
        '<button id="global">New chat</button><section data-app-action-sidebar-section data-app-action-sidebar-section-heading="Recents"><button id="recent" aria-label="New chat"></button></section>',
      expected: 'recent',
    },
    {
      name: 'host-prefixed source row takes precedence over another selected project',
      sidebar:
        '<button id="global">新聊天</button><section><button id="wrong" aria-label="在 其他项目 中开始新聊天"></button><div data-app-action-sidebar-thread-row data-app-action-sidebar-thread-selected="true" data-app-action-sidebar-thread-id="local:other-chat"></div></section><section><button id="project" aria-label="在 来源项目 中开始新聊天"></button><div data-app-action-sidebar-thread-row data-app-action-sidebar-thread-host-id="local" data-app-action-sidebar-thread-id="local:source-chat"></div></section>',
      expected: 'project',
    },
    {
      name: 'missing source row never borrows another selected project',
      sidebar:
        '<button id="global">新聊天</button><section><button id="wrong" aria-label="在 其他项目 中开始新聊天"></button><div data-app-action-sidebar-thread-row data-app-action-sidebar-thread-selected="true" data-app-action-sidebar-thread-id="local:other-chat"></div></section><section data-app-action-sidebar-section data-app-action-sidebar-section-heading="Recents"><button id="recent">新聊天</button></section>',
      expected: 'recent',
    },
    {
      name: 'recent source row never borrows a neighboring project action',
      sidebar:
        '<button id="global">新聊天</button><div><section data-app-action-sidebar-section><button id="wrong" aria-label="在 其他项目 中开始新聊天"></button></section><section data-app-action-sidebar-section data-app-action-sidebar-section-heading="Recents"><button id="recent">新聊天</button><div data-app-action-sidebar-thread-row data-app-action-sidebar-thread-id="source-chat"></div></section></div>',
      expected: 'recent',
    },
    {
      name: 'combined host without a Codex entry never opens ChatGPT',
      sidebar:
        '<button id="global">新聊天</button><section data-app-action-sidebar-section data-app-action-sidebar-section-heading="Projects"></section>',
      expected: null,
    },
    {
      name: 'explicit Codex section action precedes inert Recents and ChatGPT actions',
      sidebar:
        '<button id="global">新聊天</button><section data-app-action-sidebar-section><button id="task" aria-label="在 项目之外 中创建新聊天"></button></section><section data-app-action-sidebar-section data-app-action-sidebar-section-heading="Recents"><button id="recent">新聊天</button></section>',
      expected: 'task',
    },
    {
      name: 'generic new-chat test id does not turn ChatGPT into a Codex action',
      sidebar:
        '<button id="global" data-testid="new-chat">新聊天</button><section data-app-action-sidebar-section><button id="task" aria-label="在 项目之外 中创建新聊天"></button></section>',
      expected: 'task',
    },
    {
      name: 'ambiguous section creation actions never guess a task group',
      sidebar:
        '<button id="global">新聊天</button><section data-app-action-sidebar-section><button aria-label="在 A 中创建新聊天"></button><button aria-label="在 B 中创建新聊天"></button></section>',
      expected: null,
    },
    {
      name: 'ambiguous Codex entries never fall back to ChatGPT',
      sidebar:
        '<button id="global">新聊天</button><section data-app-action-sidebar-section data-app-action-sidebar-section-heading="Recents"><button>新聊天</button><button>新聊天</button></section>',
      expected: null,
    },
    {
      name: 'hidden duplicate sidebar is ignored',
      sidebar:
        '<button id="global">新聊天</button><button hidden>新聊天</button><section hidden><button aria-label="在 来源项目 中开始新聊天"></button><div data-app-action-sidebar-thread-row data-app-action-sidebar-thread-id="source-chat"></div></section>',
      expected: 'global',
    },
    {
      name: 'legacy single navigation entry remains supported',
      sidebar: '<nav><button id="legacy">New thread</button></nav>',
      expected: 'legacy',
    },
    {
      name: 'ambiguous global entries are refused',
      sidebar: '<button id="global">新聊天</button><button id="duplicate">新聊天</button>',
      expected: null,
    },
    {
      name: 'ambiguous explicit entries are refused',
      sidebar:
        '<button id="global">新聊天</button><button data-codexhost-new-thread>新聊天</button><button data-codexhost-new-thread>新聊天</button>',
      expected: null,
    },
  ];
  try {
    for (const scenario of cases) {
      await t.test(scenario.name, async () => {
        const page = await browser.newPage();
        try {
          await page.setContent(`
            <style>[data-app-action-sidebar-thread-row]{min-height:20px}</style>
            <aside class="app-shell-left-panel">${scenario.sidebar}</aside>
            <section data-conversation-id="source-chat">
              <textarea id="source">原草稿</textarea>
              <div data-codexhost-agent-control="source"></div>
            </section>
            <div id="source-agent-menu">
              <button role="menuitemradio" data-agent="codex">Codex</button>
              <button role="menuitemradio" data-agent="antigravity">Antigravity CLI</button>
            </div>`);
          await page.addScriptTag({ content: source });
          await page.evaluate(() => {
            const selection = { composerId: 'source', agent: 'codex', phase: 'locked' };
            window.__handoffClicks = [];
            window.__codexhostRendererBindingProbeV1 = {
              status: () => ({
                version: 2,
                selections: [selection],
                enabledAgents: ['codex', 'antigravity'],
                availability: { codex: 'ready', antigravity: 'ready' },
              }),
            };
            document.querySelectorAll('aside button').forEach((button) => {
              button.onclick = () => {
                window.__handoffClicks.push(button.id);
                selection.phase = 'draft';
                document.getElementById('source').value = '';
              };
            });
            document.querySelector('[data-agent="antigravity"]').onclick = () => {
              selection.agent = 'antigravity';
            };
          });
          const result = await page.evaluate(async () => {
            try {
              const switched = await window.__palbooHostCompatibility.selectAgent(
                document.getElementById('source'),
                'antigravity',
                undefined,
                {
                  sourceTargetId: 'source-chat',
                  sourceDraft: '原草稿',
                  handoffPrompt: '交接内容，等待用户发送',
                },
              );
              return { agent: switched.agent.current };
            } catch (error) {
              return { error: error.message };
            }
          });
          assert.deepEqual(
            await page.evaluate(() => window.__handoffClicks),
            scenario.expected ? [scenario.expected] : [],
          );
          if (scenario.expected) {
            assert.deepEqual(result, { agent: 'antigravity' });
            assert.equal(await page.locator('#source').inputValue(), '交接内容，等待用户发送');
          } else {
            assert.match(result.error, /未找到宿主新聊天入口/);
            assert.equal(await page.locator('#source').inputValue(), '原草稿');
          }
        } finally {
          await page.close();
        }
      });
    }
  } finally {
    await browser.close();
  }
});

test('Agent capability never borrows hidden controls from another composer or ChatGPT', async () => {
  const browser = await chromium.launch({
    executablePath: process.env.PALBOO_CHROME_BIN || undefined,
    headless: true,
  });
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <div>
        <form data-codex-composer-root><textarea id="current"></textarea></form>
        <form data-codex-composer-root hidden><textarea></textarea><div data-codexhost-agent-control="old"></div></form>
        <form data-chatgpt-composer><textarea id="chatgpt"></textarea></form>
      </div>`);
    await page.addScriptTag({ content: source });
    await page.evaluate(() => {
      window.__codexhostRendererBindingProbeV1 = {
        status: () => ({
          version: 2,
          selections: [{ composerId: 'old', agent: 'antigravity', phase: 'locked' }],
        }),
      };
    });
    const states = await page.evaluate(() =>
      ['current', 'chatgpt'].map((id) =>
        window.__palbooHostCompatibility.capability(document.getElementById(id)),
      ),
    );
    assert.equal(states[0].agent, null);
    assert.match(states[0].message, /输入框尚未就绪/);
    assert.equal(states[1].agent, null);
    assert.match(states[1].message, /ChatGPT.*切回 Codex/);
  } finally {
    await browser.close();
  }
});

test('CodexHost adapter keeps Agent capability scoped to each composer', async () => {
  const browser = await chromium.launch({
    executablePath: process.env.PALBOO_CHROME_BIN || undefined,
    headless: true,
  });
  try {
    const page = await browser.newPage();
    await page.setContent(
      '<section><textarea id="a"></textarea><button data-codexhost-agent-control="a"><i data-agent="codex"></i></button></section><section><textarea id="b"></textarea><button data-codexhost-agent-control="b"><i data-agent="claude"></i></button></section>',
    );
    await page.addScriptTag({ content: source });
    const check = (id) =>
      page.evaluate(
        (id) => window.__palbooHostCompatibility.capability(document.getElementById(id)),
        id,
      );
    assert.equal((await check('a')).officialModel, false);
    assert.equal((await check('b')).officialModel, false);
    await page.evaluate(() => {
      window.__codexhostRendererBindingProbeV1 = {
        status: () => ({
          version: 2,
          selections: [
            { composerId: 'a', agent: 'codex', phase: 'draft' },
            { composerId: 'b', agent: 'claude', phase: 'locked' },
          ],
        }),
      };
    });
    assert.equal((await check('a')).officialModel, true);
    assert.equal((await check('b')).officialModel, false);
    await page.evaluate(() => {
      window.__codexhostRendererBindingProbeV1 = { status: () => ({ version: 3, selections: [] }) };
    });
    assert.equal((await check('a')).officialModel, false);
    await page.evaluate(() => {
      window.__codexhostRendererBindingProbeV1 = {
        status: () => {
          throw new Error('unavailable');
        },
      };
    });
    assert.equal((await check('a')).officialModel, false);
    await page.evaluate(() => {
      window.__codexhostRendererBindingProbeV1 = { status: () => ({ version: 2, selections: {} }) };
    });
    assert.equal((await check('a')).officialModel, false);
    // An unmounted composer must not inherit an ordinary-Codex fallback from another Agent.
    await page.evaluate(() => {
      delete window.__codexhostRendererBindingProbeV1;
      document.querySelector('[data-codexhost-agent-control="a"]').remove();
    });
    assert.equal((await check('a')).officialModel, false);
    await page.evaluate(() => {
      document.querySelector('[data-codexhost-agent-control="b"]').remove();
    });
    assert.equal((await check('a')).officialModel, true);
  } finally {
    await browser.close();
  }
});

test('identical duplicate bindings use the current composer menu and reject conflicting bindings', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <form data-codex-composer-root hidden><textarea>old draft</textarea>
        <div data-codexhost-agent-control="same"><div id="same-agent-menu" role="menu">
          <button type="button" data-agent="codex" role="menuitemradio">Wrong Codex</button>
          <button type="button" data-agent="grok" role="menuitemradio">Wrong Grok</button>
        </div></div>
      </form>
      <form data-codex-composer-root><textarea id="current">keep draft</textarea>
        <div data-codexhost-agent-control="same"><div id="same-agent-menu" role="menu">
          <button type="button" data-agent="codex" role="menuitemradio">Current Codex</button>
          <button type="button" data-agent="grok" role="menuitemradio">Current Grok</button>
        </div></div>
      </form>`);
    await page.addScriptTag({ content: source });
    await page.evaluate(() => {
      window.bindings = [
        { composerId: 'same', agent: 'codex', phase: 'draft' },
        { composerId: 'other', agent: 'grok', phase: 'locked' },
        { composerId: 'same', agent: 'codex', phase: 'draft' },
      ];
      window.clicks = [];
      window.__codexhostRendererBindingProbeV1 = {
        status: () => ({
          version: 2,
          selections: window.bindings,
          enabledAgents: ['codex', 'grok'],
          availability: { grok: 'ready' },
        }),
      };
      document.querySelectorAll('button[data-agent]').forEach((button) => {
        button.onclick = () => {
          window.clicks.push(button.closest('[hidden]') ? 'old' : 'current');
          window.bindings
            .filter((item) => item.composerId === 'same')
            .forEach((item) => (item.agent = button.dataset.agent));
        };
      });
    });
    const capability = () =>
      page.evaluate(() =>
        window.__palbooHostCompatibility.capability(document.getElementById('current')),
      );
    const initial = await capability();
    assert.equal(initial.officialModel, true);
    assert.equal(initial.agent.options[0].label, 'Current Codex');
    for (const conflicting of [
      { agent: 'grok', phase: 'draft' },
      { agent: 'codex', phase: 'locked' },
      { agent: '', phase: 'draft' },
    ]) {
      await page.evaluate((value) => Object.assign(window.bindings[2], value), conflicting);
      assert.equal((await capability()).agent, null);
      assert.match(
        await page.evaluate(async () => {
          try {
            await window.__palbooHostCompatibility.selectAgent(
              document.getElementById('current'),
              'codex',
            );
            return '';
          } catch (error) {
            return error.message;
          }
        }),
        /无法确认/,
      );
    }
    await page.evaluate(() =>
      window.bindings
        .filter((item) => item.composerId === 'same')
        .forEach((item) => Object.assign(item, { agent: 'grok', phase: 'draft' })),
    );
    assert.equal((await capability()).agent.current, 'grok');
    assert.equal(
      await page.evaluate(
        async () =>
          (
            await window.__palbooHostCompatibility.selectAgent(
              document.getElementById('current'),
              'codex',
            )
          ).agent.current,
      ),
      'codex',
    );
    assert.deepEqual(await page.evaluate(() => window.clicks), ['current']);
    assert.equal(await page.locator('#current').inputValue(), 'keep draft');
    await page.evaluate(() => {
      const form = document.getElementById('current').parentElement;
      form.append(form.querySelector('[data-codexhost-agent-control]').cloneNode(true));
    });
    assert.equal(
      (await capability()).agent,
      null,
      'duplicate controls in the current input remain ambiguous',
    );
  } finally {
    await browser.close();
  }
});

test('CLI quick switch lists ready Agents and the current selection without install candidates', async () => {
  const browser = await chromium.launch({
    executablePath: process.env.PALBOO_CHROME_BIN || undefined,
    headless: true,
  });
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <section><textarea id="composer"></textarea>
        <div data-codexhost-agent-control="composer"></div>
      </section>
      <div id="composer-agent-menu" role="menu">
        <button role="menuitemradio" data-agent="codex">Codex</button>
        <button role="menuitemradio" data-agent="opencode" disabled>OpenCode</button>
        <button role="menuitemradio" data-agent="missing" disabled>Not installed</button>
        <button role="menuitemradio" data-agent="unavailable" disabled>Unavailable</button>
        <button role="menuitemradio" data-agent="checking" disabled>Checking</button>
        <button role="menuitemradio" data-agent="failed" disabled>Failed</button>
        <button role="menuitemradio" data-agent="claude">Claude Code</button>
      </div>`);
    await page.addScriptTag({ content: source });
    await page.evaluate(() => {
      window.agentStatus = {
        version: 2,
        enabledAgents: [
          'codex',
          'opencode',
          'missing',
          'unavailable',
          'checking',
          'failed',
          'claude',
        ],
        availability: {
          opencode: 'ready',
          missing: 'notInstalled',
          unavailable: 'unavailable',
          checking: 'checking',
          failed: 'error',
          claude: 'ready',
        },
        selections: [{ composerId: 'composer', agent: 'codex', phase: 'draft' }],
      };
      window.__codexhostRendererBindingProbeV1 = { status: () => window.agentStatus };
    });
    const read = () =>
      page.evaluate(
        () =>
          window.__palbooHostCompatibility.capability(document.getElementById('composer')).agent,
      );
    const initial = await read();
    assert.deepEqual(
      initial.options.map((option) => option.id),
      ['codex', 'opencode', 'claude'],
    );
    // Temporary button disabling is separate from whether an Agent exists in the list.
    assert.equal(initial.options.find((option) => option.id === 'opencode').available, false);
    await page.evaluate(() => {
      window.agentStatus.selections[0].phase = 'locked';
      document.querySelectorAll('[data-agent]').forEach((button) => {
        button.disabled = true;
      });
    });
    const locked = await read();
    assert.deepEqual(
      locked.options.map((option) => option.id),
      ['codex', 'opencode', 'claude'],
    );
    assert.ok(locked.options.every((option) => option.available));
    await page.evaluate(() => {
      window.agentStatus.availability.missing = 'ready';
      window.agentStatus.selections[0].agent = 'failed';
    });
    const updated = await read();
    assert.deepEqual(
      updated.options.map((option) => option.id),
      ['codex', 'opencode', 'missing', 'failed', 'claude'],
    );
    assert.equal(updated.current, 'failed');
    assert.equal(updated.options.find((option) => option.id === 'failed').available, false);
    // Probe-only fallback uses the same filter while the menu is remounting.
    await page.evaluate(() => document.getElementById('composer-agent-menu').remove());
    assert.deepEqual(
      (await read()).options.map((option) => option.id),
      updated.options.map((option) => option.id),
    );
    await page.evaluate(() => {
      window.agentStatus.selections[0].agent = 'codex';
      for (const id of window.agentStatus.enabledAgents)
        window.agentStatus.availability[id] = 'notInstalled';
    });
    assert.deepEqual(
      (await read()).options.map((option) => option.id),
      ['codex'],
    );
  } finally {
    await browser.close();
  }
});

test('official model adapter refuses external Agent without touching its menus', async () => {
  const browser = await chromium.launch({
    executablePath: process.env.PALBOO_CHROME_BIN || undefined,
    headless: true,
  });
  try {
    const page = await browser.newPage();
    await page.route('http://model-host.test/**', (route) =>
      route.fulfill({ body: '<!doctype html><body></body>', contentType: 'text/html' }),
    );
    await page.goto('http://model-host.test/c/chat-a');
    await page.evaluate(installModelControlFixture, { records, options: {} });
    await page.addScriptTag({ content: source });
    await page.addScriptTag({
      content: readFileSync(new URL('../ui/codex/model.js', import.meta.url), 'utf8'),
    });
    await page.evaluate(() => {
      capability();
      const control = document.createElement('button');
      control.setAttribute('data-codexhost-agent-control', 'external');
      control.innerHTML = '<i data-agent="claude"></i>';
      document.querySelector('.ProseMirror').parentElement.append(control);
      window.__codexhostRendererBindingProbeV1 = {
        status: () => ({
          version: 2,
          selections: [{ composerId: 'external', agent: 'claude', phase: 'locked' }],
        }),
      };
    });
    const waitingForExternal = await page.evaluate(() =>
      window.__palbooModelControl.snapshot(false),
    );
    assert.equal(waitingForExternal.agent.current, 'claude');
    assert.deepEqual(waitingForExternal.models, [], 'never display the cached Codex catalog');
    assert.equal(waitingForExternal.current, null);
    const value = await page.evaluate(() => window.__palbooModelControl.snapshot(true));
    assert.equal(value.status, 'unavailable');
    assert.match(value.message, /claude/);
    const result = await page.evaluate(
      (state) =>
        window.__palbooModelControl.apply({
          target: state.target,
          expectedRevision: state.revision,
          selection: { model: 'beta', reasoning: 'high', speed: 'standard' },
        }),
      value,
    );
    assert.equal(result.status, 'failed');
    assert.equal(result.snapshot.status, 'unavailable');
    assert.match(result.message, /claude/);
    assert.equal(await page.evaluate(() => host.triggerEvents), 0);
    // A visible Codex label alone cannot authorize writes while the upstream API is absent.
    await page.evaluate(() => {
      delete window.__codexhostRendererBindingProbeV1;
      document.querySelector('[data-agent]').setAttribute('data-agent', 'codex');
    });
    const unavailable = await page.evaluate(() => window.__palbooModelControl.snapshot(true));
    const refused = await page.evaluate(
      (state) =>
        window.__palbooModelControl.apply({
          target: state.target,
          expectedRevision: state.revision,
          selection: { model: 'beta', reasoning: 'high', speed: 'standard' },
        }),
      unavailable,
    );
    assert.equal(refused.status, 'failed');
    assert.match(refused.message, /状态接口尚未就绪/);
    assert.equal(await page.evaluate(() => host.triggerEvents), 0);
  } finally {
    await browser.close();
  }
});

test('external CLI model picker and draft CLI switcher work through CodexHost DOM', async (t) => {
  const browser = await chromium.launch({
    executablePath: process.env.PALBOO_CHROME_BIN || undefined,
    headless: true,
  });
  try {
    const page = await browser.newPage();
    await page.route('http://model-host.test/**', (route) =>
      route.fulfill({ body: '<!doctype html><body></body>', contentType: 'text/html' }),
    );
    await page.goto('http://model-host.test/c/chat-a');
    await page.evaluate(installModelControlFixture, { records, options: {} });
    await page.addScriptTag({ content: source });
    await page.addScriptTag({
      content: readFileSync(new URL('../ui/codex/model.js', import.meta.url), 'utf8'),
    });
    await page.evaluate(() => {
      capability();
      const composer = document.querySelector('.ProseMirror');
      const container = composer.parentElement;
      const officialTrigger = container.querySelector('#trigger');
      const state = {
        agent: 'antigravity',
        phase: 'draft',
        composerId: 'ext-1',
        model: 'gemini-3-1-pro',
        thinking: 'high',
        models: [
          {
            ref: { id: 'gemini-3-1-pro' },
            label: 'Gemini 3.1 Pro',
            supportedThinkingOptionIds: ['low', 'high'],
          },
          {
            ref: { id: 'gemini-2-5-flash' },
            label: 'Gemini 2.5 Flash',
            supportedThinkingOptionIds: ['off'],
          },
        ],
      };

      const agentControl = document.createElement('div');
      agentControl.setAttribute('data-codexhost-agent-control', 'ext-1');
      agentControl.innerHTML =
        '<button type="button" aria-haspopup="menu" aria-controls="ext-1-agent-menu"><span class="codexhost-agent-picker__label">Antigravity</span></button>';
      container.append(agentControl);

      const agentMenu = document.createElement('div');
      agentMenu.id = 'ext-1-agent-menu';
      agentMenu.setAttribute('role', 'menu');
      agentMenu.innerHTML = [
        '<button type="button" role="menuitemradio" data-agent="codex"><span class="codexhost-agent-picker__item-label">Codex</span></button>',
        '<button type="button" role="menuitemradio" data-agent="antigravity"><span class="codexhost-agent-picker__item-label">Antigravity</span></button>',
      ].join('');
      document.body.append(agentMenu);

      const modelControl = document.createElement('div');
      modelControl.setAttribute('data-codexhost-model-control', 'ext-1');
      modelControl.innerHTML =
        '<button type="button" aria-haspopup="menu" aria-controls="ext-1-model-menu" aria-busy="false">Gemini 3.1 Pro</button>';
      container.append(modelControl);

      const modelMenu = document.createElement('div');
      modelMenu.id = 'ext-1-model-menu';
      modelMenu.setAttribute('role', 'menu');
      document.body.append(modelMenu);

      const modelSubmenu = document.createElement('div');
      modelSubmenu.id = 'ext-1-model-submenu';
      modelSubmenu.setAttribute('role', 'menu');
      document.body.append(modelSubmenu);

      function syncExternalDom() {
        const isExternal = state.agent !== 'codex';
        if (officialTrigger) officialTrigger.hidden = isExternal;
        modelControl.hidden = !isExternal;
        modelControl.style.display = isExternal ? 'inline-flex' : 'none';
        const selected = state.models.find((m) => m.ref.id === state.model) || state.models[0];
        const thinkingOptions = (selected?.supportedThinkingOptionIds || []).map((id) => ({
          id,
          label: id,
        }));
        // CodexHost 0.23.0 scopes ACP thinking capabilities to the selected model.
        const models = state.models.map(({ supportedThinkingOptionIds, ...model }) =>
          state.phase !== 'locked' || model.ref.id === state.model
            ? { ...model, supportedThinkingOptionIds }
            : model,
        );
        modelControl.setAttribute(
          'data-catalog-signature',
          JSON.stringify({
            models,
            thinkingOptions,
            showThinkingSection: thinkingOptions.some((t) => t.id !== 'off'),
            modelLabel: selected?.label || '',
          }),
        );
        modelSubmenu.innerHTML = state.models
          .map(
            (m) =>
              `<button type="button" role="menuitemradio" data-model-id="${m.ref.id}" aria-checked="${
                m.ref.id === state.model ? 'true' : 'false'
              }"><span class="codexhost-model-picker__item-main">${m.label}</span></button>`,
          )
          .join('');
        modelMenu.innerHTML = thinkingOptions
          .map(
            (t) =>
              `<button type="button" role="menuitemradio" data-thinking-option-id="${t.id}" aria-checked="${
                t.id === state.thinking ? 'true' : 'false'
              }">${t.label}</button>`,
          )
          .join('');
        modelSubmenu.querySelectorAll('button[data-model-id]').forEach((btn) => {
          btn.onclick = () => {
            state.model = btn.getAttribute('data-model-id');
            const m = state.models.find((item) => item.ref.id === state.model);
            if (state.phase === 'locked' && state.model === 'gemini-4-neon') {
              state.thinking = 'medium';
            } else if (!m?.supportedThinkingOptionIds?.includes(state.thinking)) {
              state.thinking = m?.supportedThinkingOptionIds?.[0] || 'off';
            }
            syncExternalDom();
          };
        });
        modelMenu.querySelectorAll('button[data-thinking-option-id]').forEach((btn) => {
          btn.onclick = () => {
            state.thinking = btn.getAttribute('data-thinking-option-id');
            syncExternalDom();
          };
        });
      }

      agentMenu.querySelectorAll('button[data-agent]').forEach((btn) => {
        btn.onclick = () => {
          if (state.phase === 'locked') return;
          state.agent = btn.getAttribute('data-agent');
          syncExternalDom();
        };
      });

      window.__extState = state;
      window.__syncExternalDom = syncExternalDom;
      window.__codexhostRendererBindingProbeV1 = {
        status: () => ({
          version: 2,
          enabledAgents: ['codex', 'antigravity'],
          availability: { codex: 'ready', antigravity: 'ready' },
          selections: [
            { composerId: state.composerId, agent: state.agent, phase: state.phase },
            { composerId: 'unrelated-draft', agent: 'codex', phase: 'draft' },
          ],
        }),
      };
      syncExternalDom();
    });

    const initial = await page.evaluate(() => window.__palbooModelControl.snapshot(false));
    assert.equal(initial.status, 'ready');
    assert.equal(initial.agent.current, 'antigravity');
    assert.equal(initial.agent.locked, false);
    assert.deepEqual(
      initial.models.map((m) => ({ id: m.id, reasoning: m.reasoning })),
      [
        { id: 'gemini-3-1-pro', reasoning: ['low', 'high'] },
        { id: 'gemini-2-5-flash', reasoning: [] },
      ],
    );
    assert.deepEqual(initial.current, {
      model: 'gemini-3-1-pro',
      reasoning: 'high',
      speed: 'standard',
    });

    // Official Codex catalog remains isolated for /settings/models even while on external CLI.
    const officialCatalog = await page.evaluate(() => window.__palbooModelControl.codexCatalog());
    assert.deepEqual(
      officialCatalog.models.map((m) => m.id),
      ['alpha', 'beta'],
    );

    // Switch thinking level on external CLI model.
    const switchedThinking = await page.evaluate(
      (s) =>
        window.__palbooModelControl.apply({
          target: s.target,
          expectedRevision: s.revision,
          selection: { model: 'gemini-3-1-pro', reasoning: 'low', speed: 'standard' },
        }),
      initial,
    );
    assert.equal(switchedThinking.status, 'success');
    assert.deepEqual(switchedThinking.snapshot.current, {
      model: 'gemini-3-1-pro',
      reasoning: 'low',
      speed: 'standard',
    });

    // Switch to an external CLI model without adjustable thinking levels (reasoning: '').
    const switchedFlash = await page.evaluate(
      (s) =>
        window.__palbooModelControl.apply({
          target: s.target,
          expectedRevision: s.revision,
          selection: { model: 'gemini-2-5-flash', reasoning: '', speed: 'standard' },
        }),
      switchedThinking.snapshot,
    );
    assert.equal(switchedFlash.status, 'success');
    assert.deepEqual(switchedFlash.snapshot.current, {
      model: 'gemini-2-5-flash',
      reasoning: '',
      speed: 'standard',
    });

    // Switch CLI from antigravity -> codex in a draft conversation.
    const switchedToCodex = await page.evaluate(
      (s) =>
        window.__palbooModelControl.apply({
          target: s.target,
          expectedRevision: s.revision,
          agent: 'codex',
        }),
      switchedFlash.snapshot,
    );
    assert.equal(switchedToCodex.status, 'success');
    assert.equal(switchedToCodex.snapshot.agent.current, 'codex');
    assert.deepEqual(
      switchedToCodex.snapshot.models.map((m) => m.id),
      ['alpha', 'beta'],
    );

    // Switch CLI back from codex -> antigravity, then lock the conversation and verify CLI switch is refused.
    const switchedBack = await page.evaluate(
      (s) =>
        window.__palbooModelControl.apply({
          target: s.target,
          expectedRevision: s.revision,
          agent: 'antigravity',
          selection: { model: 'gemini-3-1-pro', reasoning: 'high', speed: 'standard' },
        }),
      switchedToCodex.snapshot,
    );
    assert.equal(switchedBack.status, 'success');
    assert.equal(switchedBack.snapshot.agent.current, 'antigravity');
    assert.deepEqual(switchedBack.snapshot.current, {
      model: 'gemini-3-1-pro',
      reasoning: 'high',
      speed: 'standard',
    });

    await page.evaluate(() => {
      window.__extState.phase = 'locked';
      document.querySelectorAll('#ext-1-agent-menu button').forEach((btn) => {
        btn.disabled = true;
      });
      const scroll = document.querySelector('.thread-scroll-container');
      if (scroll) {
        const turn = document.createElement('div');
        turn.setAttribute('data-content-search-turn-key', 'turn-1');
        turn.innerHTML = [
          '<div class="flex flex-col items-end gap-2"><h4 class="sr-only" data-conversation-role="user"><span>你说：</span><span aria-hidden="true">You</span></h4><p>为什么外部 CLI 不能快切？ 19:50</p></div>',
          '<div class="group flex min-w-0 flex-col"><h4 class="sr-only" data-conversation-role="assistant"><span>ChatGPT 说：</span><span aria-hidden="true">ChatGPT</span></h4><p>需要读取 data-codexhost-model-control 菜单。</p></div>',
        ].join('');
        scroll.append(turn);
      }
      const composer = document.querySelector('.ProseMirror');
      composer.innerHTML = '<p>请继续完成方案 B</p>';
      const newChatBtn = document.createElement('button');
      newChatBtn.type = 'button';
      newChatBtn.setAttribute('data-codexhost-new-thread', '');
      newChatBtn.textContent = '新聊天';
      newChatBtn.onclick = () => {
        window.__newChatClicked = (window.__newChatClicked || 0) + 1;
        window.__extState.phase = 'draft';
        // The host can reuse both the editor and its binding in an embedded draft.
        composer.parentElement.classList.add('messaging-root', 'messaging-embedded');
        composer.setAttribute('data-codex-composer', 'true');
        const menu = document.getElementById('ext-1-agent-menu');
        menu.querySelectorAll('button').forEach((btn) => {
          btn.disabled = false;
        });
        window.__extState.agent = 'codex';
        window.__syncExternalDom();
        composer.innerHTML = '<p>目标聊天原草稿</p>';
      };
      document.body.append(newChatBtn);
    });
    await t.test('locked Gemini model publishes thinking levels after selection', async () => {
      await page.evaluate(() => {
        window.__extState.models.push({
          ref: { id: 'gemini-4-neon' },
          label: 'Gemini 4 Neon',
          supportedThinkingOptionIds: ['low', 'medium', 'high', 'xhigh'],
        });
        window.__syncExternalDom();
      });
      const applyThinking = (s, reasoning) =>
        page.evaluate(
          ({ snapshot, reasoning }) =>
            window.__palbooModelControl.apply({
              target: snapshot.target,
              expectedRevision: snapshot.revision,
              selection: { model: 'gemini-4-neon', reasoning, speed: 'standard' },
            }),
          { snapshot: s, reasoning },
        );
      const before = await page.evaluate(() => window.__palbooModelControl.snapshot(false));
      assert.deepEqual(before.models.find(({ id }) => id === 'gemini-4-neon').reasoning, []);
      const unsupported = await applyThinking(before, 'xhigh');
      assert.equal(unsupported.status, 'failed');
      assert.deepEqual(unsupported.snapshot.current, before.current);

      const switched = await applyThinking(before, '');
      assert.deepEqual(switched.snapshot.current, {
        model: 'gemini-4-neon',
        reasoning: 'medium',
        speed: 'standard',
      });
      assert.equal(switched.status, 'success', switched.message);
      assert.deepEqual(
        switched.snapshot.models.find(({ id }) => id === 'gemini-4-neon').reasoning,
        ['low', 'medium', 'high', 'xhigh'],
      );
      assert.deepEqual(
        switched.snapshot.models.find(({ id }) => id === 'gemini-3-1-pro').reasoning,
        [],
      );
      const unknown = await page.evaluate(() => {
        window.__extState.thinking = '';
        window.__syncExternalDom();
        const model = document.querySelector('[data-model-id="gemini-4-neon"]');
        model.onclick = () => {
          window.__unexpectedModelSelection = true;
        };
        return window.__palbooModelControl.snapshot(false);
      });
      assert.equal(unknown.status, 'waiting');
      assert.equal(unknown.current, null);
      const explicit = await applyThinking(unknown, 'xhigh');
      assert.equal(explicit.status, 'success', explicit.message);
      assert.equal(explicit.snapshot.current.reasoning, 'xhigh');
      assert.equal(await page.evaluate(() => !!window.__unexpectedModelSelection), false);
    });

    const lockedSnap = await page.evaluate(() => window.__palbooModelControl.snapshot(false));
    assert.equal(lockedSnap.agent.locked, true);
    assert.equal(lockedSnap.agent.options.find((option) => option.id === 'codex').available, true);
    const lockedSwitch = await page.evaluate(
      (s) =>
        window.__palbooModelControl.apply({
          target: s.target,
          expectedRevision: s.revision,
          agent: 'codex',
        }),
      lockedSnap,
    );
    assert.equal(lockedSwitch.status, 'failed');
    assert.match(lockedSwitch.message, /锁定/);

    // Prepare handoff extracts full turns and unsent draft from locked chat.
    const handoffData = await page.evaluate(
      (s) =>
        window.__palbooModelControl.prepareHandoff({
          target: s.target,
          expectedRevision: s.revision,
          agent: 'codex',
        }),
      lockedSnap,
    );
    assert.equal(handoffData.locked, true);
    assert.equal(handoffData.sourceAgent, 'Antigravity');
    assert.equal(handoffData.draft, '请继续完成方案 B');
    assert.deepEqual(handoffData.turns, [
      {
        user: '为什么外部 CLI 不能快切？',
        assistant: '需要读取 data-codexhost-model-control 菜单。',
      },
    ]);

    await page.evaluate(() => {
      const unrelated = document.createElement('aside');
      unrelated.innerHTML =
        '<textarea id="unrelated-draft">保留另一条草稿</textarea><div data-codexhost-agent-control="unrelated-draft"></div>';
      document.body.prepend(unrelated);
    });
    const staleDraft = await page.evaluate(
      (s) =>
        window.__palbooModelControl.apply({
          target: s.target,
          expectedRevision: s.revision,
          agent: 'codex',
          sourceDraft: '过期草稿',
          handoffPrompt: '不得填入',
        }),
      lockedSnap,
    );
    assert.equal(staleDraft.status, 'failed');
    assert.match(staleDraft.message, /草稿已变化/);
    assert.equal(await page.evaluate(() => window.__newChatClicked || 0), 0);

    const cancelled = await page.evaluate(async () => {
      const button = document.querySelector('[data-codexhost-new-thread]');
      const open = button.onclick;
      button.onclick = () => {};
      const controller = new AbortController();
      const cancel = setTimeout(() => controller.abort('测试取消'), 100);
      try {
        await window.__palbooHostCompatibility.selectAgent(
          document.querySelector('.ProseMirror'),
          'codex',
          controller.signal,
          { sourceDraft: '请继续完成方案 B', handoffPrompt: '不得填入' },
        );
        return '';
      } catch (error) {
        return error.message;
      } finally {
        clearTimeout(cancel);
        button.onclick = open;
      }
    });
    assert.match(cancelled, /测试取消/);
    assert.equal(await page.locator('#unrelated-draft').inputValue(), '保留另一条草稿');

    // Mid-conversation CLI switch with handoffPrompt opens a new chat, switches CLI, and fills composer.
    const handoffSwitch = await page.evaluate(
      (s) =>
        window.__palbooModelControl.apply({
          target: s.target,
          expectedRevision: s.revision,
          agent: 'codex',
          selection: { model: 'beta', reasoning: 'high', speed: 'standard' },
          sourceDraft: '请继续完成方案 B',
          handoffPrompt:
            '[上下文交接] 前序会话完整记录：`/tmp/handoff.md`\n\n当前待处理输入：\n请继续完成方案 B',
        }),
      lockedSnap,
    );
    assert.equal(handoffSwitch.status, 'success');
    assert.equal(handoffSwitch.snapshot.agent.current, 'codex');
    assert.equal(handoffSwitch.snapshot.agent.locked, false);
    assert.deepEqual(handoffSwitch.snapshot.current, {
      model: 'beta',
      reasoning: 'high',
      speed: 'standard',
    });
    assert.equal(await page.evaluate(() => window.__newChatClicked), 1);
    const composerAfter = await page.evaluate(
      () => document.querySelector('.ProseMirror').textContent,
    );
    assert.ok(composerAfter.startsWith('目标聊天原草稿'));
    assert.match(composerAfter, /\/tmp\/handoff\.md/);
    assert.match(composerAfter, /请继续完成方案 B/);
    assert.equal(await page.locator('#unrelated-draft').inputValue(), '保留另一条草稿');

    await page.clock.install({ time: 0 });
    await page.clock.pauseAt(60_000);
    const delayedSelections = [
      { step: 'model', name: 'external model selection waits for a cold Host resume' },
      {
        step: 'thinking',
        name: 'model control apply waits for a delayed thinking selection',
        viaApply: true,
      },
      { step: 'thinking', name: 'external selection can be cancelled during resume', cancel: 6000 },
    ];
    for (const { step, name, cancel, viaApply } of delayedSelections) {
      await t.test(name, async () => {
        const delay = 30_500;
        const selection = {
          model: 'gemini-4-neon',
          reasoning: step === 'model' ? '' : 'xhigh',
          speed: 'standard',
        };
        const before = await page.evaluate(
          async ({ step, delay, selection, cancel, viaApply }) => {
            const state = window.__extState;
            state.agent = 'antigravity';
            state.phase = 'locked';
            state.model = step === 'model' ? 'gemini-3-1-pro' : selection.model;
            state.thinking = 'high';
            window.__syncExternalDom();

            const control = document.querySelector('[data-codexhost-model-control]');
            const trigger = control.querySelector('button');
            const option = document.querySelector(
              step === 'model'
                ? `[data-model-id="${selection.model}"]`
                : `[data-thinking-option-id="${selection.reasoning}"]`,
            );
            const click = option.onclick;
            const stats = { clicks: 0, busyCatalogReads: 0 };
            const getAttribute = control.getAttribute;
            control.getAttribute = function (name) {
              if (name === 'data-catalog-signature' && trigger.getAttribute('aria-busy') === 'true')
                stats.busyCatalogReads++;
              return getAttribute.call(this, name);
            };
            option.onclick = () => {
              stats.clicks++;
              trigger.setAttribute('aria-busy', 'true');
              setTimeout(() => {
                click.call(option);
                trigger.setAttribute('aria-busy', 'false');
              }, delay);
            };
            const controller = new AbortController();
            if (cancel) setTimeout(() => controller.abort('测试取消'), cancel);
            window.__delayedExternalStats = stats;
            const modelControl = window.__palbooModelControl;
            const before = viaApply ? await modelControl.snapshot(false) : null;
            const action = before
              ? modelControl.apply({
                  target: before.target,
                  expectedRevision: before.revision,
                  selection,
                })
              : window.__palbooHostCompatibility.selectExternal(
                  document.querySelector('.ProseMirror'),
                  selection,
                  controller.signal,
                );
            window.__delayedExternalResult = action
              .catch((error) => ({ error: error.message }))
              .finally(() => {
                delete control.getAttribute;
              });
            return before;
          },
          { step, delay, selection, cancel, viaApply },
        );
        if (viaApply) {
          assert.equal(before.status, 'ready');
          assert.equal(before.target.id, 'chat-a');
          assert.ok(before.revision);
          assert.deepEqual(before.current, { ...selection, reasoning: 'high' });
        }
        assert.equal(await page.evaluate(() => window.__delayedExternalStats.clicks), 1);
        await page.clock.runFor((cancel ?? delay) + 150);
        const result = await page.evaluate(() => window.__delayedExternalResult);
        if (viaApply) {
          assert.equal(result.status, 'success', result.message);
          assert.deepEqual(result.snapshot.target, before.target);
          assert.deepEqual(result.snapshot.current, selection);
        } else if (cancel) {
          assert.equal(result.error, '测试取消');
        } else {
          assert.deepEqual(result.current, { ...selection, reasoning: 'medium' });
        }
        assert.deepEqual(await page.evaluate(() => window.__delayedExternalStats), {
          clicks: 1,
          busyCatalogReads: 0,
        });
      });
    }
  } finally {
    await browser.close();
  }
});
