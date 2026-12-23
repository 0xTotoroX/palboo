/* [INPUT]: Actual edge shell, feature mounts and synthetic guarded task/tab transport.
 * [OUTPUT]: Persisted reorder/selection, bilingual draft retention and bounded, opaque board detail checks.
 * [POS]: Browser-only fixtures; no real settings, chats or tasks. [PROTOCOL]: Keep tests/AGENTS.md in sync. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { useFileBrowser } from './file-browser.mjs';
import { readFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';

const getBrowser = useFileBrowser();

const script = (
  await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
import {startEdge} from './ui/surfaces/edge/main';
const initial={edgeTabs:{order:[],selected:''},edgeTabsRevision:1};
window.prefs=JSON.parse(localStorage.getItem('test-tabs')||'null')||initial;
window.fail=false;window.pause=false;window.writes=[];window.messages=[];
window.features=['board','model'].map(id=>({id,placement:'edge',owner:id,open:true,pending:null,reveal:1,view:{},size:[720,600]}));
const task={id:'task',fields:{title:'测试任务',notes:'原备注',priority:0,due:null,column:'todo',completed:false},archived:false,remote:null,conflict:null};
window.tasks={store:{revision:1,boardEnabled:true,syncEnabled:false,bindings:{calendarId:''},tasks:[task],inflight:null},status:'本地看板'};
window.model={revision:1,preferences:{enabled:true,pinned:[],presets:[]},snapshot:{target:{id:'fixture'},revision:'1',status:'ready',message:'',current:{model:'a',reasoning:'high',speed:'standard'},models:[{id:'a',label:'测试模型',reasoning:['high'],fast:false}]}};
window.language='zh-CN';window.theme='native-glass';window.dark=false;window.expanded=true;let size={width:744,height:500};
window.geometry=()=>window.dispatchEvent(new CustomEvent('edge-native',{detail:{expanded,unfold:expanded?1:0,layoutX:20,layoutY:40,layoutWidth:size.width,layoutHeight:size.height,compactWidth:10,compactHeight:80,sceneRevision:1,theme,liquidVariant:'clear',nativeGlassAvailable:true,appearance:{hostTheme:{theme:dark?'dark':'light'}}}}));
window.ipc={postMessage:raw=>{const m=JSON.parse(raw);messages.push(m);if(m.action==='content-size')size={width:Math.min(innerWidth-40,m.width),height:Math.min(innerHeight-80,m.height)};if(m.action==='collapse')expanded=false;if(['expand','focus'].includes(m.action))expanded=true;if(['ready','content-size','expand','collapse','focus'].includes(m.action))geometry();}};
window.request=async input=>{
 if(input.op==='state')return structuredClone({...prefs,features,appearance:{language,themes:{edge:{theme,liquidVariant:'clear'}}}});
 if(input.op==='edge-tabs') {writes.push(input);if(pause)await new Promise(r=>window.finish=r);if(fail)throw Error('模拟保存失败');if(JSON.stringify(input.expected)!==JSON.stringify(prefs.edgeTabs))throw Error('标签冲突');prefs={edgeTabs:input.tabs,edgeTabsRevision:prefs.edgeTabsRevision+1};localStorage.setItem('test-tabs',JSON.stringify(prefs));return structuredClone(prefs);}
 const entry=features.find(e=>e.id===input.id);
 if(input.op==='read'&&!['board','model'].includes(input.id))throw Error('未连接的测试功能');
 if(input.op==='read')return structuredClone({...input.id==='board'?tasks:model,appearance:{language,theme:dark?'dark':'light',surface:{theme,liquidVariant:'clear'}}});
 if(input.op==='save'){entry.view=input.view;return {};}
 if(input.op==='action'&&input.id==='board'){writes.push(input);task.fields=input.data.fields;tasks.store.revision++;return structuredClone(tasks);}
 return {};
};startEdge((input, signal) => window.request(input, signal));
`,
    },
    bundle: true,
    write: false,
    format: 'iife',
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [
      {
        name: 'inline-css',
        setup(b) {
          b.onResolve({ filter: /\.css\?inline$/ }, (a) => ({
            path: resolve(dirname(a.importer), a.path.split('?')[0]),
            namespace: 'inline-css',
          }));
          b.onLoad({ filter: /.*/, namespace: 'inline-css' }, (a) => ({
            contents: readFileSync(a.path, 'utf8'),
            loader: 'text',
          }));
        },
      },
    ],
  })
).outputFiles[0].text;
async function fixture(t, viewport = { width: 1050, height: 920 }, prepare) {
  const browser = await getBrowser();
  const page = await browser.newPage({ viewport });
  t.after(() => page.context().close());
  page.setDefaultTimeout(8000);
  await page.route('http://edge.test/**', (r) =>
    r.fulfill({
      contentType: 'text/html',
      body: '<div id="root"></div><script>' + script + '</script>',
    }),
  );
  await prepare?.(page);
  await page.goto('http://edge.test');
  await page.locator('[data-board-entry=todo]').waitFor();
  return page;
}
const labels = (page) =>
  page
    .locator('#edge-panel > header > nav > button')
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label')));
test('edge tabs drag and keyboard reorder, persist selection, retain drafts and reject failed saves', async (t) => {
  const page = await fixture(t);
  const nav = page.locator('#edge-panel > header > nav');
  await page.locator('.board-list-add').first().click();
  await page.getByRole('textbox', { name: '添加待办', exact: true }).fill('未保存草稿');
  const board = nav.getByRole('button', { name: '任务清单', exact: true }),
    model = nav.getByRole('button', { name: '模型切换', exact: true });
  // A real drag to the leading half of the first tab.
  await model.dragTo(board, { targetPosition: { x: 2, y: 12 } });
  await page.waitForFunction(() => prefs.edgeTabs.order[0] === 'model');
  assert.deepEqual(await labels(page), ['模型切换', '任务清单']);
  assert.equal(await board.getAttribute('aria-pressed'), 'true');
  await page.waitForTimeout(260);
  await model.click();
  await page.waitForFunction(() => prefs.edgeTabs.selected === 'model');
  assert.equal(await page.evaluate(() => document.activeElement.dataset.edgeTab), 'model');
  await board.click();
  assert.equal(
    await page.getByRole('textbox', { name: '添加待办', exact: true }).inputValue(),
    '未保存草稿',
  );
  await model.click();
  await page.waitForFunction(() => prefs.edgeTabs.selected === 'model');
  await page.reload();
  await page.locator('[data-feature="model"]').waitFor();
  assert.deepEqual(await labels(page), ['模型切换', '任务清单']);
  assert.equal(await model.getAttribute('aria-pressed'), 'true');
  await model.focus();
  await page.keyboard.press('Alt+ArrowRight');
  await page.waitForFunction(() => prefs.edgeTabs.order[0] === 'board');
  await page.evaluate(() => {
    fail = true;
  });
  await board.click();
  await page.locator('#edge-error').filter({ hasText: '未保存' }).waitFor();
  assert.equal(await model.getAttribute('aria-pressed'), 'true');
  assert.equal(await page.evaluate(() => prefs.edgeTabs.selected), 'model');
  assert.equal(await page.evaluate(() => writes.some((w) => w.op === 'action')), false);
});
test('edge Chat model buttons wait for the current revision when reopened or reselected', async (t) => {
  const page = await fixture(t, undefined, async (page) => {
    await page.clock.install({ time: 0 });
    await page.clock.pauseAt(60_000);
  });
  await page.evaluate(() => {
    const transport = window.request;
    const snapshot = model.snapshot;
    Object.assign(snapshot, {
      source: 'chatgpt',
      revision: 'power-1',
      current: null,
      selectedModelIds: ['latest'],
      models: ['latest', 'older'].map((id) => ({
        id,
        label: 'Thinking',
        reasoning: [],
        fast: false,
      })),
    });
    window.reads = [];
    window.presses = [];
    window.pending = [];
    window.request = async (input, signal) => {
      if (input.id === 'model' && input.op === 'action') {
        presses.push([input.data.selection.model, input.data.expectedRevision]);
        if (input.data.expectedRevision !== snapshot.revision) throw Error('目标或修订号已过期');
        return structuredClone(model);
      }
      const result = await transport(input, signal);
      if (input.id === 'model' && input.op === 'read') {
        reads.push(result.snapshot.revision);
        if (window.hold) await new Promise((resolve) => pending.push(resolve));
      }
      return result;
    };
    document.querySelector('[data-edge-tab="model"]').click();
  });
  const button = page.locator('[data-chatgpt-model="older"]');
  await page.clock.runFor(1600);
  await button.waitFor();
  for (const [phase, revision] of [
    ['collapse', 'power-2'],
    ['tab', 'power-3'],
    ['pointer', 'power-4'],
    ['reveal', 'power-5'],
  ]) {
    const hidden = phase === 'collapse' || phase === 'tab';
    const oldRead = phase === 'collapse';
    await page.evaluate(() => {
      window.hold = true;
    });
    if (oldRead) {
      await page.clock.runFor(1500);
      assert.equal(await page.evaluate(() => pending.length), 1);
    }
    await page.evaluate((phase) => {
      if (phase === 'tab') document.querySelector('[data-edge-tab="board"]').click();
      if (phase === 'collapse') {
        window.expanded = false;
        geometry();
      }
      if (phase === 'pointer')
        window.dispatchEvent(
          new CustomEvent('edge-pointer', { detail: { inside: false, buttons: 0 } }),
        );
    }, phase);
    await page.clock.runFor(32);
    const readsBefore = await page.evaluate(() => reads.length);
    await page.evaluate((revision) => {
      model.snapshot.revision = revision;
    }, revision);
    if (hidden) {
      await page.clock.runFor(1600);
      assert.equal(await page.evaluate(() => reads.length), readsBefore);
    }
    await page.evaluate((phase) => {
      if (phase === 'tab') document.querySelector('[data-edge-tab="model"]').click();
      if (phase === 'collapse') {
        window.expanded = true;
        geometry();
      }
      if (phase === 'pointer')
        window.dispatchEvent(
          new CustomEvent('edge-pointer', { detail: { inside: true, buttons: 0 } }),
        );
      if (phase === 'reveal') features.find((entry) => entry.id === 'model').reveal++;
      else {
        // Exercise even the old React handler, before the disabled state commits.
        document
          .querySelector('.edge-view[data-active="true"]:not([hidden])')
          .shadowRoot.querySelector('[data-chatgpt-model="older"]')
          .click();
      }
    }, phase);
    await page.clock.runFor(phase === 'reveal' ? 600 : 32);
    // AX-style activation can arrive without focus or a prior DOM pointerdown.
    await button.evaluate((node) => node.click());
    assert.deepEqual(
      await page.evaluate(() => presses.splice(0)),
      [],
      phase + ': stale activation',
    );
    assert.equal(await button.isDisabled(), true);
    assert.deepEqual(await page.evaluate(() => reads.slice(-1)), [revision]);
    await page.evaluate(() => {
      geometry();
      geometry();
      window.hold = false;
      pending.pop()();
    });
    await page.clock.runFor(32);
    if (oldRead) {
      // A bridge can return even after cancellation. Deliver the old result last.
      await page.evaluate(() => pending.shift()());
      await page.clock.runFor(32);
    }
    assert.equal(await button.isEnabled(), true);
    await button.evaluate((node) => node.click());
    assert.deepEqual(await page.evaluate(() => presses.splice(0)), [['older', revision]]);
    assert.equal(await page.evaluate(() => reads.length), readsBefore + 1);
  }
});

