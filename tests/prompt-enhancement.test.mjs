/* [INPUT]: Real composer adapter and controlled async model replies in an isolated browser.
 * [OUTPUT]: Explicit optimize/restore, cancellation, draft/session/IME protection and event-driven remounting.
 * [POS]: Synthetic drafts only; does not send messages or use a paid model.
 * [PROTOCOL]: Keep tests/AGENTS.md in sync. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { useFileBrowser } from './file-browser.mjs';

const getBrowser = useFileBrowser();
const bundle = (
  await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
import {installPromptEnhancer} from './ui/codex/prompt-enhancement.js';import {rawComposerText} from './ui/codex/composer.js';window.readDraft=()=>rawComposerText(document.querySelector('textarea,[contenteditable]'));
window.calls=[];window.replies=[];window.session='one';window.enabled=true;
window.targetReads=0;window.setup=()=>installPromptEnhancer({isEnabled:()=>window.enabled,getTarget:()=>{window.targetReads++;return {id:window.session,root:document.querySelector('main'),scope:document.querySelector('main'),composer:document.querySelector('textarea,[contenteditable]')}} ,request:(path,payload)=>{window.calls.push({path,payload});return new Promise(resolve=>window.replies.push(resolve));}});window.setup();
`,
    },
    bundle: true,
    write: false,
    define: { PALBOO_DEVELOPMENT: 'true' },
  })
).outputFiles[0].text;

test('quiet pages and unrelated stream mutations do not recheck the composer', async (t) => {
  const page = await (await getBrowser()).newPage();
  t.after(() => page.close());
  await page.setContent(
    '<article></article><main><div data-codex-composer-root><div contenteditable="true">Draft</div><button aria-label="Send">Send</button></div></main>',
  );
  await page.addScriptTag({ content: bundle });
  const optimize = page.getByRole('button', { name: '优化提示词' });
  await optimize.waitFor();
  const reads = await page.evaluate(() => window.targetReads);
  await page.evaluate(async () => {
    for (let i = 0; i < 12; i++) {
      document.querySelector('article').append(document.createElement('p'));
      await new Promise(requestAnimationFrame);
    }
  });
  await page.waitForTimeout(320);
  assert.equal(await page.evaluate(() => window.targetReads), reads);

  // Opening a Palboo surface can reparent its tabs or editors and move focus.
  // None of those actions change which official composer owns the draft.
  const rechecks = await page.evaluate(async () => {
    const frame = () => new Promise(requestAnimationFrame);
    const before = window.targetReads;
    const reads = [];
    for (const attribute of [
      'data-palboo-launcher',
      'data-palboo-dock',
      'data-companion-stepwise-root',
      'data-palboo-features-root',
    ]) {
      const surface = document.createElement('section');
      surface.setAttribute(attribute, 'true');
      const button = document.createElement('button');
      surface.append(button, document.createElement('textarea'));
      document.body.append(surface);
      button.focus();
      button.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
      await frame();
      await frame();
      surface.remove();
      await frame();
      await frame();
      reads.push(window.targetReads - before);
    }
    return reads;
  });
  assert.deepEqual(rechecks, [0, 0, 0, 0], 'Palboo surface changes do not rescan the host editor');

  await page.evaluate(() => {
    document.querySelector('[contenteditable]').textContent = '';
  });
  await page.waitForFunction(
    () =>
      document.querySelector('[data-palboo-prompt]').shadowRoot.querySelector('button').disabled,
  );
  await page.evaluate(() => {
    window.session = 'two';
    document.querySelector('main').innerHTML =
      '<div data-codex-composer-root><div contenteditable="true">Next draft</div><button aria-label="Send">Send</button></div>';
  });
  await optimize.waitFor();
  assert.equal(await optimize.isEnabled(), true);
  assert.equal(await optimize.count(), 1);
});

test('optimize and restore protect drafts, sessions, IME and cancellation without sending', async () => {
  const page = await (await getBrowser()).newPage();
  try {
    await page.clock.install();
    await page.setContent(
      '<main data-codex-composer-root><textarea aria-label="草稿"></textarea></main>',
    );
    await page.addScriptTag({ content: bundle });
    const editor = page.getByLabel('草稿'),
      optimize = () => page.getByRole('button', { name: '优化提示词', exact: true });
    assert.equal(await optimize().isDisabled(), true);
    const control = page.locator('[data-palboo-prompt] button');
    const firstButton = await control.elementHandle();
    assert.equal(await control.count(), 1);
    const original = '只讨论，不执行。\n保留 $&、$1 和 "引号"。';
    await editor.fill(original);
    await optimize().click();
    assert.equal(await page.getByRole('button', { name: '取消优化' }).count(), 1);
    const messages = page.locator('[data-palboo-prompt][role]:visible');
    assert.equal(await messages.count(), 0);
    assert.equal(
      await page.evaluate(() =>
        window.__palbooPromptEnhancer.verify(window.calls[0].payload.requestId),
      ),
      true,
    );
    assert.equal(await page.evaluate(() => window.calls[0].payload.text), original);
    await page.evaluate(() =>
      window.replies.shift()({ prompt: '请仅讨论方案，不执行操作。\n保留 $&、$1 和 "引号"。' }),
    );
    await page.getByRole('button', { name: '恢复原提示词' }).waitFor();
    assert.equal(await control.count(), 1);
    assert.equal(await control.evaluate((node, initial) => node === initial, firstButton), true);
    assert.equal(await control.locator('svg').getAttribute('data-icon'), 'return');
    assert.equal((await control.textContent()).trim(), '');
    await page.getByRole('button', { name: '恢复原提示词' }).click();
    assert.equal(await editor.inputValue(), original);
    assert.equal(await control.locator('svg').getAttribute('data-icon'), 'prompt-improve');
    assert.equal(
      await page.evaluate(() => window.calls.length),
      1,
      'restore does not request a model',
    );
    await optimize().click();
    await page.evaluate(() => window.replies.shift()({ prompt: '第二次优化' }));
    await page.getByRole('button', { name: '恢复原提示词' }).waitFor();
    await editor.fill('优化后手动编辑');
    assert.equal(await optimize().count(), 1);
    assert.equal(await page.getByRole('button', { name: '恢复原提示词' }).count(), 0);
    assert.equal(await control.count(), 1);
    await optimize().click();
    await editor.fill('我正在继续编辑');
    assert.equal(
      await page.evaluate(() =>
        window.__palbooPromptEnhancer.verify(window.calls.at(-1).payload.requestId),
      ),
      false,
    );
    await page.evaluate(() => window.replies.shift()({ prompt: '过期结果' }));
    assert.equal(await editor.inputValue(), '我正在继续编辑');
    assert.equal(await messages.count(), 0);
    await optimize().click();
    await page.getByRole('button', { name: '取消优化' }).click();
    await page.evaluate(() => window.replies.shift()({ prompt: '已取消结果' }));
    assert.equal(await editor.inputValue(), '我正在继续编辑');
    assert.equal(await messages.count(), 0);
    await optimize().click();
    await page.evaluate(() => window.replies.shift()({ prompt: '我正在继续编辑' }));
    await optimize().waitFor();
    assert.equal(await messages.count(), 0);
    await optimize().click();
    await page.evaluate(() => (window.session = 'two'));
    await page.evaluate(() => window.replies.shift()({ prompt: '错误会话' }));
    assert.equal(await editor.inputValue(), '我正在继续编辑');
    await page.clock.runFor(350);
    await optimize().click();
    await page.evaluate(() => {
      const old = document.querySelector('textarea');
      const next = old.cloneNode();
      next.value = '新输入框';
      old.replaceWith(next);
      window.replies.shift()({ prompt: '旧输入框结果' });
    });
    assert.equal(await editor.inputValue(), '新输入框');
    await page.clock.runFor(350);
    await editor.dispatchEvent('compositionstart');
    assert.equal(await optimize().isDisabled(), true);
    await editor.dispatchEvent('compositionend');
    assert.equal(await optimize().isEnabled(), true);
    await optimize().click();
    const retry = page.getByRole('alert').filter({ hasText: '请再点「优化提示词」' });
    await page.evaluate(() => window.replies.shift()({ error: '模拟服务失败' }));
    await retry.waitFor();
    const card = page.locator('body > .palboo-feedback-center > .palboo-feedback');
    assert.equal(await card.getByRole('alert').count(), 1);
    await card.locator('.palboo-feedback-dismiss').click();
    assert.equal(await retry.count(), 0);
    assert.equal(await page.getByText('模拟服务失败').count(), 0);
    assert.equal(await editor.inputValue(), '新输入框');
    await optimize().click();
    await page.evaluate(() => window.replies.shift()({ prompt: '' }));
    await retry.waitFor();
    assert.equal(await card.count(), 1);
    await page.evaluate(() => window.setup());
    assert.equal(await optimize().count(), 1);
    await page.evaluate(() => {
      window.__palbooPromptEnhancer.destroy();
      document.querySelector('textarea').outerHTML =
        '<div contenteditable="true" aria-label="草稿"><p>第一行</p><p>第二行 $&</p></div>';
      window.setup();
    });
    await optimize().click();
    assert.equal(await page.evaluate(() => window.calls.at(-1).payload.text), '第一行\n第二行 $&');
    await page.evaluate(() => window.replies.shift()({ prompt: '优化第一行\n保留第二行 $&' }));
    await page.getByRole('button', { name: '恢复原提示词' }).click();
    assert.equal(await page.evaluate(() => window.readDraft()), '第一行\n第二行 $&');
    await page.evaluate(() => {
      document.querySelector('[contenteditable]').innerHTML =
        '文本 <span contenteditable="false">引用</span>';
    });
    await optimize().click();
    await page.getByRole('alert').filter({ hasText: '请用纯文本草稿优化' }).waitFor();
    assert.equal(await page.evaluate(() => window.replies.length), 0);
    assert.equal(await optimize().getAttribute('title'), '优化提示词');
    await page.evaluate(() => window.__palbooPromptEnhancer.destroy());
    assert.equal(await page.locator('[data-palboo-prompt]').count(), 0);
  } finally {
    await page.close();
  }
});

test('partial prompt replacement offers the original even when the host clears the editor', async (t) => {
  const page = await (await getBrowser()).newPage();
  t.after(() => page.close());
  await page.setViewportSize({ width: 300, height: 240 });
  await page.setContent(
    '<main data-codex-composer-root data-feedback-host style="position:relative;min-height:150px"><textarea aria-label="草稿"></textarea></main>',
  );
  await page.addScriptTag({ content: bundle });
  const draft = page.getByLabel('草稿');
  await draft.fill('原始草稿');
  await page.getByRole('button', { name: '优化提示词' }).click();
  assert.equal(
    await page.getByRole('button', { name: '取消优化' }).getAttribute('aria-busy'),
    'true',
  );
  assert.equal(await page.locator('[data-palboo-prompt][role]:visible').count(), 0);
  await draft.evaluate((editor) => {
    editor.addEventListener('input', () => (editor.value = ''), { once: true });
    window.replies.shift()({ prompt: '合成结果' });
  });
  await page.getByRole('alert').filter({ hasText: '取回原文' }).waitFor();
  const recoveryCard = page.locator('main > .palboo-feedback-center .palboo-feedback');
  assert.equal(await recoveryCard.getByRole('alert').count(), 1);
  await recoveryCard.locator('.palboo-feedback-dismiss').click();
  assert.equal(await recoveryCard.count(), 0);
  assert.equal(await draft.inputValue(), '');
  const restore = page.getByRole('button', { name: '恢复原提示词' });
  await restore.focus();
  await page.keyboard.press('Space');
  assert.equal(await draft.inputValue(), '原始草稿');
  assert.equal(await page.getByRole('alert').count(), 0);
  assert.equal(await page.evaluate(() => window.calls.length), 1);
});

test('multiline editor DOM keeps line boundaries and empty lines through optimize and restore', async () => {
  const page = await (await getBrowser()).newPage();
  try {
    await page.setContent(
      '<main data-codex-composer-root><div contenteditable="true" aria-label="草稿" style="white-space:pre-wrap"></div><div style="display:flex;align-items:center"><span id="native"><button></button></span></div></main>',
    );
    await page.addScriptTag({ content: bundle });
    const cases = [
      ['裸文本与 DIV', 'first<div>second</div>', 'first\nsecond'],
      ['DIV 与裸文本', '<div>first</div>second', 'first\nsecond'],
      ['多个 P', '<p>first</p><p>second</p>', 'first\nsecond'],
      ['中间空行', 'first<div><br></div><div>second</div>', 'first\n\nsecond'],
      ['首尾空行', '<p><br></p><p>first</p><p><br></p><p><br></p>', '\nfirst\n\n'],
      ['连续 BR', 'first<br><br>second', 'first\n\nsecond'],
      ['末尾 BR 占位', 'first<br><br><br>', 'first\n\n'],
      ['ProseMirror 硬换行', '<p>first<br><br class="ProseMirror-trailingBreak"></p>', 'first\n'],
      ['内联格式与 BR', '<p><strong>first<br></strong><em>second</em></p>', 'first\nsecond'],
      ['嵌套容器', '<div><p>first</p><p><br></p><p>second</p></div>', 'first\n\nsecond'],
      ['原始文本换行', '\nfirst\n\nsecond\n\n', '\nfirst\n\nsecond\n\n'],
      ['代码与特殊字符', '<pre>  $&amp;\n\n$1\n</pre>', '  $&\n\n$1\n'],
    ];
    for (const [index, [name, html, original]] of cases.entries()) {
      const nativeLabel = ['听写', 'Dictate', '发送消息', 'Send message'][index % 4];
      const size = [28, 32, 36][index % 3];
      await page.evaluate(
        ({ html, nativeLabel, size, index }) => {
          window.__palbooPromptEnhancer.destroy();
          document.querySelector('[contenteditable]').innerHTML = html;
          const wrapper = document.querySelector('#native');
          wrapper.style.display = index % 2 ? 'contents' : 'flex';
          const action = wrapper.querySelector('button');
          action.setAttribute('aria-label', nativeLabel);
          action.style.cssText = `height:${size}px;width:${size}px`;
          window.setup();
        },
        { html, nativeLabel, size, index },
      );
      const button = page.locator('[data-palboo-prompt] button');
      const originalButton = await button.elementHandle();
      async function checkButton(icon) {
        const actual = await button.evaluate((node, first) => {
          const r = node.getBoundingClientRect();
          const native = document.querySelector('#native button').getBoundingClientRect();
          return {
            same: node === first,
            text: node.textContent.trim(),
            icon: node.querySelector('svg')?.dataset.icon,
            size: [r.width, r.height],
            aligned:
              Math.abs(r.y + r.height / 2 - native.y - native.height / 2) <= 1 &&
              r.right <= native.left,
          };
        }, originalButton);
        assert.deepEqual(
          actual,
          { same: true, text: '', icon, size: [size, size], aligned: true },
          JSON.stringify({ name, nativeLabel, size, icon }),
        );
      }
      await checkButton('prompt-improve');
      assert.equal(await page.evaluate(() => window.readDraft()), original, name);
      await page.getByRole('button', { name: '优化提示词', exact: true }).click();
      assert.equal(await page.evaluate(() => window.calls.at(-1).payload.text), original, name);
      await page.evaluate(() => window.replies.shift()({ prompt: '改写第一行\n\n改写第二行' }));
      await page.getByRole('button', { name: '恢复原提示词' }).waitFor();
      await checkButton('return');
      assert.equal(await page.evaluate(() => window.readDraft()), '改写第一行\n\n改写第二行', name);
      await page.getByRole('button', { name: '恢复原提示词' }).click();
      await page.getByRole('button', { name: '优化提示词', exact: true }).waitFor();
      await checkButton('prompt-improve');
      await originalButton.dispose();
      assert.equal(await page.evaluate(() => window.readDraft()), original, `${name}还原`);
    }
    await page.evaluate(() => {
      document.querySelector('[contenteditable]').innerHTML =
        '<ul><li>first</li><li>second</li></ul><p>third</p>';
    });
    assert.equal(await page.evaluate(() => window.readDraft()), 'first\nsecond\nthird');
    for (const html of ['', '<br>', '<p><br></p>', '<div><br></div>']) {
      await page.evaluate((html) => {
        document.querySelector('[contenteditable]').innerHTML = html;
        window.setup();
      }, html);
      assert.equal(await page.evaluate(() => window.readDraft()), '', '空编辑器占位不算正文');
      assert.equal(
        await page.getByRole('button', { name: '优化提示词', exact: true }).isDisabled(),
        true,
      );
    }
  } finally {
    await page.close();
  }
});

test('browser-created Enter and Shift+Enter drafts round-trip without losing empty lines', async () => {
  for (const key of ['Enter', 'Shift+Enter']) {
    const page = await (await getBrowser()).newPage();
    try {
      await page.setContent('<main><div contenteditable="true" aria-label="草稿"></div></main>');
      await page.addScriptTag({ content: bundle });
      const editor = page.getByLabel('草稿');
      await editor.pressSequentially('first');
      await editor.press(key);
      await editor.press(key);
      await editor.pressSequentially('second');
      await editor.press(key);
      const original = 'first\n\nsecond\n';
      assert.equal(await page.evaluate(() => window.readDraft()), original, key);
      await page.getByRole('button', { name: '优化提示词', exact: true }).click();
      assert.equal(await page.evaluate(() => window.calls.at(-1).payload.text), original, key);
      await page.evaluate(() => window.replies.shift()({ prompt: 'rewritten\n\ntext' }));
      await page.getByRole('button', { name: '恢复原提示词' }).click();
      assert.equal(await page.evaluate(() => window.readDraft()), original, `${key}还原`);
    } finally {
      await page.close();
    }
  }
});

test('disabling prompt enhancement removes its control and invalidates pending requests', async () => {
  const page = await (await getBrowser()).newPage();
  try {
    await page.setContent(
      '<main data-codex-composer-root><textarea aria-label="草稿"></textarea></main>',
    );
    await page.addScriptTag({ content: bundle });
    await page.getByLabel('草稿').fill('保留的草稿');
    await page.getByRole('button', { name: '优化提示词', exact: true }).click();
    assert.equal(
      await page.evaluate(() => {
        const previous = window.__palbooPromptEnhancer;
        previous.destroy();
        return previous.verify(window.calls[0].payload.requestId);
      }),
      false,
    );
    await page.waitForFunction(() => !document.querySelector('[data-palboo-prompt]'));
    await page.evaluate(() => window.replies.shift()({ prompt: '已停用的迟到结果' }));
    assert.equal(await page.getByLabel('草稿').inputValue(), '保留的草稿');
    await page.evaluate(() => window.setup());
    await page.getByRole('button', { name: '优化提示词', exact: true }).waitFor();
  } finally {
    await page.close();
  }
});

test('input target works without model capabilities and rejects duplicate chat identities', async () => {
  const { readFile } = await import('node:fs/promises');
  const page = await (await getBrowser()).newPage();
  try {
    await page.setContent(
      '<main data-conversation-id="chat-a"><div class="thread-scroll-container" style="height:300px">Synthetic chat</div><textarea style="width:400px;height:80px"></textarea></main>',
    );
    await page.addScriptTag({ content: await readFile('ui/codex/model.js', 'utf8') });
    assert.equal(
      await page.evaluate(() => window.__palbooModelControl.inputTarget()?.id),
      'chat-a',
    );
    await page.evaluate(() => document.body.append(document.querySelector('main').cloneNode(true)));
    assert.equal(await page.evaluate(() => window.__palbooModelControl.inputTarget()), null);
    await page.evaluate(() => {
      document.querySelector('main:last-child').remove();
      document.querySelector('main').dataset.conversationId = 'chat-b';
    });
    assert.equal(
      await page.evaluate(() => window.__palbooModelControl.inputTarget()?.id),
      'chat-b',
    );
    await page.evaluate(() => {
      document.body.innerHTML =
        '<main><div data-codex-composer-root><div data-codex-composer contenteditable="true" style="width:400px;height:80px">New draft</div></div></main>';
    });
    const before = await page.evaluate(() => window.__palbooModelControl.inputTarget()?.id);
    assert.match(before, /^draft:/);
    await page.evaluate(() =>
      document
        .querySelector('[data-codex-composer-root]')
        .replaceWith(document.querySelector('[data-codex-composer-root]').cloneNode(true)),
    );
    assert.notEqual(
      await page.evaluate(() => window.__palbooModelControl.inputTarget()?.id),
      before,
    );
  } finally {
    await page.close();
  }
});
