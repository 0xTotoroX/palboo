/* [INPUT]: Host browser adapter and synthetic visible navigation controls.
 * [OUTPUT]: Local settings and validated custom websites enter the host address bar; no external window fallback.
 * [POS]: No real host, browser profile, settings token or network traffic.
 * [PROTOCOL]: Keep tests/AGENTS.md in sync. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright';
const compiled = await build({
  stdin: {
    contents:
      "import {openSettingsBrowser,openWebsiteBrowser} from './ui/codex/plugin-tab.js';window.openSettingsBrowser=openSettingsBrowser;window.openWebsiteBrowser=openWebsiteBrowser;",
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  define: { PALBOO_DEVELOPMENT: 'true' },
});
let browser;
test.before(async () => {
  browser = await chromium.launch({ headless: true });
});
test.after(() => browser?.close());

test('web settings use native browser address controls and return to split view', async () => {
  for (const url of [
    'http://127.0.0.1:12345/#token=fixture',
    'http://localhost:23456/#settings-model',
  ]) {
    const page = await browser.newPage();
    try {
      await page.setContent(
        '<div class="app-shell-main-content-frame" data-conversation-id="fixture-A"><div class="thread-scroll-container">Chat</div></div><button id="show" aria-label="显示标签页">Show tabs</button><button id="new" aria-label="新标签页" hidden>New</button><div id="browser"></div>',
      );
      await page.evaluate(() => {
        document.querySelector('#show').onclick = () => {
          document.querySelector('#new').hidden = false;
          document.querySelector('#show').hidden = true;
        };
        window.externalCalls = 0;
        window.open = () => window.externalCalls++;
        document.querySelector('#new').onclick = () => {
          document.querySelector('#browser').innerHTML =
            '<input placeholder="搜索或输入网址"><button id="split" aria-label="进入分屏视图" aria-pressed="false">Split</button>';
          const input = document.querySelector('input');
          input.onkeydown = (e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              window.submitted = input.value;
              input.blur();
            }
          };
          document.querySelector('#split').onclick = (e) =>
            e.currentTarget.setAttribute('aria-pressed', 'true');
        };
      });
      await page.addScriptTag({ content: compiled.outputFiles[0].text });
      assert.deepEqual(await page.evaluate((url) => window.openSettingsBrowser(url), url), {
        status: 'submitted',
      });
      assert.equal(await page.evaluate(() => window.submitted), url);
      assert.equal(await page.locator('#split').getAttribute('aria-pressed'), 'true');
      assert.equal(await page.evaluate(() => window.externalCalls), 0);
      await assert.rejects(page.evaluate(() => window.openSettingsBrowser('https://example.com')));
    } finally {
      await page.close();
    }
  }
});

async function syntheticBrowser(t, setup, argument) {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.setContent(
    '<div data-conversation-id="fixture-A"><div class="thread-scroll-container" style="width:300px;height:100px">Synthetic</div></div><button aria-label="新标签页" id="new">New</button><div id="panels"></div>',
  );
  await page.evaluate(() => {
    window.clicks = 0;
    window.submits = 0;
    window.createAddress = (id = 'new-panel') => {
      const panel = document.createElement('div');
      panel.setAttribute('data-tab-id', id);
      panel.innerHTML = '<input data-browser-sidebar-address-input placeholder="搜索或输入网址">';
      document.querySelector('#panels').append(panel);
      const input = panel.querySelector('input');
      input.onkeydown = (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          window.submits++;
          window.submitted = input.value;
          input.blur();
        }
      };
      return input;
    };
    document.querySelector('#new').onclick = () => {
      window.clicks++;
      window.createAddress();
    };
  });
  if (setup) await page.evaluate(setup, argument);
  await page.addScriptTag({ content: compiled.outputFiles[0].text });
  return page;
}
test('custom sites use a new in-app tab, while settings remain loopback-only', async (t) => {
  const page = await syntheticBrowser(t);
  assert.deepEqual(
    await page.evaluate(() => window.openWebsiteBrowser('https://example.test/path?q=1')),
    { status: 'submitted' },
  );
  assert.equal(await page.evaluate(() => window.submitted), 'https://example.test/path?q=1');
  for (const url of [
    'javascript:alert(1)',
    'file:///etc/passwd',
    'https://user:pass@example.test/',
  ])
    await assert.rejects(page.evaluate((url) => window.openWebsiteBrowser(url), url));
  await assert.rejects(page.evaluate(() => window.openSettingsBrowser('https://example.test/')));
});

test('a visible website is confirmed after blank-tab replacement and a host focus change', async (t) => {
  const page = await syntheticBrowser(t, () => {
    const split = document.createElement('button');
    split.setAttribute('aria-label', '进入分屏视图');
    split.setAttribute('aria-pressed', 'false');
    split.textContent = 'Split';
    document.body.append(split);
    document.querySelector('#new').onclick = () => {
      const input = window.createAddress();
      input.onkeydown = (e) => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        const url = input.value;
        setTimeout(() => {
          input.parentElement.remove();
          document.querySelector('[data-conversation-id]').dataset.conversationId = 'fixture-B';
          window.createAddress('committed-website').value = url;
        }, 120);
      };
    };
  });
  assert.deepEqual(
    await page.evaluate(() => window.openWebsiteBrowser('https://example.test/folder?q=1')),
    { status: 'submitted' },
  );
  assert.equal(
    await page.locator('[data-tab-id="committed-website"] input').inputValue(),
    'https://example.test/folder?q=1',
  );
});
for (const tagged of [false, true]) {
  const identity = tagged ? 'with a document key' : 'without a document key';
  test(`settings reuse a restored matching tab ${identity} and preserve its draft`, async (t) => {
    const page = await syntheticBrowser(
      t,
      (tagged) => {
        const list = document.createElement('div');
        document.querySelector('#new').before(list);
        const urls = [
          'http://127.0.0.1:12000/',
          'http://127.0.0.1:12345/reader.html',
          'http://127.0.0.1:12345/' +
            (tagged ? '?settings-tab=old-document' : '') +
            '#settings-general',
        ];
        const panels = urls.map((url, i) => {
          const input = window.createAddress(`existing-${i}`);
          input.value = url;
          const panel = input.parentElement;
          panel.id = `existing-panel-${i}`;
          panel.setAttribute('role', 'tabpanel');
          panel.append(Object.assign(document.createElement('textarea'), { value: 'unsaved' }));
          return panel;
        });
        for (const [i, panel] of panels.entries()) {
          const tab = document.createElement('button');
          tab.setAttribute('data-tab-id', `existing-${i}`);
          tab.setAttribute('role', 'tab');
          tab.setAttribute('aria-label', i === 2 ? 'Palboo Settings' : 'Palboo 设置');
          tab.setAttribute('aria-controls', panel.id);
          tab.onclick = () => {
            for (const [index, sibling] of Array.from(list.children).entries()) {
              sibling.setAttribute('aria-selected', String(index === i));
              panels[index].hidden = index !== i;
            }
          };
          list.append(tab);
        }

        const show = document.createElement('button');
        show.setAttribute('aria-label', 'Show tabs');
        show.textContent = 'Show tabs';
        show.onclick = () => {
          show.hidden = true;
          setTimeout(() => {
            list.hidden = false;
          }, 140);
        };
        list.before(show);
        window.prepareTabs = (selected, collapsed) => {
          list.children[selected].click();
          list.hidden = collapsed;
          show.hidden = !collapsed;
        };
      },
      tagged,
    );
    for (const selected of [0, 2]) {
      for (const collapsed of [true, false]) {
        await page.evaluate(
          ([selected, collapsed]) => window.prepareTabs(selected, collapsed),
          [selected, collapsed],
        );
        const open = () =>
          page.evaluate(
            (tagged) =>
              window.openSettingsBrowser(
                'http://127.0.0.1:12345/#token=fixture',
                tagged ? { tabKey: 'new-document' } : {},
              ),
            tagged,
          );
        const condition = JSON.stringify({ selected, collapsed, tagged });
        for (const isSelected of [selected === 2, true]) {
          assert.deepEqual(
            await open(),
            {
              status: 'reused',
              ...(tagged ? { tabKey: 'old-document' } : {}),
              ...(tagged && isSelected ? { alreadySelected: true } : {}),
            },
            condition,
          );
        }
        assert.equal(
          await page.locator('[role="tab"][aria-selected="true"]').getAttribute('data-tab-id'),
          'existing-2',
          condition,
        );
        assert.equal(
          await page.locator('#existing-panel-2 textarea').inputValue(),
          'unsaved',
          condition,
        );
        assert.deepEqual(
          await page.evaluate(() => [window.clicks, window.submits]),
          [0, 0],
          condition,
        );
      }
    }
  });
}
test('a selected browser tab with a pending settings address needs a new submission', async (t) => {
  const page = await syntheticBrowser(t, () => {
    const input = window.createAddress('pending-tab');
    input.value = 'http://127.0.0.1:12345/?settings-tab=pending';
    const panel = input.parentElement;
    panel.id = 'pending-panel';
    panel.setAttribute('role', 'tabpanel');
    document
      .querySelector('#new')
      .insertAdjacentHTML(
        'beforebegin',
        '<button role="tab" aria-label="New tab" aria-selected="true" aria-controls="pending-panel" data-tab-id="pending-tab">New tab</button>',
      );
  });
  assert.deepEqual(
    await page.evaluate(() =>
      window.openSettingsBrowser('http://127.0.0.1:12345/', { tabKey: 'next' }),
    ),
    { status: 'submitted', tabKey: 'next' },
  );
  assert.deepEqual(await page.evaluate(() => [window.clicks, window.submits]), [1, 1]);
  assert.equal(
    await page.locator('#pending-panel input').inputValue(),
    'http://127.0.0.1:12345/?settings-tab=pending',
  );
});

test('a browser tab named New tab is not the create-tab button', async (t) => {
  const page = await syntheticBrowser(t, () => {
    const existing = document.createElement('button');
    existing.id = 'existing';
    existing.setAttribute('role', 'tab');
    window.tabClicks = 0;
    existing.onclick = () => window.tabClicks++;
    document.querySelector('#new').before(existing);
  });
  let requests = 0;
  for (const name of ['新标签页', 'New tab', '新建标签页']) {
    for (const position of ['before', 'after']) {
      await page.evaluate(
        ({ name, position }) => {
          const create = document.querySelector('#new');
          const tab = document.querySelector('#existing');
          create.setAttribute('aria-label', name);
          tab.setAttribute('aria-label', name);
          tab.textContent = name;
          if (position === 'before') create.before(tab);
          else create.after(tab);
          document.querySelector('#panels').replaceChildren();
        },
        { name, position },
      );
      const url = 'http://127.0.0.1:12345/';
      const outcome = await page.evaluate((url) => window.openSettingsBrowser(url), url);
      assert.deepEqual(outcome, { status: 'submitted' }, name + ' ' + position);
      requests++;
      assert.deepEqual(
        await page.evaluate(() => [
          window.clicks,
          window.submits,
          window.tabClicks,
          window.submitted,
        ]),
        [requests, requests, 0, url],
        name + ' ' + position,
      );
    }
  }
});
async function blankBrowser(t, mode = 'empty') {
  return syntheticBrowser(
    t,
    (mode) => {
      document.querySelector('#new').remove();
      const input = window.createAddress('blank-panel');
      const panel = input.parentElement;
      panel.id = 'blank-content';
      panel.setAttribute('role', 'tabpanel');
      panel.setAttribute('aria-label', '新标签页');
      const tab = document.createElement('div');
      tab.setAttribute('data-tab-id', mode === 'mismatch' ? 'another-panel' : 'blank-panel');
      tab.innerHTML =
        '<button role="tab" aria-selected="true" aria-controls="blank-content" aria-label="新标签页">New tab</button>';
      document.querySelector('#panels').before(tab);
      if (mode === 'draft') input.value = 'unfinished search';
      if (mode === 'unselected') tab.querySelector('button').setAttribute('aria-selected', 'false');
      input.setAttribute('aria-label', 'Search files or enter a URL');
      const submit = input.onkeydown;
      input.onkeydown = (event) => {
        submit(event);
        if (event.key === 'Enter') input.replaceWith(input.cloneNode());
      };
    },
    mode,
  );
}
test('a selected empty new tab without a create button opens settings and keeps its owner', async (t) => {
  const page = await blankBrowser(t);
  assert.deepEqual(
    await page.evaluate(() => window.openSettingsBrowser('http://127.0.0.1:12345/')),
    { status: 'submitted' },
  );
  assert.equal(await page.evaluate(() => window.clicks), 0);
  assert.equal(await page.evaluate(() => window.submits), 1);
  assert.equal(
    await page.locator('[data-tab-id="blank-panel"] input').inputValue(),
    'http://127.0.0.1:12345/',
  );
});
for (const mode of ['draft', 'unselected', 'mismatch']) {
  test(`an existing new tab with ${mode} is not reused`, async (t) => {
    const page = await blankBrowser(t, mode);
    const before = await page.locator('input').inputValue();
    await page.clock.install();
    await page.evaluate(() => {
      window.pending = window
        .openSettingsBrowser('http://127.0.0.1:12345/')
        .catch((e) => ({ error: e.message }));
    });
    await page.clock.runFor(10001);
    assert.match((await page.evaluate(() => window.pending)).error, /未找到宿主的新标签页入口/);
    assert.equal(await page.evaluate(() => window.submits), 0);
    assert.equal(await page.locator('input').inputValue(), before);
  });
}
test('delayed new tab ignores the old address including replacement nodes', async (t) => {
  const page = await syntheticBrowser(t, () => {
    window.old = window.createAddress('old-panel');
    window.old.value = 'https://example.test/';
    document.querySelector('#new').onclick = () => {
      window.clicks++;
      setTimeout(() => {
        const old = document.querySelector('[data-tab-id="old-panel"] input');
        old.replaceWith(old.cloneNode());
      }, 10);
      setTimeout(() => window.createAddress(), 120);
    };
  });
  assert.deepEqual(
    await page.evaluate(() => window.openSettingsBrowser('http://127.0.0.1:12345/')),
    { status: 'submitted' },
  );
  assert.equal(
    await page.locator('[data-tab-id="old-panel"] input').inputValue(),
    'https://example.test/',
  );
  assert.equal(await page.evaluate(() => window.clicks), 1);
});
test('recreated New tab button is not clicked again while waiting for address', async (t) => {
  const page = await syntheticBrowser(t, () => {
    document.querySelector('#new').onclick = () => {
      window.clicks++;
      const replacement = document.querySelector('#new').cloneNode(true);
      replacement.onclick = () => window.clicks++;
      document.querySelector('#new').replaceWith(replacement);
    };
  });
  await page.clock.install();
  await page.evaluate(() => {
    window.pending = window
      .openSettingsBrowser('http://127.0.0.1:12345/')
      .catch((e) => ({ error: e.message }));
  });
  await page.clock.runFor(10001);
  assert.match((await page.evaluate(() => window.pending)).error, /未确认新浏览器标签/);
  assert.equal(await page.evaluate(() => window.clicks), 1);
});
test('ignored Enter does not report navigation success', async (t) => {
  const page = await syntheticBrowser(t, () => {
    document.querySelector('#new').onclick = () => {
      window.clicks++;
      window.createAddress().onkeydown = null;
    };
  });
  await assert.rejects(
    page.evaluate(() => window.openSettingsBrowser('http://127.0.0.1:12345/')),
    /未确认地址已提交/,
  );
  assert.equal(await page.evaluate(() => window.submits), 0);
});
test('input replacement before Enter cancels without submitting to a stale node', async (t) => {
  const page = await syntheticBrowser(t, () => {
    document.querySelector('#new').onclick = () => {
      const input = window.createAddress();
      input.addEventListener('input', () => input.replaceWith(input.cloneNode()));
    };
  });
  await assert.rejects(
    page.evaluate(() => window.openSettingsBrowser('http://127.0.0.1:12345/')),
    /地址栏已变化/,
  );
  assert.equal(await page.evaluate(() => window.submits), 0);
});
test('runtime cancellation and generation invalidation stop before Enter', async (t) => {
  for (const abort of [true, false]) {
    const page = await syntheticBrowser(t, () => {
      window.current = true;
      document.querySelector('#new').onclick = () => {
        const input = window.createAddress();
        input.addEventListener('input', () => {
          window.current = false;
          window.controller?.abort();
        });
      };
    });
    await assert.rejects(
      page.evaluate((abort) => {
        window.controller = abort ? new AbortController() : null;
        return window.openSettingsBrowser('http://127.0.0.1:12345/', {
          signal: window.controller?.signal,
          isCurrent: () => window.current,
        });
      }, abort),
      /取消|aborted/,
    );
    assert.equal(await page.evaluate(() => window.submits), 0);
  }
});
test('missing chat identity restores split before resolving the source', async (t) => {
  const page = await syntheticBrowser(t, () => {
    document.querySelector('[data-conversation-id]').removeAttribute('data-conversation-id');
    const split = document.createElement('button');
    split.setAttribute('aria-label', '进入分屏视图');
    split.setAttribute('aria-pressed', 'false');
    split.textContent = 'Split';
    split.onclick = () => {
      document
        .querySelector('.thread-scroll-container')
        .parentElement.setAttribute('data-conversation-id', 'fixture-A');
      split.setAttribute('aria-pressed', 'true');
    };
    document.body.append(split);
  });
  assert.deepEqual(
    await page.evaluate(() => window.openSettingsBrowser('http://127.0.0.1:12345/')),
    { status: 'submitted' },
  );
});

test('a newly committed settings document can replace its blank address node and panel identity', async (t) => {
  const page = await syntheticBrowser(t, () => {
    document.querySelector('#new').onclick = () => {
      const input = window.createAddress('blank');
      input.onkeydown = (e) => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        const target = input.value;
        input.closest('[data-tab-id]').remove();
        const actual = window.createAddress('actual');
        actual.value = target;
      };
    };
  });
  const key = '8963c82b-0dc2-4bb4-8cba-cb5ea81213bc';
  assert.deepEqual(
    await page.evaluate(
      (tabKey) =>
        window.openSettingsBrowser('http://127.0.0.1:12345/?open=sites#token=fixture', { tabKey }),
      key,
    ),
    { status: 'submitted', tabKey: key },
  );
  const submitted = new URL(await page.locator('[data-tab-id="actual"] input').inputValue());
  assert.equal(submitted.searchParams.get('settings-tab'), key);
  assert.equal(submitted.searchParams.get('open'), 'sites');
  assert.equal(submitted.hash, '#token=fixture');
});