test('a collapsed model panel resizes for saved columns without reading the chat', async (t) => {
  const page = await fixture(t);
  await page.evaluate(() => {
    model.snapshot.models[0].reasoning = [
      'none',
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
      'ultra',
      'persistent',
    ];
    const transport = window.request;
    window.hiddenReads = 0;
    window.request = (input, signal) => {
      if (input.id === 'model' && input.op === 'read' && !expanded) window.hiddenReads++;
      return transport(input, signal);
    };
  });
  await page.locator('[data-edge-tab="model"]').click();
  await page.locator('[data-model="a"][data-reasoning="medium"]').waitFor();
  await page.evaluate(() => {
    window.expanded = false;
    geometry();
  });
  const panel = page.locator('#edge-panel');
  await page.waitForFunction(() => document.querySelector('#edge-panel').inert);
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  const fullWidth = (await panel.boundingBox()).width;
  const persistent = page.locator('[data-model="a"][data-reasoning="persistent"]');
  assert.equal(await persistent.count(), 1);
  await page.evaluate(() => {
    const hiddenReasoningLevels = ['none', 'low', 'medium', 'max'];
    model.preferences.hiddenReasoningLevels = hiddenReasoningLevels;
    model.preferences.showPersistent = false;
    model.revision++;
    features.find((entry) => entry.id === 'model').modelColumns = {
      revision: model.revision,
      hiddenReasoningLevels,
      showPersistent: false,
    };
  });
  await page.waitForFunction(
    (width) => document.querySelector('#edge-panel').offsetWidth < width - 50,
    fullWidth,
  );
  await persistent.waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => hiddenReads), 0);
  await page.evaluate(() => {
    window.expanded = true;
    geometry();
  });
  await page.locator('[data-model="a"][data-reasoning="high"]:enabled').waitFor();
  const choices = page.locator('[data-model="a"][data-reasoning]');
  assert.deepEqual(
    await choices.evaluateAll((buttons) => buttons.map((b) => b.dataset.reasoning)),
    ['high', 'xhigh', 'ultra'],
  );
  assert.ok((await panel.boundingBox()).width < fullWidth - 50);
});

