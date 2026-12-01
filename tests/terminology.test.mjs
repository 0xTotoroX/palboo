/* [INPUT]: 纯匹配器、真实术语显示模块与合成聊天。
 * [OUTPUT]: 可见范围增量绘制和遍历计数、历史定位、跨节点标注、掌握过滤、异步取消和样式截图。
 * [POS]: 隔离浏览器验收，不访问真实聊天或模型。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { mkdir, writeFile } from 'node:fs/promises';
import { createMatcher } from '../ui/terminology/matcher.js';
const term = {
  id: 'TERM-1',
  name: '竞态条件',
  english: 'Race Condition',
  definition: '多个操作的完成顺序不可预测，较早发出的请求可能较晚返回，覆盖当前结果。',
  aliases: ['竞态'],
  category: ['程序基础', '并发'],
  source: '',
  example: '',
};
test('matches longest labels, word boundaries, aliases and mastered concepts', () => {
  const match = createMatcher([
    term,
    { ...term, id: 'TERM-2', name: '接口', english: 'API', aliases: [] },
  ]);
  assert.equal(match('竞态条件和竞态，race condition 和 Capital API').length, 4);
  assert.equal(createMatcher([term], ['TERM-1'])('竞态条件 Race Condition 竞态').length, 0);
  assert.equal(
    createMatcher([term, { ...term, id: 'other', name: '其他', aliases: ['竞态'] }])('竞态').length,
    0,
  );
});
const bundle = (
  await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `import {installTerminology} from './ui/terminology/host.js';
window.state={preferences:{enabled:true,semantic:false,autoExpand:false,cardStyle:'plain',mastered:[],revision:0},entries:[${JSON.stringify(term)}]};window.calls=[];window.exchangeReads=0;Object.defineProperty(window,'session',{get:()=>document.querySelector('main')?.dataset.sessionId,set:id=>document.querySelector('main').dataset.sessionId=id});window.session='one';window.answer='这是竞态条件。';window.semanticReply=null;window.busyReads=0;
window.setup=()=>installTerminology({getRoot:()=>document.querySelector('main'),getSessionId:()=>window.session,isBusy:()=>{window.busyReads++;return !!window.busy;},getExchange:()=>(window.exchangeReads++,{complete:window.complete,turnKeys:[window.turnKey || 'one'],title:'合成聊天',question:'旧请求回来覆盖新页面，该怎么处理？',answer:window.answer}),request:async(path,payload)=>{window.calls.push({path,payload});if(path.endsWith('/analyze'))return new Promise(r=>window.semanticReply=r);if (payload.action === 'state' && window.holdNextState) {
  window.holdNextState = false;
  await new Promise(resolve => {window.releaseState = resolve;});
}
if(payload.action==='master')window.state.preferences.mastered.push(payload.id);return structuredClone(window.state);}});window.setup();`,
    },
    bundle: true,
    format: 'iife',
    write: false,
  })
).outputFiles[0].text;
let browser;
test.before(async () => {
  browser = await chromium.launch({ headless: true });
});
test.after(() => browser?.close());

test('hover, style, mastery, navigation and cleanup preserve host content', async () => {
  const page = await browser.newPage({ viewport: { width: 1050, height: 720 } });
  try {
    await page.clock.install();
    await page.setContent(
      '<main style="margin:100px;font:18px/1.7 system-ui"><p>这里出现竞态<strong>条件</strong>，请查看。</p><p>旧请求回来覆盖新页面，该怎么处理？</p><pre>竞态条件</pre><textarea>未发送草稿：竞态条件</textarea></main>',
    );
    const before = await page.locator('main').innerHTML();
    await page.addScriptTag({ content: bundle });
    await page.waitForFunction(() => CSS.highlights.get('palboo-terms')?.size === 1);
    const point = await page.evaluate(() => {
      const range = [...CSS.highlights.get('palboo-terms')][0];
      const r = range.getBoundingClientRect();
      return { x: r.x + 6, y: r.y + 6 };
    });
    await page.mouse.move(point.x, point.y);
    await page.getByRole('dialog', { name: '竞态条件释义' }).waitFor();
    assert.equal(await page.locator('main').innerHTML(), before);
    for (const style of ['plain', 'frost']) {
      await page.evaluate(async (style) => {
        window.state.preferences.cardStyle = style;
        await window.__palbooTerminology.refresh();
      }, style);
      await page.mouse.move(5, 5);
      await page.mouse.move(point.x, point.y);
      await page.getByRole('dialog').waitFor();
      assert.equal(await page.locator('.term-card').getAttribute('data-style'), 'attached');
      assert.equal(
        await page.locator('.term-card').getAttribute('data-material'),
        style === 'frost' ? 'frosted' : 'matte',
      );
    }
    await page.getByRole('button', { name: '已掌握，不再提示' }).click();
    await page.waitForFunction(() => CSS.highlights.get('palboo-terms')?.size === 0);
    assert.equal(await page.locator('textarea').inputValue(), '未发送草稿：竞态条件');
    await page.evaluate(async () => {
      window.state.preferences.mastered = [];
      window.state.preferences.semantic = true;
      await window.__palbooTerminology.refresh();
    });
    assert.equal(
      await page.evaluate(() => window.__palbooTerminology.startAnalysis(window.session)),
      true,
    );
    await page.waitForFunction(() => window.semanticReply !== null);
    const id = await page.evaluate(
      () => window.calls.find((c) => c.path.endsWith('/analyze')).payload.requestId,
    );
    assert.equal(await page.evaluate((id) => window.__palbooTerminology.verify(id), id), true);
    await page.evaluate(() => {
      window.session = 'two';
      document.querySelector('main').innerHTML = '<p>另一个聊天</p>';
      window.answer = '新回答';
    });
    assert.equal(await page.evaluate((id) => window.__palbooTerminology.verify(id), id), false);
    await page.evaluate(() =>
      window.semanticReply({ matches: [{ id: 'TERM-1', quote: '旧请求回来覆盖新页面' }] }),
    );
    await page.clock.runFor(1100);
    assert.equal(await page.getByRole('dialog').count(), 0);
    await page.evaluate(() => window.__palbooTerminology.destroy());
    assert.equal(await page.locator('[data-buddy-terms]').count(), 0);
    assert.equal(await page.evaluate(() => CSS.highlights.has('palboo-terms')), false);
  } finally {
    await page.close();
  }
});

test('term navigation targets the latest current-chat range and rejects stale contexts', async () => {
  const page = await browser.newPage({
    reducedMotion: 'reduce',
    viewport: { width: 1100, height: 800 },
  });
  try {
    await page.setContent(`<main style="height:360px;width:600px;overflow:auto;zoom:1.25">
      <p>先前的竞态条件。</p><div style="height:1000px"></div>
      <p id="latest">这里的竞态<strong>条件</strong>需要定位。</p><div style="height:800px"></div>
      <textarea>未发送草稿：竞态条件</textarea></main>
      <aside style="height:80px;overflow:auto"><div style="height:500px">另一个面板</div></aside>`);
    const original = await page.locator('main').innerHTML();
    await page.addScriptTag({ content: bundle });
    await page.waitForFunction(() => CSS.highlights.get('palboo-terms')?.size === 1);
    const locate = (context = 'one', id = 'TERM-1') =>
      page.evaluate(({ context, id }) => window.__palbooTerminology.locate(id, context), {
        context,
        id,
      });
    assert.equal(await locate('old-chat'), false);
    assert.equal(await locate('one', 'missing'), false);
    assert.equal(await page.locator('main').evaluate((n) => n.scrollTop), 0);
    assert.equal(await locate(), true);
    const position = await page.evaluate(() => {
      const main = document.querySelector('main');
      const bounds = main.getBoundingClientRect();
      const highlight = [...CSS.highlights.get('palboo-terms-located')][0];
      const rect = highlight.getBoundingClientRect();
      return {
        top: rect.top,
        bottom: rect.bottom,
        min: bounds.top,
        max: bounds.bottom,
        latest: document.querySelector('#latest').contains(highlight.startContainer),
        other: document.querySelector('aside').scrollTop,
      };
    });
    assert.equal(position.latest, true);
    assert.ok(position.top > position.min && position.bottom < position.max);
    assert.equal(position.other, 0);
    assert.equal(await page.locator('main').innerHTML(), original);
    assert.equal(await page.locator('textarea').inputValue(), '未发送草稿：竞态条件');
    await page.evaluate(async () => {
      window.state.preferences.mastered = ['TERM-1'];
      await window.__palbooTerminology.refresh();
    });
    assert.equal(await page.evaluate(() => CSS.highlights.get('palboo-terms').size), 0);
    assert.equal(await locate(), true, 'mastered terms remain explicitly navigable');
    await page.evaluate(async () => {
      window.session = 'two';
      window.state.preferences.semantic = true;
      await window.__palbooTerminology.refresh();
    });
    assert.equal(
      await locate(),
      false,
      'previous chat identity is rejected even with the same DOM',
    );
    assert.equal(
      await locate('two'),
      false,
      'semantic mode never falls back to an unverified name',
    );
    await page.evaluate(() => window.__palbooTerminology.destroy());
    assert.equal(await page.evaluate(() => CSS.highlights.has('palboo-terms-located')), false);
  } finally {
    await page.close();
  }
});

test('dark term marks remain visible and follow the host theme without recoloring text', async () => {
  const page = await browser.newPage({ colorScheme: 'light' });
  try {
    await page.setContent(
      '<main style="margin:80px;font:20px/1.8 system-ui"><p>这里出现竞态条件，请查看。</p></main>',
    );
    const original = await page.locator('main').innerHTML();
    await page.evaluate(() => {
      window.hostAppearance = {
        theme: 'dark',
        colors: { text: '#ffffff', accent: '#a67df2', 'surface-opaque': '#2d2d2d' },
      };
      window.__companionFloatingPanel = { panelAppearance: () => window.hostAppearance };
    });
    await page.addScriptTag({ content: bundle });
    await page.waitForFunction(() => CSS.highlights.get('palboo-terms')?.size === 1);
    for (const theme of ['dark', 'light', 'dark']) {
      await page.evaluate((theme) => {
        window.hostAppearance.theme = theme;
        document.body.style.background = theme === 'dark' ? '#2d2d2d' : '#ffffff';
        document.body.style.color = theme === 'dark' ? '#ffffff' : '#202020';
      }, theme);

      const metrics = await page.locator('main p').evaluate((node) => {
        const style = getComputedStyle(node, '::highlight(palboo-terms)');
        const active = getComputedStyle(node, '::highlight(palboo-terms-active)');
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        const ctx = canvas.getContext('2d');
        const luminance = (rgb) =>
          [...rgb].slice(0, 3).reduce((sum, value, i) => {
            const c = value / 255;
            return (
              sum +
              (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4) *
                [0.2126, 0.7152, 0.0722][i]
            );
          }, 0);
        const contrast = (mark) => {
          ctx.clearRect(0, 0, 1, 1);
          for (const color of [
            getComputedStyle(document.body).backgroundColor,
            mark.backgroundColor,
          ]) {
            ctx.fillStyle = color;
            ctx.fillRect(0, 0, 1, 1);
          }
          const background = luminance(ctx.getImageData(0, 0, 1, 1).data);
          ctx.fillStyle = mark.textDecorationColor;
          ctx.fillRect(0, 0, 1, 1);
          const line = luminance(ctx.getImageData(0, 0, 1, 1).data);
          return (Math.max(line, background) + 0.05) / (Math.min(line, background) + 0.05);
        };
        return {
          normal: contrast(style),
          active: contrast(active),
          color: style.color,
          text: getComputedStyle(node).color,
          shadow: style.textShadow,
          activeShadow: active.textShadow,
          thickness: parseFloat(style.textDecorationThickness),
          originalShadow: getComputedStyle(node).textShadow,
        };
      });
      assert.equal(metrics.color, metrics.text, 'highlight keeps the original text color');
      assert.notEqual(metrics.shadow, 'none', 'term strokes remain bold without hovering');
      assert.notEqual(metrics.activeShadow, 'none', 'hover keeps bold term strokes');
      assert.equal(metrics.originalShadow, 'none', 'unmarked text keeps its original weight');
      assert.ok(metrics.thickness >= 2.5, 'term underline is visibly thicker');
      if (theme === 'dark') {
        assert.ok(metrics.normal >= 3, `dark underline contrast ${metrics.normal.toFixed(2)} < 3`);
        assert.ok(metrics.active >= 3, `dark active contrast ${metrics.active.toFixed(2)} < 3`);
        await mkdir('target/reports/terminology', { recursive: true });
        await writeFile(
          'target/reports/terminology/dark-contrast.json',
          JSON.stringify(metrics, null, 2),
        );
      }
      const range = await page.evaluate(() => {
        const r = [...CSS.highlights.get('palboo-terms')][0].getBoundingClientRect();
        return { x: r.x + 5, y: r.y + 5 };
      });
      await page.mouse.move(range.x, range.y);
      await page.getByRole('dialog', { name: '竞态条件释义' }).waitFor();
      assert.equal(await page.locator('main').innerHTML(), original);
      await page.screenshot({ path: `target/reports/terminology/marks-${theme}.png` });
    }
  } finally {
    await page.close();
  }
});

test('render current card styles without removed note variant', async () => {
  const result = (
    await build({
      stdin: {
        resolveDir: process.cwd(),
        contents: `import {cardStyles,createCard} from './ui/terminology/card.js';document.querySelector('style').textContent+=cardStyles;for(const [id,label] of [['plain','A · 简洁白卡'],['frost','B · 磨砂卡']]){const section=document.createElement('section');const title=document.createElement('h2');title.textContent=label;section.append(title,createCard(${JSON.stringify(term)},{preferences:{cardStyle:id},semantic:true}));document.querySelector('main').append(section);}`,
      },
      bundle: true,
      format: 'iife',
      write: false,
    })
  ).outputFiles[0].text;
  const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>术语卡片样式</title><style>body{margin:0;background:#f2f3f5;color:#282a30;font-family:system-ui}h1{font-size:24px;font-weight:600;margin:48px 42px 8px}body>p{margin:0 42px;color:#6c6e76}main{display:flex;gap:28px;padding:28px 42px 60px;flex-wrap:wrap}section{padding:12px;border-radius:24px;background:linear-gradient(155deg,#f0f2f5,#d9dce3,#f6f6f8)}h2{font-size:15px;font-weight:500;margin:0 0 24px}</style><h1>术语释义 · 卡片样式</h1><p>默认细下划线，悬停圈出原句；三种样式共用同一份释义。</p><main></main><script>${result}</script></html>`;
  await mkdir('target/reports/terminology', { recursive: true });
  await writeFile('target/reports/terminology/cards.html', html);
  const page = await browser.newPage({
    viewport: { width: 1280, height: 600 },
    deviceScaleFactor: 2,
  });
  try {
    await page.setContent(html);
    await page.waitForTimeout(180);
    await page.screenshot({ path: 'target/reports/terminology/cards.png' });
    assert.equal(await page.locator('.term-card').count(), 2);
  } finally {
    await page.close();
  }
});

test('semantic spans cross paragraphs, whitespace and formatting without reading editor or code', async () => {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `import {textIndex,semanticSpans} from './ui/terminology/text-ranges.js';window.inspect=()=>{const index=textIndex(document.querySelector('main'));const spans=semanticSpans(index.text,'连续输入期间 暂不执行，等停止输入片刻再发出请求。');return {text:index.text,spans:spans.map(s=>index.range(s.start,s.end).toString())};};`,
    },
    bundle: true,
    write: false,
  });
  const page = await browser.newPage();
  try {
    await page.setContent(
      '<main><p>连续<strong>输入</strong>期间</p><p>暂不执行，等停止输入片刻再发出请求。</p><code>秘密代码</code><p>虚拟<code>隔离</code> DOM</p><textarea>秘密草稿</textarea></main>',
    );
    await page.addScriptTag({ content: outputFiles[0].text });
    const value = await page.evaluate(() => window.inspect());
    assert.equal(value.spans.length, 1);
    assert.ok(value.spans[0].includes('停止输入'));
    assert.ok(!value.text.includes('秘密'));
    assert.ok(!value.text.includes('虚拟 DOM'));
  } finally {
    await page.close();
  }
});

test('semantic response paints a multi-paragraph phrase without a literal term and is cached', async () => {
  const page = await browser.newPage();
  try {
    await page.clock.install();
    await page.setContent(
      '<main style="margin:80px"><p>旧请求回来</p><p>覆盖新页面，该怎么处理？</p></main>',
    );
    await page.addScriptTag({ content: bundle });
    await page.evaluate(async () => {
      window.state.preferences.semantic = true;
      await window.__palbooTerminology.refresh();
    });
    assert.equal(
      await page.evaluate(() => window.__palbooTerminology.startAnalysis(window.session)),
      true,
    );
    await page.waitForFunction(() => window.semanticReply !== null);
    await page.evaluate(() =>
      window.semanticReply({
        matches: [{ id: 'TERM-1', quote: '旧请求回来 覆盖新页面，该怎么处理？' }],
      }),
    );
    await page.waitForFunction(() => CSS.highlights.get('palboo-terms')?.size === 1);
    const text = await page.evaluate(() => [...CSS.highlights.get('palboo-terms')][0].toString());
    assert.ok(text.includes('旧请求回来') && text.includes('覆盖新页面'));
    assert.ok(!text.includes('竞态条件'));
    await page.evaluate(() => window.__palbooTerminology.refresh());
    await page.clock.runFor(1300);
    assert.equal(
      await page.evaluate(
        () => window.calls.filter((c) => c.path === '/terminology/analyze').length,
      ),
      1,
    );
    await page.evaluate(() => window.__palbooTerminology.destroy());
  } finally {
    await page.close();
  }
});

test('long phrase popover anchors at entry, clamps to viewport and stays still for reading', async () => {
  const page = await browser.newPage({ viewport: { width: 1400, height: 700 } });
  try {
    await page.clock.install();
    const phrase = '多个操作的执行先后不可预测，最终结果随完成顺序变化';
    await page.setContent(
      `<main style="margin:100px;font:24px/1.8 system-ui"><p>${phrase}</p></main>`,
    );
    await page.addScriptTag({ content: bundle });
    await page.evaluate(async (phrase) => {
      window.state.entries[0].aliases = [phrase];
      await window.__palbooTerminology.refresh();
    }, phrase);
    await page.waitForFunction(() => CSS.highlights.get('palboo-terms')?.size === 1);
    const line = await page.evaluate(() => {
      const r = [...CSS.highlights.get('palboo-terms')][0].getBoundingClientRect();
      return { left: r.left, right: r.right, y: r.top + r.height / 2 };
    });
    const x = line.right - 15;
    const card = page.getByRole('dialog');
    for (const entry of [line.left + 8, (line.left + line.right) / 2, x]) {
      await page.mouse.move(entry, line.y);
      await card.waitFor();
      await page.waitForTimeout(270);
      assert.ok(
        Math.abs((await card.boundingBox()).x - entry) < 2,
        'card anchors to entry at ' + entry,
      );
      if (entry !== x) {
        await page.mouse.move(4, 4);
        await page.keyboard.press('Escape');
        await card.waitFor({ state: 'hidden' });
      }
    }
    const typography = await card.evaluate((c) => {
      const title = getComputedStyle(c.querySelector('strong'));
      const text = getComputedStyle(c.querySelector('p'));
      return {
        title: title.fontSize,
        text: text.fontSize,
        indent: text.textIndent,
        gap: text.marginTop,
        line: text.lineHeight,
      };
    });
    assert.deepEqual(typography, {
      title: '24px',
      text: '24px',
      indent: '48px',
      gap: '6px',
      line: '43.2px',
    });
    const next = x - 130;
    await page.mouse.move(next, line.y);
    await page.waitForTimeout(50);
    assert.ok(Math.abs((await card.boundingBox()).x - x) < 2);
    const before = await card.boundingBox();
    await page.getByRole('button', { name: '收藏术语', exact: true }).hover();
    await page.waitForTimeout(220);
    assert.deepEqual(await card.boundingBox(), before);
    await page.setViewportSize({ width: 780, height: 700 });
    await page.mouse.move(5, 5);
    await page.keyboard.press('Escape');
    const edge = await page.evaluate(() => {
      const r = [...CSS.highlights.get('palboo-terms')][0].getClientRects()[0];
      return { x: r.right - 5, y: r.top + r.height / 2 };
    });
    await page.mouse.move(edge.x, edge.y);
    await card.waitFor();
    await page.waitForTimeout(270);
    const bounded = await card.boundingBox();
    assert.ok(bounded.x >= 10 && bounded.x + bounded.width <= 771);
    for (const zoom of [1.3, 1.75, 1]) {
      await page.evaluate((zoom) => {
        const main = document.querySelector('main');
        main.style.zoom = zoom;
        main.style.fontFamily = 'Arial';
        main.style.fontWeight = '430';
        document.documentElement.style.setProperty('--font-ui-family', 'monospace');
        document.documentElement.style.setProperty('--text-base', '24px');
      }, zoom);
      await page.clock.runFor(1100);
      const styles = await card.evaluate((c) => {
        const body = getComputedStyle(c.querySelector('p')),
          title = getComputedStyle(c.querySelector('strong'));
        const rect = c.getBoundingClientRect();
        return {
          zoom: Number(getComputedStyle(c).zoom),
          font: body.fontFamily,
          weight: body.fontWeight,
          title: title.fontFamily,
          size: body.fontSize,
          indent: body.textIndent,
          gap: body.marginTop,
          line: body.lineHeight,
          right: rect.right,
          bottom: rect.bottom,
        };
      });
      assert.equal(styles.zoom, zoom);
      assert.equal(styles.font, 'Arial');
      assert.equal(styles.title, 'monospace');
      assert.equal(styles.weight, '430');
      assert.equal(styles.size, '24px');
      assert.equal(styles.indent, '48px');
      assert.equal(styles.gap, '6px');
      assert.ok(styles.right <= 771 && styles.bottom <= 691, JSON.stringify(styles));
    }

    await page.evaluate(() => window.__palbooTerminology.destroy());
  } finally {
    await page.close();
  }
});

test('hover card survives slow pointer transit, pending frames and unrelated chat updates', async () => {
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  try {
    await page.clock.install();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.setContent(
      '<main style="margin:100px;font:20px/1.8 system-ui"><p>这里出现竞态<strong>条件</strong>。</p><p id="stream">新的回答</p><textarea>保留草稿</textarea></main><button id="outside">其他操作</button>',
    );
    await page.addScriptTag({ content: bundle });
    await page.waitForFunction(() => CSS.highlights.get('palboo-terms')?.size === 1);
    const point = await page.evaluate(() => {
      const r = [...CSS.highlights.get('palboo-terms')][0].getBoundingClientRect();
      return { x: r.left + 8, y: r.top + r.height / 2, bottom: r.bottom };
    });
    await page.mouse.move(point.x, point.y);
    const card = page.getByRole('dialog');
    await card.waitFor();
    const original = await card.boundingBox();
    // 横跨文字到卡片的8px空隙，停留时间超过旧170ms关闭计时。
    await page.mouse.move(point.x, point.bottom + 6);
    await page.clock.runFor(600);
    assert.equal(await card.isVisible(), true);
    await page.mouse.move(original.x + 20, original.y + 35);
    await card.evaluate((c) => {
      window.retainedCard = c;
      // 重现同一帧先收到正文 move，再进入浮卡的事件顺序。
      document.dispatchEvent(new PointerEvent('pointermove', { clientX: 1, clientY: 1 }));
      c.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, composed: true }));
      document.getElementById('stream').append('继续输出');
    });
    await page.clock.runFor(750);
    assert.equal(await card.evaluate((c) => c === window.retainedCard), true);
    const stable = await card.boundingBox();
    assert.ok(Math.abs(stable.x - original.x) < 1 && Math.abs(stable.y - original.y) < 1);
    await card.locator('p').evaluate((p) => {
      const range = document.createRange();
      range.selectNodeContents(p);
      const selection = p.getRootNode().getSelection?.() || getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      document.getElementById('stream').append('，再次更新');
    });
    await page.clock.runFor(750);
    assert.equal(await card.evaluate((c) => c === window.retainedCard), true);
    assert.ok(
      await card.evaluate(
        (c) => (c.getRootNode().getSelection?.() || getSelection()).toString().length > 0,
      ),
    );
    const favorite = page.getByRole('button', { name: '收藏术语', exact: true });
    await favorite.focus();
    await page.mouse.move(4, 4);
    await page.clock.runFor(650);
    assert.equal(await card.isVisible(), true, 'keyboard focus protects an open card');
    await page.locator('#outside').focus();
    await card.waitFor({ state: 'hidden' });
    await page.mouse.move(point.x, point.y);
    await card.waitFor();
    await page.mouse.move(4, 4);
    await page.clock.runFor(200);
    assert.equal(await card.isVisible(), true, 'brief excursions receive a grace period');
    await page.mouse.move(point.x, point.y);
    await page.clock.runFor(500);
    assert.equal(await card.isVisible(), true, 'returning cancels dismissal');
    await page.mouse.move(4, 4);
    await card.waitFor({ state: 'hidden' });
    await page.keyboard.press('Alt+Shift+T');
    await card.waitFor();
    await page.keyboard.press('Escape');
    await card.waitFor({ state: 'hidden' });
    assert.equal(await page.locator('textarea').inputValue(), '保留草稿');
    await page.evaluate(() => window.__palbooTerminology.destroy());
    assert.equal(await page.locator('[data-buddy-terms]').count(), 0);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test('hover card follows small scrolls but closes for lost anchors, changed chats and disabling', async () => {
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  try {
    await page.setContent(
      '<main style="margin:100px;font:20px/1.8 system-ui;height:280px;overflow:auto"><p id="term">这里出现竞态条件。</p><div style="height:1800px"></div></main>',
    );
    await page.addScriptTag({ content: bundle });
    await page.waitForFunction(() => CSS.highlights.get('palboo-terms')?.size === 1);
    const card = page.getByRole('dialog');
    const open = async () => {
      await page.waitForFunction(() => CSS.highlights.get('palboo-terms')?.size === 1);
      const p = await page.evaluate(() => {
        const r = [...CSS.highlights.get('palboo-terms')][0].getBoundingClientRect();
        return { x: r.left + 6, y: r.top + r.height / 2 };
      });
      await page.mouse.move(4, 4);
      await page.mouse.move(p.x, p.y);
      await card.waitFor();
    };
    await open();
    const before = await card.boundingBox();
    await page.locator('main').evaluate((m) => {
      m.scrollTop = 5;
    });
    await page.waitForTimeout(80);
    assert.equal(await card.isVisible(), true);
    assert.ok(Math.abs((await card.boundingBox()).y - (before.y - 5)) < 1);
    await card.hover();
    const reading = await card.boundingBox();
    await page.locator('main').evaluate((m) => {
      m.scrollTop = 10;
      m.style.marginTop = '104px';
      m.append(document.createElement('span'));
    });
    await page.waitForTimeout(750);
    const stable = await card.boundingBox();
    assert.ok(
      Math.abs(stable.x - reading.x) < 1 && Math.abs(stable.y - reading.y) < 1,
      'layout shifts do not move the card under the pointer',
    );
    await page.locator('main').evaluate((m) => {
      m.scrollTop = 900;
    });
    await card.waitFor({ state: 'hidden' });
    await page.locator('main').evaluate((m) => {
      m.scrollTop = 0;
    });
    await open();
    await page.locator('#term').evaluate((p) => p.replaceWith(p.cloneNode(true)));
    await card.waitFor({ state: 'hidden' });
    await page.waitForFunction(() =>
      [...(CSS.highlights.get('palboo-terms') || [])].some(
        (range) =>
          !range.collapsed && document.querySelector('#term').contains(range.startContainer),
      ),
    );
    await open();
    await page.evaluate(() => {
      window.session = 'another-chat';
    });
    await card.waitFor({ state: 'hidden' });
    await open();
    await page.evaluate(async () => {
      window.state.preferences.enabled = false;
      await window.__palbooTerminology.refresh();
    });
    await card.waitFor({ state: 'hidden' });
    await page.evaluate(() => window.__palbooTerminology.destroy());
    assert.equal(await page.locator('[data-buddy-terms]').count(), 0);
  } finally {
    await page.close();
  }
});

test('confirmed senses mark only their labels inside approved quotes and never restore a conflicting literal sense', async () => {
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
  const entries = [
    {
      id: 'physics',
      name: '背景材质',
      english: 'Background Material',
      definition: '低放射性物理材料',
      category: ['物理'],
    },
    {
      id: 'ui',
      name: '界面材质',
      english: 'UI Material',
      definition: '通过模糊和透明度形成界面层次',
      category: ['界面设计'],
    },
  ].map((entry) => ({ ...entry, aliases: ['同名材质', '模块'] }));
  try {
    await page.setContent('<main style="margin:20px"></main>');
    await page.addScriptTag({ content: bundle });
    await page.evaluate(async (entries) => {
      window.state.entries = entries;
      window.state.preferences.semantic = true;
      await window.__palbooTerminology.refresh();
    }, entries);
    for (const winner of entries) {
      const other = entries.find((entry) => entry !== winner);
      const cases = [
        [winner.name, [winner.name]],
        [winner.english.toUpperCase(), [winner.english.toUpperCase()]],
        ['同名材质', ['同名材质']],
        ['模块', ['模块']],
        ['同名材质与同名材质', ['同名材质', '同名材质']],
        [other.name + '使用磨砂和液态，在界面中调整透明度', null],
      ];
      const rows = [];
      for (const [text, labels] of cases) {
        for (const split of [false, true]) {
          const id = 'sample-' + rows.length;
          const prefix = id + '：';
          const quote = prefix + text + '。';
          rows.push({
            id,
            quote,
            labels: labels ?? [quote],
            html:
              prefix + (split ? text[0] + '<strong>' + text.slice(1) + '</strong>' : text) + '。',
          });
        }
      }
      await page.evaluate(
        ({ winner, rows }) => {
          window.session = winner.id;
          window.semanticReply = null;
          document.querySelector('main').innerHTML =
            rows
              .map(
                (row) =>
                  '<p id="' +
                  row.id +
                  '">' +
                  winner.name +
                  ' <span>' +
                  row.html +
                  '</span> ' +
                  winner.name +
                  '</p>',
              )
              .join('') + '<p id="unconfirmed">同名材质：两个领域。</p>';
        },
        { winner, rows },
      );
      assert.equal(
        await page.evaluate(() => window.__palbooTerminology.startAnalysis(window.session)),
        true,
      );
      await page.waitForFunction(() => window.semanticReply !== null);
      assert.equal(await page.evaluate(() => CSS.highlights.get('palboo-terms')?.size), 0);
      await page.evaluate(
        ({ winner, rows }) =>
          window.semanticReply({
            matches: [
              ...rows.map(({ quote }) => ({ id: winner.id, quote })),
              { id: 'missing', quote: '同名材质：两个领域。' },
              { id: winner.id, quote: '没有出现在正文中的引文' },
            ],
          }),
        { winner, rows },
      );
      await page.waitForFunction(
        (id) =>
          window.calls.some(
            (c) =>
              c.payload.context === id && c.payload.contextVerified && c.payload.ids?.includes(id),
          ),
        winner.id,
      );
      await page.waitForFunction(() => CSS.highlights.get('palboo-terms')?.size > 0);
      const actual = await page.evaluate(() =>
        [...CSS.highlights.get('palboo-terms')].map((range) => {
          const span = range.startContainer.parentElement.closest('span');
          return [span?.parentElement.id, span?.contains(range.endContainer), range.toString()];
        }),
      );
      const byRow = (a, b) => a[0].localeCompare(b[0]);
      assert.deepEqual(
        actual.sort(byRow),
        rows.flatMap((row) => row.labels.map((label) => [row.id, true, label])).sort(byRow),
        winner.id,
      );
      await page.keyboard.press('Alt+Shift+KeyT');
      const card = page.getByRole('dialog', { name: winner.name + '释义' });
      await card.waitFor();
      const content = await card.innerText();
      assert.ok(content.includes(winner.definition));
      assert.ok(!content.includes(other.definition));
      assert.deepEqual(
        await page.evaluate(
          () => window.calls.findLast((c) => c.payload.action === 'observe').payload.ids,
        ),
        [winner.id],
      );
      await page.keyboard.press('Escape');
    }
    await page.evaluate(() => {
      window.session = 'failed-chat';
      window.answer = '新的界面背景材质问题';
      window.semanticReply = null;
    });
    assert.equal(
      await page.evaluate(() => window.__palbooTerminology.startAnalysis(window.session)),
      true,
    );
    await page.waitForFunction(() => window.semanticReply !== null);
    await page.evaluate(() => window.semanticReply({ error: '模拟语义服务失败' }));
    await page.waitForFunction(() => window.__palbooTerminology.lastError === '模拟语义服务失败');
    assert.equal(await page.evaluate(() => CSS.highlights.get('palboo-terms')?.size), 0);
  } finally {
    await page.close();
  }
});

test('completed exchanges admit partial term confirmations during streaming and reject ineligible or expired requests', async () => {
  const page = await browser.newPage();
  try {
    await page.clock.install();
    await page.setContent('<main style="margin:80px"><p>这是竞态条件。</p></main>');
    await page.addScriptTag({ content: bundle });
    await page.evaluate(async () => {
      window.state.preferences.semantic = true;
      await window.__palbooTerminology.refresh();
    });
    for (const busy of [true, false]) {
      for (const complete of [true, false, undefined]) {
        const context = JSON.stringify({ busy, complete });
        const previous = await page.evaluate(
          ({ context, busy, complete }) => {
            window.session = context;
            window.busy = busy;
            window.complete = complete;
            window.semanticReply = null;
            window.busyReads = 0;
            return window.calls.filter((c) => c.path.endsWith('/analyze')).length;
          },
          { context, busy, complete },
        );
        const allowed = complete === true || !busy;
        assert.equal(
          await page.evaluate(() => window.__palbooTerminology.startAnalysis(window.session)),
          allowed,
          context,
        );
        assert.equal(
          await page.evaluate(() => window.calls.filter((c) => c.path.endsWith('/analyze')).length),
          previous + Number(allowed),
          context,
        );
        if (!allowed) {
          assert.equal(await page.evaluate(() => CSS.highlights.get('palboo-terms')?.size), 0);
          continue;
        }
        const id = await page.evaluate(
          () => window.calls.findLast((c) => c.path.endsWith('/analyze')).payload.requestId,
        );
        const reads = await page.evaluate(() => window.exchangeReads);
        assert.equal(
          await page.evaluate((id) => window.__palbooTerminology.verify(id, false), id),
          true,
        );
        assert.equal(
          await page.evaluate(() => window.exchangeReads),
          reads,
          'identity-only check does not read the exchange',
        );
        await page.clock.runFor(1100);
        assert.equal(await page.evaluate((id) => window.__palbooTerminology.verify(id), id), true);
        assert.equal(
          await page.evaluate(
            (id) =>
              window.__palbooTerminology.progress(id, [{ id: 'TERM-1', quote: '这是竞态条件。' }]),
            id,
          ),
          true,
        );
        await page.waitForFunction(() => CSS.highlights.get('palboo-terms')?.size > 0);
        assert.deepEqual(
          await page.evaluate(() =>
            [...CSS.highlights.get('palboo-terms')].map((r) => r.toString()),
          ),
          ['竞态条件'],
        );
        assert.equal(
          await page.evaluate(() => window.__palbooTerminology.progress('expired', [])),
          false,
        );
        await page.evaluate(() =>
          window.semanticReply({ matches: [{ id: 'TERM-1', quote: '这是竞态条件。' }] }),
        );
        await page.waitForFunction((id) => !window.__palbooTerminology.verify(id, false), id);
        await page.waitForFunction(() => CSS.highlights.get('palboo-terms')?.size > 0);
        assert.deepEqual(
          await page.evaluate(() =>
            [...CSS.highlights.get('palboo-terms')].map((r) => r.toString()),
          ),
          ['竞态条件'],
        );
        if (complete)
          assert.equal(
            await page.evaluate(() => window.busyReads),
            0,
            'completed exchange skips live-generation checks',
          );
      }
    }
    // A progress callback awaits the latest dictionary state before painting. Change identity in that gap.
    for (const change of ['session', 'turn', 'root']) {
      const result = await page.evaluate(async (change) => {
        const layer = window.__palbooTerminology;
        window.session = 'pending-' + change;
        window.complete = true;
        window.busy = true;
        if (!layer.startAnalysis(window.session)) throw Error('expected a pending analysis');
        const id = window.calls.findLast((c) => c.path.endsWith('/analyze')).payload.requestId;
        window.holdNextState = true;
        window.releaseState = null;
        const marks = [{ id: 'TERM-1', quote: '这是竞态条件。' }];
        const progress = layer.progress(id, marks);
        if (!window.releaseState) throw Error('expected a pending dictionary read');
        if (change === 'turn') window.turnKey = 'different-turn';
        if (change === 'session') window.session = 'different-chat';
        if (change === 'root') {
          const root = document.querySelector('main');
          root.replaceWith(root.cloneNode(true));
        }
        window.releaseState();
        const accepted = await progress;
        window.semanticReply({ matches: marks });
        return { accepted, stillCurrent: layer.verify(id) };
      }, change);
      assert.deepEqual(result, { accepted: false, stillCurrent: false }, change);
      await page.clock.runFor(1100);
      assert.equal(
        await page.evaluate(() => CSS.highlights.get('palboo-terms')?.size ?? 0),
        0,
        change,
      );
    }
    await page.evaluate(() => window.__palbooTerminology.destroy());
  } finally {
    await page.close();
  }
});

test('context adapter uses the preceding completed turn and never another chat while busy', async () => {
  const script = (
    await build({
      stdin: {
        resolveDir: process.cwd(),
        contents: `import{terminologyExchange}from'./ui/codex/context.js';import{initializeState}from'./ui/codex/runtime/state.js';initializeState({diagnostics:[]});window.readExchange=terminologyExchange;`,
      },
      bundle: true,
      write: false,
    })
  ).outputFiles[0].text;
  const page = await browser.newPage();
  try {
    await page.route('https://context.test/', (r) =>
      r.fulfill({ contentType: 'text/html', body: '<body></body>' }),
    );
    await page.goto('https://context.test/');
    const turn = (key, q, a) =>
      `<div class="contents" data-content-search-turn-key="${key}"><div class="items-end"><h4 class="sr-only">你说：</h4><p>${q}</p></div><div class="group"><h4 class="sr-only">ChatGPT 说：</h4><p>${a}</p></div></div>`;
    await page.setContent(
      '<style>[aria-label="停止"]{position:fixed;bottom:8px}</style><div class="thread-scroll-container"></div>',
    );
    await page.addScriptTag({ content: script });
    // The newest mounted turn has the smallest key. Only DOM order describes chronology.
    for (const count of [5, 2, 1, 3, 4]) {
      const turns = Array.from({ length: count }, (_, index) => ({
        key:
          (15 - index).toString(16).repeat(8) +
          '-1111-4111-8111-' +
          String(count).padStart(12, '0'),
        q: '问题 ' + count + '-' + index,
        a: '这段合成回答属于当前轮次 ' + count + '-' + index,
      }));
      await page.locator('.thread-scroll-container').evaluate(
        (root, { count, html }) => {
          root.dataset.sessionId = 'chat-' + count;
          root.innerHTML = html + '<button aria-label="停止">停止</button>';
        },
        { count, html: turns.map(({ key, q, a }) => turn(key, q, a)).join('') },
      );
      for (const busy of [true, false]) {
        if (!busy) await page.locator('[aria-label=停止]').evaluate((node) => node.remove());
        const kept = (busy ? turns.slice(0, -1) : turns).slice(-3);
        const expected = kept.length
          ? {
              turnKeys: kept.map((t) => t.key),
              question: kept.map((t) => t.q).join('\n\n'),
              answer: kept.map((t) => t.a).join('\n\n'),
              complete: true,
            }
          : null;
        assert.deepEqual(
          await page.evaluate(() => window.readExchange()),
          expected,
          JSON.stringify({ busy, count }),
        );
      }
    }
  } finally {
    await page.close();
  }
});

test('analysis is explicit, deduplicated, retryable and bound to the completed exchange', async () => {
  const page = await browser.newPage();
  try {
    await page.clock.install();
    await page.setContent('<main><p>这是竞态条件。</p></main>');
    await page.addScriptTag({ content: bundle });
    await page.evaluate(async () => {
      window.state.preferences.semantic = true;
      window.state.preferences.autoExpand = true;
      await window.__palbooTerminology.refresh();
    });
    const requests = () =>
      page.evaluate(() => window.calls.filter((c) => c.path.endsWith('/analyze')).length);
    const click = () =>
      page.evaluate(() => window.__palbooTerminology.startAnalysis(window.session));
    const reply = (warning) =>
      page.evaluate(
        (warning) =>
          window.semanticReply({
            matches: [{ id: 'TERM-1', quote: '这是竞态条件。' }],
            warning,
          }),
        warning,
      );
    await page.clock.runFor(31000);
    assert.equal(await requests(), 0);
    assert.equal(await page.evaluate(() => window.exchangeReads), 0);
    assert.equal(await click(), true);
    assert.equal(await click(), true);
    assert.equal(await requests(), 1);
    await reply('公共资料检索失败：请求超时');
    await page.waitForFunction(() => window.__palbooTerminology.lastError.includes('检索失败'));
    await page.waitForFunction(() => CSS.highlights.get('palboo-terms')?.size === 1);
    await page.clock.runFor(61000);
    assert.equal(await requests(), 1, 'an error never schedules a model retry');
    assert.equal(await click(), true);
    assert.equal(await requests(), 2);
    await reply('');
    await page.waitForFunction(() => window.calls.at(-1).payload.phase === 'ready');
    assert.equal(await click(), true);
    assert.equal(await requests(), 2, 'the completed unchanged exchange is already cached');
    await page.evaluate(() => {
      window.turnKey = 'second';
      document.querySelector('main').append(document.createElement('p'));
    });
    await page.clock.runFor(2000);
    assert.equal(await requests(), 2);
    assert.equal(await click(), true);
    assert.equal(await requests(), 3);
    const id = await page.evaluate(
      () => window.calls.filter((c) => c.path.endsWith('/analyze')).at(-1).payload.requestId,
    );
    await page.evaluate(() => {
      window.turnKey = 'replacement';
    });
    assert.equal(await page.evaluate((id) => window.__palbooTerminology.verify(id), id), false);
    await reply('过期错误');
    assert.equal(await page.evaluate(() => window.__palbooTerminology.lastError), '');
    assert.equal(await click(), true);
    await page.evaluate(async () => {
      window.state.preferences.enabled = false;
      await window.__palbooTerminology.refresh();
      window.semanticReply({ matches: [{ id: 'TERM-1', quote: '这是竞态条件。' }] });
    });
    assert.equal(await click(), false);
    assert.equal(await page.evaluate(() => CSS.highlights.has('palboo-terms')), false);
    await page.evaluate(() => window.__palbooTerminology.destroy());
  } finally {
    await page.close();
  }
});

test('pending hover across a scheduled rescan belongs to the same enabled chat and text', async () => {
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  try {
    await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
    await page.clock.pauseAt(new Date('2026-01-01T00:00:01Z'));
    await page.setContent(
      '<main style="margin:100px;font:20px/1.8 system-ui"><p id="term">这里出现竞态条件。</p><p id="edit"></p></main>',
    );
    await page.addScriptTag({ content: bundle });
    for (const lead of [30, 1]) {
      for (const change of ['none', 'switch', 'disable', 'remove-text']) {
        await page.evaluate(async () => {
          window.session = 'one';
          window.state.preferences.enabled = true;
          document.querySelector('#term').textContent = '这里出现竞态条件。';
          document.querySelector('#edit').textContent = '';
          await window.__palbooTerminology.refresh();
        });
        await page.clock.runFor(1000);
        await page.waitForFunction(() => CSS.highlights.get('palboo-terms')?.size === 1);
        const point = await page.evaluate(() => {
          const [range] = CSS.highlights.get('palboo-terms');
          const r = range.getBoundingClientRect();
          document.querySelector('#edit').textContent = '另一处竞态条件。';
          return { x: r.left + 6, y: r.top + r.height / 2 };
        });
        // A real edit scheduled a 500ms rescan. Enter with either a hover timer or the pointer frame outstanding.
        await page.clock.runFor(500 - lead);
        await page.mouse.move(point.x, point.y);
        if (lead === 30) await page.clock.runFor(20);
        await page.evaluate(async (change) => {
          if (change === 'switch') window.session = 'two';
          if (change === 'remove-text') document.querySelector('#term').textContent = '没有术语。';
          if (change === 'disable') {
            window.state.preferences.enabled = false;
            await window.__palbooTerminology.refresh();
          }
        }, change);
        await page.clock.runFor(140);
        const card = page.getByRole('dialog');
        assert.equal(await card.isVisible(), change === 'none', JSON.stringify({ lead, change }));
        if (change === 'none') {
          await page.waitForFunction(() => CSS.highlights.get('palboo-terms')?.size === 2);
          assert.equal(await card.getAttribute('aria-label'), '竞态条件释义');
        }
        await page.mouse.move(4, 4);
        await page.clock.runFor(600);
        assert.equal(await card.isVisible(), false);
      }
    }
    await page.evaluate(() => window.__palbooTerminology.destroy());
  } finally {
    await page.close();
  }
});

test('idle, edits, new paragraphs and moving existing nodes reuse unaffected text ranges', async () => {
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  try {
    await page.clock.install();
    await page.setContent(
      '<main><p id="stable">这是竞态条件。</p><p id="edit">普通文字。</p></main>',
    );
    await page.evaluate(() => {
      const walk = document.createTreeWalker.bind(document);
      window.walks = [];
      document.createTreeWalker = (node, ...args) => {
        window.walks.push(node.id || node.nodeName);
        return walk(node, ...args);
      };
    });
    await page.addScriptTag({ content: bundle });
    const marked = () =>
      page.evaluate(() => [...CSS.highlights.get('palboo-terms')].map((r) => r.toString()).sort());
    const settle = async (count) => {
      await page.clock.runFor(550);
      await page.waitForFunction((n) => CSS.highlights.get('palboo-terms')?.size === n, count);
    };
    await settle(1);
    assert.deepEqual(await marked(), ['竞态条件']);
    await page.evaluate(() => {
      window.walks = [];
    });
    await page.clock.runFor(31000);
    assert.deepEqual(await page.evaluate(() => window.walks), []);
    await page.evaluate(() => {
      document.querySelector('#edit').firstChild.data = '竞态发生。';
      const main = document.querySelector('main');
      main.insertAdjacentHTML(
        'beforeend',
        '<p id="first">Race</p><p id="second"><b>Condi</b>tion</p>',
      );
    });
    await settle(3);
    assert.deepEqual(await marked(), ['RaceCondition', '竞态', '竞态条件'].sort());
    assert.ok(!(await page.evaluate(() => window.walks)).includes('stable'));
    await page.evaluate(() => {
      const edit = document.querySelector('#edit');
      edit.remove();
      document.querySelector('main').append(edit);
      document.querySelector('#second').remove();
    });
    await settle(2);
    assert.deepEqual(await marked(), ['竞态', '竞态条件']);
    assert.equal(
      await page.evaluate(() => window.__palbooTerminology.locate('TERM-1', 'one')),
      true,
    );
    assert.equal(
      await page.evaluate(
        () => [...CSS.highlights.get('palboo-terms-located')][0].startContainer.parentElement.id,
      ),
      'edit',
    );
    assert.equal(await page.evaluate(() => window.exchangeReads), 0);
    await page.evaluate(() => window.__palbooTerminology.destroy());
  } finally {
    await page.close();
  }
});

test('long chat indexes local edits and offscreen additions without visiting history or repainting stable rows', async (t) => {
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  try {
    page.setDefaultTimeout(8000);
    await page.setContent(
      '<style>main{height:152px;overflow:auto} blockquote,p{margin:0} p{height:24px;line-height:24px}</style><main><blockquote id="rows"></blockquote></main>',
    );
    await page.evaluate(() => {
      const rows = document.querySelector('#rows');
      rows.innerHTML = Array.from(
        { length: 1200 },
        (_, i) => '<p id="row-' + i + '">竞态条件。</p>',
      ).join('');
      window.resetCounts = () => {
        window.counts = {
          enumerations: 0,
          visits: 0,
          rows: new Set(),
          walks: [],
          ranges: 0,
          added: 0,
          deleted: 0,
        };
      };
      window.resetCounts();
      const children = Object.getOwnPropertyDescriptor(Node.prototype, 'childNodes').get;
      for (const node of [document.querySelector('main'), rows]) {
        Object.defineProperty(node, 'childNodes', {
          get() {
            window.counts.enumerations++;
            return children.call(this);
          },
        });
      }
      const matches = Element.prototype.matches;
      Element.prototype.matches = function (selector) {
        if (this.id.startsWith('row-')) {
          window.counts.visits++;
          window.counts.rows.add(this.id);
        }
        return matches.call(this, selector);
      };
      const walk = document.createTreeWalker.bind(document);
      document.createTreeWalker = (part, ...args) => {
        window.counts.walks.push(part.id || part.nodeName);
        return walk(part, ...args);
      };
      const range = document.createRange.bind(document);
      document.createRange = () => {
        window.counts.ranges++;
        return range();
      };
      for (const [method, key] of [
        ['add', 'added'],
        ['delete', 'deleted'],
      ]) {
        const original = Highlight.prototype[method];
        Highlight.prototype[method] = function (value) {
          if (CSS.highlights.get('palboo-terms') === this) window.counts[key]++;
          return original.call(this, value);
        };
      }
      window.reported = () => window.calls.findLast((c) => c.payload.action === 'observe')?.payload;
      window.marks = () => [...CSS.highlights.get('palboo-terms')];
    });
    await page.addScriptTag({ content: bundle });
    await page.evaluate(async () => {
      window.state.entries.push({
        ...window.state.entries[0],
        id: 'history',
        name: '历史定位词',
        english: 'History Anchor',
        aliases: [],
      });
      await window.__palbooTerminology.refresh();
    });
    await page.waitForFunction(() => window.marks().length === 7);
    const stats = () => page.evaluate(() => ({ ...window.counts, rows: [...window.counts.rows] }));
    const checkLocal = (label, metrics, allowed, changed) => {
      t.diagnostic(label + ' ' + JSON.stringify(metrics));
      assert.equal(metrics.enumerations, 0);
      assert.ok(metrics.visits <= 30, 'bounded paragraph visits');
      assert.ok(metrics.walks.length <= 2 * changed.length, 'bounded paragraph reads');
      assert.ok(
        metrics.rows.every((id) => allowed.includes(id)),
        'only adjacent paragraphs inspected',
      );
      assert.ok(
        metrics.walks.every((id) => changed.includes(id)),
        'only changed paragraphs read',
      );
    };
    await page.evaluate(() => {
      window.stable = window.marks().find((r) => r.startContainer.parentElement.id === 'row-0');
      window.resetCounts();
      document.querySelector('#row-2').firstChild.deleteData(2, 1);
    });
    await page.waitForFunction(() =>
      window
        .marks()
        .some((r) => r.startContainer.parentElement.id === 'row-2' && r.toString() === '竞态'),
    );
    const edit = await stats();
    checkLocal('visible edit', edit, ['row-1', 'row-2', 'row-3'], ['row-2']);
    assert.deepEqual([edit.ranges, edit.added, edit.deleted], [1, 1, 1]);
    await page.evaluate(() => {
      window.resetCounts();
      document
        .querySelector('#rows')
        .insertAdjacentHTML(
          'beforeend',
          '<p id="row-1200">History</p>\n<p id="row-1201">Anchor</p>',
        );
    });
    await page.waitForFunction(() => window.reported()?.ids.includes('history'));
    const append = await stats();
    checkLocal(
      'offscreen append',
      append,
      ['row-1199', 'row-1200', 'row-1201'],
      ['row-1200', 'row-1201'],
    );
    assert.deepEqual([append.ranges, append.added, append.deleted], [0, 0, 0]);
    assert.equal(await page.evaluate(() => window.marks().includes(window.stable)), true);
    await page.evaluate(() => {
      window.resetCounts();
      document.querySelector('#row-1200').firstChild.appendData('x');
    });
    await page.waitForFunction(() => !window.reported()?.ids.includes('history'));
    const coldEdit = await stats();
    checkLocal(
      'offscreen edit',
      coldEdit,
      ['row-1199', 'row-1200', 'row-1201'],
      ['row-1200', 'row-1201'],
    );
    assert.deepEqual([coldEdit.ranges, coldEdit.added, coldEdit.deleted], [0, 0, 0]);
    await page.evaluate(() => {
      document.querySelector('#row-1200').firstChild.deleteData(7, 1);
    });
    await page.waitForFunction(() => window.reported()?.ids.includes('history'));
    await page.evaluate(() => {
      window.resetCounts();
      document.querySelector('#row-1201').scrollIntoView();
    });
    await page.waitForFunction(
      () =>
        window.marks().some((r) => r.toString() === 'History\nAnchor') &&
        !window.marks().includes(window.stable),
    );
    const scroll = await stats();
    checkLocal('viewport entry', scroll, [], []);
    assert.ok(scroll.ranges > 0 && scroll.ranges < 10);
    await page.evaluate(async () => {
      window.state.preferences.mastered = ['history'];
      await window.__palbooTerminology.refresh();
      document.querySelector('#row-0').scrollIntoView();
    });
    await page.waitForFunction(() =>
      window.marks().some((r) => r.startContainer.parentElement.id === 'row-0'),
    );
    const located = await page.evaluate(() => {
      window.resetCounts();
      const ok = window.__palbooTerminology.locate('history', 'one');
      const [range] = CSS.highlights.get('palboo-terms-located');
      return {
        ok,
        text: range.toString(),
        start: range.startContainer.parentElement.id,
        end: range.endContainer.parentElement.id,
        walks: window.counts.walks,
        ranges: window.counts.ranges,
        reads: window.exchangeReads,
      };
    });
    assert.deepEqual(located, {
      ok: true,
      text: 'History\nAnchor',
      start: 'row-1200',
      end: 'row-1201',
      walks: [],
      ranges: 1,
      reads: 0,
    });
  } finally {
    await page.close();
  }
});

test('scrolling in semantic mode only reveals terms in confirmed quotes', async () => {
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  try {
    page.setDefaultTimeout(8000);
    await page.setContent(
      '<main style="height:160px;overflow:auto"><p>竞态条件。</p><div style="height:1000px"></div><p id="first">旧请求覆盖</p>\n<p id="last">新页面。</p><p>未确认的竞态条件和字面词。</p></main>',
    );
    await page.addScriptTag({ content: bundle });
    await page.evaluate(async () => {
      window.state.preferences.semantic = true;
      window.state.entries.push({
        ...window.state.entries[0],
        id: 'literal',
        name: '字面词',
        english: '',
        aliases: [],
      });
      await window.__palbooTerminology.refresh();
      window.__palbooTerminology.startAnalysis('one');
    });
    await page.waitForFunction(() => window.semanticReply !== null);
    await page.evaluate(() =>
      window.semanticReply({ matches: [{ id: 'TERM-1', quote: '旧请求覆盖 新页面。' }] }),
    );
    await page.waitForFunction(() =>
      window.calls.some((c) => c.payload.contextVerified && c.payload.ids.includes('TERM-1')),
    );
    assert.deepEqual(
      await page.evaluate(() => ({
        ids: window.calls.findLast((c) => c.payload.action === 'observe').payload.ids,
        visible: CSS.highlights.get('palboo-terms').size,
        unconfirmed: window.__palbooTerminology.locate('literal', 'one'),
      })),
      { ids: ['TERM-1'], visible: 0, unconfirmed: false },
    );
    await page.locator('#last').evaluate((p) => p.scrollIntoView());
    await page.waitForFunction(() => CSS.highlights.get('palboo-terms')?.size === 1);
    assert.deepEqual(
      await page.evaluate(() => [...CSS.highlights.get('palboo-terms')].map((r) => r.toString())),
      ['旧请求覆盖\n新页面。'],
    );
    await page.keyboard.press('Alt+Shift+KeyT');
    await page.getByRole('dialog', { name: '竞态条件释义' }).waitFor();
    assert.equal(
      await page.evaluate(() => window.calls.filter((c) => c.path.endsWith('/analyze')).length),
      1,
    );
  } finally {
    await page.close();
  }
});

test('removed, hidden and reparented subtrees release old hits and rebuild inline boundaries', async () => {
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  try {
    await page.setContent(
      '<main><p id="fallback">竞态条件。</p><section id="wrapper"><p id="old">竞态条件。</p></section><ul><li>Ra<b>ce</b></li><li>Con<strong>dit</strong>ion</li></ul></main>',
    );
    await page.addScriptTag({ content: bundle });
    await page.waitForFunction(() => CSS.highlights.get('palboo-terms')?.size === 3);
    const location = () =>
      page.evaluate(() => {
        if (!window.__palbooTerminology.locate('TERM-1', 'one')) return null;
        const [range] = CSS.highlights.get('palboo-terms-located');
        return [range.startContainer.parentElement.id, range.toString()];
      });
    assert.deepEqual(await location(), ['', 'RaceCondition']);
    await page.evaluate(() => {
      window.old = document.querySelector('#old');
      window.old.remove();
      document.querySelector('#wrapper').remove();
      document.querySelector('ul').hidden = true;
    });
    assert.deepEqual(await location(), ['fallback', '竞态条件']);
    await page.evaluate(() => {
      document.querySelector('main').append(window.old);
      document.querySelector('ul').hidden = false;
      document.querySelector('#fallback').setAttribute('aria-hidden', 'true');
    });
    await page.waitForFunction(() => CSS.highlights.get('palboo-terms')?.size === 2);
    assert.deepEqual(await location(), ['old', '竞态条件']);
    await page.evaluate(() => {
      const last = document.querySelector('ul').lastElementChild;
      last.setAttribute('contenteditable', 'true');
      window.old.remove();
    });
    assert.equal(await location(), null);
    assert.equal(await page.evaluate(() => CSS.highlights.get('palboo-terms').size), 0);
  } finally {
    await page.close();
  }
});