test('edge model verifies the chat before showing a retained switch warning on reopen', async (t) => {
  const page = await fixture(t, undefined, async (page) => {
    await page.clock.install({ time: 0 });
    await page.clock.pauseAt(60_000);
  });
  await page.evaluate(() => {
    model.preferences.pinned = ['a'];
    model.snapshot.models[0].reasoning.push('low');
    model.preferences.presets = [
      { id: 'sample', name: '预设', agent: 'codex', selection: model.snapshot.current },
    ];
    const transport = window.request;
    window.actions = [];
    window.request = async (input, signal) => {
      if (input.id === 'model' && input.op === 'action') {
        actions.push(input.action);
        return {
          ...structuredClone(model),
          snapshot: {
            target: null,
            revision: '',
            status: 'unavailable',
            current: null,
            models: [],
            message: '实际配置尚未确认',
          },
          result: { status: 'failed', message: '连接中断或操作超时，实际配置尚未确认，请刷新核对' },
        };
      }
      if (input.id === 'model' && input.op === 'read' && window.hold)
        await new Promise((resolve) => (window.release = resolve));
      return transport(input, signal);
    };
    document.querySelector('[data-edge-tab="model"]').click();
  });
  await page.clock.runFor(64);
  const choice = page.locator('[data-model="a"][data-reasoning="low"]');
  const verify = page.getByRole('button', { name: '核对当前设置' });
  await choice.evaluate((node) => node.click());
  await verify.waitFor();
  for (const target of ['fixture', 'another-chat']) {
    await page.evaluate(() => {
      window.expanded = false;
      geometry();
    });
    await page.clock.runFor(64);
    await page.evaluate((id) => {
      window.hold = true;
      model.snapshot.target.id = id;
      window.expanded = true;
      geometry();
    }, target);
    await page.clock.runFor(64);
    assert.equal(await page.locator('.model-preset-choice').getAttribute('aria-disabled'), 'true');
    assert.equal(await verify.isVisible(), false, 'no previous warning during the opening read');
    await page.evaluate(() => {
      window.hold = false;
      window.release();
    });
    await page.clock.runFor(64);
    assert.equal(await choice.isEnabled(), true);
    assert.equal(await verify.isVisible(), target === 'fixture');
  }
  assert.deepEqual(await page.evaluate(() => actions), ['apply']);
});

test('edge hides stale Bot status and scopes failed terminology actions to their chat', async (t) => {
  const page = await fixture(t, undefined, async (page) => {
    await page.clock.install({ time: 0 });
    await page.clock.pauseAt(60_000);
  });
  await page.evaluate(() => {
    const transport = window.request;
    window.projections = {
      bots: {
        snapshot: {
          target: { threadId: 'first', token: 'one' },
          bots: [],
          catalog: { revision: '1', stale: true },
        },
      },
      terms: { context: 'first', entries: [], preferences: { enabled: true, semantic: true } },
    };
    window.request = async (input, signal) => {
      if (input.id === 'terms' && input.op === 'action') throw Error('分析失败');
      if (input.op !== 'read' || !projections[input.id]) return transport(input, signal);
      if (window.offline === input.id) throw Error('offline');
      if (window.hold === input.id) await new Promise((resolve) => (window.release = resolve));
      return structuredClone(projections[input.id]);
    };
    for (const id of Object.keys(projections)) features.push({ ...features[0], id, owner: id });
  });
  await page.clock.runFor(650);
  const select = async (id) => {
    await page.locator(`[data-edge-tab="${id}"]`).evaluate((button) => button.click());
    await page.clock.runFor(64);
  };
  const release = async () => {
    await page.evaluate(() => {
      window.hold = '';
      window.release();
      delete window.release;
    });
    await page.clock.runFor(64);
  };
  await select('bots');
  const stale = page.getByText('请打开 Grok Bot 更新资料。');
  await stale.waitFor();
  await page.evaluate(() => {
    window.expanded = false;
    geometry();
  });
  await page.clock.runFor(64);
  await page.evaluate(() => {
    window.hold = 'bots';
    projections.bots.snapshot.catalog.stale = false;
    window.expanded = true;
    geometry();
  });
  await page.clock.runFor(64);
  assert.equal(await stale.isVisible(), false, 'old catalog warning during reopen');
  await release();
  await stale.waitFor({ state: 'detached' });

  await select('board');
  await page.evaluate(() => (window.offline = 'bots'));
  await select('bots');
  const disconnected = page.getByText(/服务暂时没有响应/);
  assert.equal(await disconnected.isVisible(), false);
  await page.clock.runFor(2700);
  await disconnected.waitFor();
  await select('board');
  await page.evaluate(() => {
    window.offline = '';
    window.hold = 'bots';
  });
  await select('bots');
  assert.equal(await disconnected.isVisible(), false, 'previous disconnect during reconnect');
  await release();
  await disconnected.waitFor({ state: 'detached' });

  await select('terms');
  await page.locator('[data-refresh="terms"]').evaluate((button) => button.click());
  const failure = page.getByText('分析失败', { exact: true });
  await failure.waitFor();
  for (const context of ['first', 'second']) {
    await select('board');
    await page.evaluate((context) => {
      window.hold = 'terms';
      projections.terms.context = context;
    }, context);
    await select('terms');
    assert.equal(await failure.isVisible(), false, 'old action error during tab switch');
    await release();
    assert.equal(await failure.isVisible(), context === 'first');
  }
});

test('edge model closes with its reading state while its first snapshot is pending or failed', async (t) => {
  const page = await fixture(t, undefined, async (page) => {
    await page.clock.install({ time: 0 });
    await page.clock.pauseAt(60_000);
  });
  await page.evaluate(() => {
    const transport = window.request;
    window.modelEntry = features.find((entry) => entry.id === 'model');
    window.reads = [];
    window.closes = [];
    window.request = async (input, signal) => {
      if (input.id === 'model' && input.op === 'read') {
        reads.push(input.owner);
        if (window.failRead) throw Error('模拟回读失败');
        return new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
        );
      }
      if (input.op === 'close') {
        closes.push([input.id, input.owner, input.view.previewTop]);
        const entry = features.find(
          (entry) => entry.id === input.id && entry.owner === input.owner,
        );
        if (entry) entry.open = false;
        return {};
      }
      return transport(input, signal);
    };
  });
  const results = [];
  for (const expand of [false, true]) {
    for (const fail of [false, true]) {
      const owner = (expand ? 'expand' : 'mount') + (fail ? '-failed' : '-pending');
      await page.evaluate(
        ({ expand, fail, owner }) => {
          window.expanded = !expand;
          geometry();
          window.failRead = fail;
          window.features = [{ ...modelEntry, owner, view: { previewTop: 47 } }];
        },
        { expand, fail, owner },
      );
      await page.clock.runFor(650);
      assert.ok(await page.evaluate((owner) => reads.includes(owner), owner), owner);
      if (expand) {
        const before = await page.evaluate(() => reads.length);
        await page.evaluate(() => {
          window.expanded = true;
          geometry();
        });
        await page.clock.runFor(32);
        assert.ok((await page.evaluate(() => reads.length)) > before, owner);
      }
      if (fail) {
        const view = page.locator('.feature-view[data-feature="model"]');
        await view.locator('.feature-body[aria-busy="true"]').waitFor({ state: 'attached' });
        assert.equal(await view.locator('.palboo-feedback').count(), 0);
        await page.clock.runFor(2700);
        await view
          .locator('.palboo-feedback')
          .getByText(/请检查 Palboo 是否正在运行/)
          .waitFor();
      } else {
        await page.getByText('正在读取模型…', { exact: true }).waitFor();
      }
      await page.evaluate(() => window.dispatchEvent(new Event('feature-close')));
      await page.clock.runFor(32);
      results.push([
        owner,
        await page.evaluate(() => closes.splice(0)),
        await page.locator('.edge-view').count(),
      ]);
    }
  }
  assert.deepEqual(
    results,
    results.map(([owner]) => [owner, [['model', owner, 47]], 0]),
  );
});

test('edge outline uses an opaque detail surface within native bounds with reachable save', async (t) => {
  const page = await fixture(t);
  const board = page.locator('[data-feature="board"]');
  await board.locator('.board-app[data-view-mode="list"]').waitFor();
  await board.getByText('测试任务', { exact: true }).dblclick();
  const dialog = page.getByRole('dialog', { name: '任务详情' });
  await dialog.waitFor();
  await page.getByLabel('备注', { exact: true }).fill('详情草稿');
  mkdirSync('target/reports/edge-tabs', { recursive: true });
  for (const theme of ['matte', 'frosted', 'native-glass', 'black']) {
    await page.evaluate((theme) => {
      window.theme = theme;
      geometry();
    }, theme);
    await page.waitForTimeout(700);
    const metrics = await dialog.evaluate((n) => {
      const r = n.getBoundingClientRect(),
        host = n.getRootNode().host,
        b = host.getBoundingClientRect(),
        c = getComputedStyle(n);
      return {
        r: { x: r.x, y: r.y, width: r.width, height: r.height },
        b: { x: b.x, y: b.y, width: b.width, height: b.height },
        background: c.backgroundColor,
      };
    });
    // The focused branch occupies its pane without opening a viewport-sized overlay.
    const { r, b } = metrics;
    assert.ok(
      r.x >= b.x - 1 && r.y >= b.y - 1 && r.width > 200 && r.height > 100,
      JSON.stringify(metrics),
    );
    assert.ok(
      r.x + r.width <= b.x + b.width + 1 && r.y + r.height <= b.y + b.height + 1,
      JSON.stringify(metrics),
    );
    assert.equal(await dialog.evaluate((n) => n.matches(':modal')), false);
    assert.ok(
      !metrics.background.startsWith('rgba') && !metrics.background.includes(' / '),
      metrics.background,
    );
    if (process.env.PALBOO_TEST_SCREENSHOTS === '1')
      await page.screenshot({ path: 'target/reports/edge-tabs/board-' + theme + '.png' });
  }
  // Short display: every field and save remain reachable within the clipped native panel.
  await page.setViewportSize({ width: 800, height: 460 });
  await page.evaluate(() => {
    messages = [];
    window.dispatchEvent(new Event('resize'));
    geometry();
  });
  // Force native screen height clamping through the existing content-size message.
  await page.evaluate(() =>
    ipc.postMessage(JSON.stringify({ action: 'content-size', width: 744, height: 900 })),
  );
  const save = dialog.getByRole('button', { name: '保存', exact: true });
  await save.scrollIntoViewIfNeeded();
  const d = await dialog.boundingBox(),
    b = await save.boundingBox();
  assert.ok(b.y >= d.y && b.y + b.height <= d.y + d.height + 1);
  await page.getByLabel('优先级', { exact: true }).selectOption('5');
  await save.click();
  await page.waitForFunction(() => tasks.store.tasks[0].fields.notes === '详情草稿');
  assert.equal(await page.evaluate(() => tasks.store.tasks[0].fields.priority), 5);
});

test('edge tab saves serialize rapid selection and preserve absent feature preferences', async (t) => {
  const page = await fixture(t);
  const nav = page.locator('#edge-panel > header > nav');
  const board = nav.getByRole('button', { name: '任务清单', exact: true });
  const model = nav.getByRole('button', { name: '模型切换', exact: true });
  await page.evaluate(() => {
    pause = true;
  });
  await model.click();
  await board.click();
  assert.equal(await page.evaluate(() => writes.filter((w) => w.op === 'edge-tabs').length), 1);
  await page.evaluate(() => {
    pause = false;
    finish();
  });
  await page.waitForFunction(
    () => prefs.edgeTabsRevision === 3 && prefs.edgeTabs.selected === 'board',
  );
  await model.click();
  await page.waitForFunction(() => prefs.edgeTabs.selected === 'model');
  await page.evaluate(() => (features[1].open = false));
  await model.waitFor({ state: 'hidden' });
  assert.equal(await board.getAttribute('aria-pressed'), 'true');
  assert.equal(await page.evaluate(() => prefs.edgeTabs.selected), 'model');
  await page.evaluate(() => (features[1].open = true));
  await page.waitForFunction(
    () =>
      document.querySelector('[data-edge-tab="model"]')?.getAttribute('aria-pressed') === 'true',
  );
  // Stale tab snapshots must not overwrite another writer's persisted order.
  await page.evaluate(() => {
    prefs.edgeTabs = { order: ['model', 'board'], selected: 'board' };
    prefs.edgeTabsRevision++;
  });
  await board.click();
  await page.locator('#edge-error').filter({ hasText: '标签冲突' }).waitFor();
  await page.waitForFunction(
    () =>
      document.querySelector('[data-edge-tab="board"]')?.getAttribute('aria-pressed') === 'true',
  );
  assert.deepEqual(await labels(page), ['模型切换', '任务清单']);
});

test('outline stays within screen bounds as tasks grow and scrolls on a constrained display', async (t) => {
  const page = await fixture(t);
  const panel = page.locator('#edge-panel');
  await page.locator('.board-app[data-view-mode="list"]').waitFor();
  await page.waitForFunction(() => {
    const measured = messages.filter((message) => message.action === 'content-size').at(-1);
    return measured && document.querySelector('#edge-panel').offsetHeight >= measured.height;
  });
  const initial = await panel.boundingBox();
  await page.evaluate(() => {
    const original = tasks.store.tasks[0];
    tasks.store.tasks = Array.from({ length: 18 }, (_, i) => ({
      ...original,
      id: `task-${i}`,
      fields: {
        ...original.fields,
        title: `长任务 ${i}：保留完整说明，检查不同窗口与分组内的可读性。`,
      },
    }));
    tasks.store.revision++;
  });
  await page.waitForFunction(
    () =>
      document.querySelector('.edge-view').shadowRoot.querySelectorAll('[data-list-task]')
        .length === 18,
  );
  assert.ok((await panel.boundingBox()).height >= initial.height);
  await page.setViewportSize({ width: 420, height: 600 });
  await page.evaluate(() =>
    ipc.postMessage(JSON.stringify({ action: 'content-size', width: 744, height: 498 })),
  );
  await page.waitForFunction(() => {
    const root = document.querySelector('.edge-view').shadowRoot;
    const list = root.querySelector('.task-list');
    return list && list.scrollHeight > list.clientHeight;
  });
  assert.equal(await page.locator('[data-list-task]').count(), 18);
  const rect = await panel.boundingBox();
  assert.ok(rect.x >= 0 && rect.x + rect.width <= 420 && rect.y + rect.height <= 600);
});

test('the long model catalog uses the available edge panel height', async (t) => {
  const page = await fixture(t, { width: 520, height: 540 });
  await page.evaluate(() => {
    model.snapshot.models.push(
      ...Array.from({ length: 40 }, (_, i) => ({
        id: `catalog-${i}`,
        label: `Claude model ${i}`,
        reasoning: ['high'],
        fast: false,
      })),
    );
  });
  await page.locator('[data-edge-tab="model"]').click();
  await page.locator('[data-model-picker]').click();
  const list = page.locator('.model-other-list');
  await list.locator('[data-model-tile="catalog-39"]').waitFor({ state: 'attached' });
  const geometry = await list.evaluate((node) => {
    const picker = node.parentElement.getBoundingClientRect();
    const viewport = node.getBoundingClientRect();
    node.scrollTop = node.scrollHeight;
    const lastBox = [...node.querySelectorAll('.model-tile')].at(-1).getBoundingClientRect();
    return {
      unusedHeight: picker.bottom - viewport.bottom,
      scrolled: node.scrollTop > 0,
      lastVisible: lastBox.top >= viewport.top && lastBox.bottom <= viewport.bottom + 1,
    };
  });
  assert.ok(Math.abs(geometry.unusedHeight) <= 1, JSON.stringify(geometry));
  assert.ok(geometry.scrolled && geometry.lastVisible, JSON.stringify(geometry));
  await page.getByRole('button', { name: '关闭所有模型', exact: true }).click();
  await page.locator('[data-model-picker]').waitFor();
});

test('six icon tabs remain reachable beside model headings and catalog controls in a narrow panel', async (t) => {
  const page = await fixture(t, { width: 420, height: 920 });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const nav = page.locator('#edge-panel > header > nav');
  await page.evaluate(() => {
    model.preferences.pinned = ['a'];
    model.preferences.modelColumnWidth = 100;
    model.snapshot.models[0].reasoning = ['low', 'high'];
    model.snapshot.models[0].fast = true;
    features.push(
      ...['outline', 'next', 'terms', 'bots'].map((id) => ({
        ...features[0],
        id,
        owner: id,
        view: {},
      })),
    );
  });
  await nav.getByRole('button', { name: 'Agent 委派', exact: true }).waitFor();
  await nav.getByRole('button', { name: '模型切换', exact: true }).click();
  await page.getByRole('button', { name: '所有模型', exact: true }).waitFor();
  const inspect = () =>
    nav.locator('button').evaluateAll((nodes) =>
      nodes.map((node) => {
        const box = node.getBoundingClientRect();
        const svg = node.querySelector('svg').getBoundingClientRect();
        return {
          id: node.dataset.edgeTab,
          icon: node.querySelector('svg').dataset.icon,
          label: node.getAttribute('aria-label'),
          title: node.title,
          text: node.textContent,
          box: box.toJSON(),
          svg: svg.toJSON(),
          reachable: node.contains(
            document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2),
          ),
        };
      }),
    );
  const icons = await inspect();
  assert.deepEqual(
    icons.map((item) => item.icon),
    [
      'feature-board',
      'feature-model',
      'feature-outline',
      'feature-next',
      'feature-terms',
      'feature-bots',
    ],
  );
  for (const icon of icons) {
    assert.equal(icon.text.trim(), '');
    assert.equal(icon.label, icon.title);
    assert.equal(icon.box.width, 28);
    assert.equal(icon.box.height, 28);
    assert.equal(icon.svg.width, 18);
    assert.equal(icon.svg.height, 18);
    assert.ok(icon.reachable, icon.id + ' is directly clickable');
  }
  assert.equal(await page.locator('.model-fast').isVisible(), true);
  const head = await page.locator('#edge-panel > header').boundingBox();
  const body = await page.locator('#edge-views').boundingBox();
  assert.ok(Math.max(...icons.map((icon) => icon.box.bottom)) <= head.y + head.height);
  assert.ok(body.y >= head.y + head.height, 'wrapping is included in native content height');
  // The old disclosure and settings button have been replaced by catalog controls.
  // Exercise the actual closed toolbar and the open catalog's portalled header.
  for (const width of [840, 600, 420]) {
    await page.setViewportSize({ width, height: 920 });
    await page.evaluate((width) => {
      window.ipc.postMessage(JSON.stringify({ action: 'content-size', width, height: 600 }));
    }, width - 40);
    await page.waitForFunction((expected) => {
      const panel = document.querySelector('#edge-panel');
      return Math.abs(panel.getBoundingClientRect().width - expected) <= 1;
    }, width - 40);
    for (const open of [false, true]) {
      if (open) await page.locator('[data-model-picker]').click();
      const group = page
        .locator('#edge-panel > header')
        .locator(open ? '[data-model-catalog-actions]' : '.model-preset-actions');
      await group.waitFor();
      const boxes = await group.evaluate((row) => {
        const bounds = row.getBoundingClientRect();
        const nav = row.closest('header').querySelector('nav').getBoundingClientRect();
        const parent = row.parentElement.getBoundingClientRect();
        return {
          row: bounds.toJSON(),
          parent: parent.toJSON(),
          nav: nav.toJSON(),
          buttons: [...row.querySelectorAll('button')].map((button) => {
            const r = button.getBoundingClientRect();
            const x = r.x + r.width / 2,
              y = r.y + r.height / 2;
            const root = button.getRootNode();
            const outer = document.elementFromPoint(x, y);
            const hit =
              button.contains(root.elementFromPoint(x, y)) &&
              (root === document || outer === root.host);
            return {
              x: r.x,
              right: r.right,
              cy: y,
              width: r.width,
              height: r.height,
              hit,
              disabled: button.disabled,
            };
          }),
        };
      });
      const { buttons, row, parent, nav } = boxes;
      assert.ok(row.left >= nav.right, 'model actions share the top bar with feature tabs');
      assert.equal(buttons.length, open ? 2 : 3);
      for (const [i, button] of buttons.entries()) {
        assert.ok(Math.abs(button.cy - (row.y + row.height / 2)) <= 1, `center ${width}/${open}`);
        assert.equal(button.width, open ? 28 : 32);
        assert.equal(button.height, button.width);
        if (i) assert.ok(buttons[i - 1].right <= button.x + 0.5);
        if (!button.disabled) assert.ok(button.hit, `hit ${width}/${open}/${i}`);
      }
      assert.ok(Math.abs(buttons.at(-1).right - row.right) <= 1);
      if (!open) assert.ok(Math.abs(row.right - parent.right) <= 1);
    }
    if (width !== 420)
      await page.getByRole('button', { name: '关闭所有模型', exact: true }).click();
  }
  assert.ok(
    (await inspect()).every((icon) => icon.reachable),
    'catalog retains every feature switch',
  );
  for (const label of [
    'Agent 委派',
    '术语释义',
    '下一步建议',
    '回答大纲',
    '任务清单',
    '模型切换',
  ]) {
    await nav.getByRole('button', { name: label, exact: true }).click();
    assert.equal(
      await nav.getByRole('button', { name: label, exact: true }).getAttribute('aria-pressed'),
      'true',
      `${label}: ${JSON.stringify(await page.evaluate(() => ({ prefs, writes })))}`,
    );
  }
  assert.equal(await page.evaluate(() => writes.some((write) => write.op === 'action')), false);
  assert.deepEqual(errors, []);
});

test('edge and notch views switch language without changing tasks, draft or tab identities', async (t) => {
  const page = await fixture(t);
  await page.locator('.board-list-add').first().click();
  await page
    .getByRole('textbox', { name: '添加待办', exact: true })
    .fill('Do not translate my draft');
  const saved = await page.evaluate(() => ({
    prefs: structuredClone(prefs),
    tasks: structuredClone(tasks),
    writes: writes.length,
  }));
  await page.evaluate(() => {
    language = 'en';
  });
  await page.getByRole('textbox', { name: 'Add a task', exact: true }).waitFor();
  assert.deepEqual(await labels(page), ['Task list', 'Model switching']);
  assert.equal(
    await page.getByRole('textbox', { name: 'Add a task', exact: true }).inputValue(),
    'Do not translate my draft',
  );
  assert.equal(await page.locator('#root').getAttribute('lang'), 'en');
  for (const viewport of [
    { width: 760, height: 900 },
    { width: 1050, height: 600 },
  ]) {
    await page.setViewportSize(viewport);
    await page.evaluate(() => geometry());
    assert.equal(
      await page.getByRole('textbox', { name: 'Add a task', exact: true }).inputValue(),
      'Do not translate my draft',
    );
  }
  const actual = await page.evaluate(() => ({ prefs, tasks, writes: writes.length }));
  assert.deepEqual(actual, saved);
  await page.evaluate(() => {
    language = 'zh-CN';
  });
  await page.getByRole('textbox', { name: '添加待办', exact: true }).waitFor();
  assert.equal(
    await page.getByRole('textbox', { name: '添加待办', exact: true }).inputValue(),
    'Do not translate my draft',
  );
});
