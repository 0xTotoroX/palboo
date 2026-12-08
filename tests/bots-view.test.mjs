/* [INPUT]: Shared Bot view and synthetic metadata in an isolated browser.
 * [OUTPUT]: Disclosure, composer-action boundaries, motion and responsive geometry checks.
 * [POS]: Frontend regression only; no real Bot calls. [PROTOCOL]: See tests/AGENTS.md. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { readFileSync, mkdirSync } from 'node:fs';
import { chromium } from 'playwright';

test('Bot list keeps messages opt-in and animates only visible active avatars', async () => {
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
      import React from 'react';import {createRoot} from 'react-dom/client';
      import {BotsView} from './ui/features/bots/view';
      window.calls=[];window.state={autoSync:true,snapshot:{target:{threadId:'test',token:'safe'},catalog:{revision:'r1',stale:false},bots:[
      {id:'a',name:'大总管',occupied:false,avatar:{shape:'circle',color:'black'},preview:'这是一段仅供测试的最近消息。默认收起，点击后才展开。',current:{key:'run',status:'running'}},
      {id:'b',name:'优惠雷达',unread:true,occupied:false,avatar:{shape:'circle',color:'yellow'},preview:'较长的最近消息。'.repeat(16),current:{key:'done',status:'finished'}},
      {id:'c',name:'名称很长的资料整理助手',occupied:false,avatar:{shape:'circle',color:'violet'},preview:'另一条消息',current:null},
      {id:'d',name:'工程主管',occupied:false,avatar:{shape:'circle',color:'blue'},current:{key:'error',status:'error'}}]}};
      const root=createRoot(document.getElementById('root'));
      window.opens=0;window.locked=false;window.disabled=false;
      window.render=()=>root.render(<BotsView state={window.state} disabled={window.disabled} openDisabled={window.locked} openApp={()=>window.opens++} action={v=>window.calls.push(v)}/>);window.render();`,
    },
    bundle: true,
    write: false,
    jsx: 'automatic',
    format: 'iife',
  });
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 440, height: 700 } });
    await page.setContent(
      '<style>body{margin:0;background:#fff;color:#24262a;font:16px system-ui;--muted:#62666b;--hover:#eee;--ink:#24262a;--paper:#fff}#root{width:100%}</style><div id="root"></div>',
    );
    await page.addStyleTag({ content: readFileSync('ui/features/bots/style.css', 'utf8') });
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const rows = page.locator('.palboo-bot');
    await rows.first().waitFor();
    const opener = page.getByRole('button', { name: '打开 Grok Bot', exact: true });
    await opener.click();
    assert.equal(await page.evaluate(() => window.opens), 1);
    assert.deepEqual(await page.evaluate(() => window.calls), []);
    await page.evaluate(() => {
      window.state.snapshot.catalog.stale = true;
      window.render();
    });
    await page.waitForFunction(() => document.querySelector('.palboo-bot-select')?.disabled);
    const staleNotice = page.locator('body > .palboo-feedback-center .palboo-feedback');
    await staleNotice
      .getByRole('status')
      .filter({ hasText: '请打开 Grok Bot 更新资料。' })
      .waitFor();
    await staleNotice.locator('.palboo-feedback-dismiss').click();
    await staleNotice.waitFor({ state: 'detached' });
    assert.equal(
      await rows.first().getByRole('button', { name: '大总管', exact: true }).isDisabled(),
      true,
    );
    await opener.click();
    await page.evaluate(() => {
      window.savedSnapshot = window.state.snapshot;
      window.state.snapshot = null;
      window.disabled = true;
      window.render();
    });
    await page.getByRole('region', { name: 'Agent 委派' }).waitFor();
    await rows.first().waitFor({ state: 'detached' });
    assert.equal(await page.getByText('等待 Codex 连接…', { exact: true }).count(), 0);
    await opener.focus();
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(() => window.opens), 3);
    await page.evaluate(() => {
      window.locked = true;
      window.render();
    });
    await page.waitForFunction(() => document.querySelector('.palboo-bot-open')?.disabled);
    assert.equal(await opener.isDisabled(), true);
    await page.evaluate(() => {
      window.state.snapshot = window.savedSnapshot;
      window.state.snapshot.catalog.stale = false;
      window.disabled = false;
      window.locked = false;
      window.render();
    });
    await rows.first().waitFor();
    assert.equal(await page.locator('.palboo-bot-preview').count(), 0);
    assert.equal(await page.getByRole('status', { name: /^调用失败/ }).count(), 1);
    // An idle row exposes only its selector, without a redundant status announcement.
    assert.equal(await rows.nth(2).getByRole('status', { includeHidden: true }).count(), 0);
    assert.equal(await rows.nth(2).innerText(), '名称很长的资料整理助手');
    await page.mouse.move(1, 600);
    assert.doesNotMatch(await rows.first().innerText(), /处理中|查看进度|停止请求/);
    await rows.nth(3).getByRole('button', { name: '工程主管', exact: true }).focus();
    assert.equal(await rows.nth(3).locator('.palboo-bot-state-description').isVisible(), true);
    await rows.nth(3).getByRole('button', { name: '工程主管', exact: true }).blur();
    assert.equal(await rows.nth(3).locator('.palboo-bot-state-description').isVisible(), false);
    await page.evaluate(() => {
      window.state.snapshot.bots[2].occupied = true;
      window.render();
    });
    const occupied = page.getByRole('status', { name: '其他聊天正在调用', exact: true });
    await occupied.waitFor();
    assert.equal(await occupied.locator('[data-icon="connection"]').count(), 1);
    assert.equal(
      await rows
        .nth(2)
        .getByRole('button', { name: '名称很长的资料整理助手', exact: true })
        .isDisabled(),
      true,
    );
    assert.equal(
      await rows
        .nth(2)
        .getByRole('button', { name: '追问', exact: true, includeHidden: true })
        .isDisabled(),
      true,
    );
    assert.doesNotMatch(await rows.nth(2).innerText(), /其他聊天/);
    await rows.nth(2).focus();
    assert.equal(await rows.nth(2).locator('.palboo-bot-state-description').isVisible(), true);
    await rows.nth(2).blur();
    assert.equal(await page.locator('.palboo-bot-tools').count(), 0);
    assert.equal(await rows.first().locator('.palboo-bot-badge').count(), 0);
    assert.equal(await rows.nth(1).locator('[data-badge="unread"]').count(), 1);
    for (const [status, occupied, unread, badge] of [
      ['error', true, true, 'error'],
      ['finished', true, true, 'occupied'],
      ['interrupted', false, true, 'unread'],
      ['interrupted', false, false, 'stopped'],
      ['finished', false, false, null],
    ]) {
      await page.evaluate(
        ({ status, occupied, unread }) => {
          Object.assign(window.state.snapshot.bots[3], {
            occupied,
            unread,
            current: { key: 'sample', status },
          });
          window.render();
        },
        { status, occupied, unread },
      );
      await page.waitForFunction(
        (badge) =>
          document
            .querySelectorAll('.palboo-bot')[3]
            .querySelector('.palboo-bot-badge')
            ?.getAttribute('data-badge') === (badge ?? undefined),
        badge,
      );
      assert.equal(await rows.nth(3).locator('.palboo-bot-badge').count(), badge ? 1 : 0);
    }
    await page.evaluate(() => {
      window.state.snapshot.bots[3].current.status = 'error';
      window.render();
    });
    const history = page.locator('.palboo-bot-history');
    assert.equal(await history.count(), 1);
    assert.equal(await rows.locator('[data-icon="chevron-right"]').count(), 0);
    await history.focus();
    await page.keyboard.press('Enter');
    assert.equal(await history.getAttribute('aria-expanded'), 'true');
    assert.equal(await rows.count(), 0);
    assert.equal(await page.locator('.palboo-bot-preview').count(), 3);
    assert.match(await page.locator('.palboo-bot-preview').first().textContent(), /默认收起/);
    assert.deepEqual(await page.evaluate(() => window.calls), []);
    await page.evaluate(() => window.render());
    assert.equal(
      await history.getAttribute('aria-expanded'),
      'true',
      'refresh preserves intentional disclosure',
    );
    await page.getByRole('button', { name: '返回 Bot 列表', exact: true }).click();
    assert.equal(await history.getAttribute('aria-expanded'), 'false');
    assert.equal(await page.locator('.palboo-bot-preview').count(), 0);
    for (const [width, columns] of [
      [260, 1],
      [440, 2],
      [760, 3],
    ]) {
      await page.setViewportSize({ width, height: 700 });
      assert.equal(
        await page
          .locator('.palboo-bot-group')
          .evaluate((n) => getComputedStyle(n).gridTemplateColumns.split(' ').length),
        columns,
      );
      const geometry = await rows.evaluateAll((nodes) =>
        nodes.map((n) => {
          const label = n.querySelector('.palboo-bot-copy').getBoundingClientRect();
          const avatar = n.querySelector('.palboo-bot-avatar').getBoundingClientRect();
          const badge = n.querySelector('.palboo-bot-badge')?.getBoundingClientRect();
          return {
            fits: n.scrollWidth <= n.clientWidth,
            label: label.left,
            inset: label.left - n.getBoundingClientRect().left,
            badgeFits:
              !badge ||
              (Math.abs(badge.right - avatar.right - 2) < 1 &&
                Math.abs(badge.bottom - avatar.bottom - 2) < 1),
          };
        }),
      );
      assert.ok(geometry.every((g) => g.fits && g.badgeFits && Math.abs(g.inset - 36) < 1));
    }
    await history.focus();
    await page.mouse.move(750, 650);
    const actions = rows.first().locator('.palboo-bot-actions');
    assert.equal(await actions.evaluate((n) => getComputedStyle(n).visibility), 'hidden');
    const before = await rows.first().boundingBox();
    await rows.first().hover();
    assert.equal(await actions.evaluate((n) => getComputedStyle(n).visibility), 'visible');
    assert.deepEqual(
      await rows.first().boundingBox(),
      before,
      'hover does not move or resize the row',
    );
    const actionBox = await actions.boundingBox();
    assert.ok(
      actionBox.y >= before.y && actionBox.y + actionBox.height <= before.y + before.height,
    );
    await page.mouse.move(750, 650);
    await rows.first().getByRole('button', { name: '大总管', exact: true }).focus();
    assert.equal(
      await actions.evaluate((n) => getComputedStyle(n).visibility),
      'visible',
      'keyboard reveals actions',
    );
    await history.focus();
    const eye = rows.first().locator('.palboo-bot-eye').first();
    await page.waitForFunction(
      () => document.querySelector('[data-activity="working"]').dataset.moving === 'true',
    );
    assert.equal(await eye.evaluate((n) => getComputedStyle(n).animationName), 'palboo-bot-think');
    assert.deepEqual(
      await rows
        .first()
        .locator('.palboo-bot-eye')
        .evaluateAll((nodes) => nodes.map((n) => getComputedStyle(n).animationDelay)),
      ['0s', '0s'],
    );
    const eyes = await rows
      .first()
      .locator('.palboo-bot-eye')
      .evaluateAll((nodes) => nodes.map((n) => getComputedStyle(n).transform));
    assert.equal(eyes[0], eyes[1], 'both eyes blink together');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal(await eye.evaluate((n) => getComputedStyle(n).animationName), 'none');
    assert.equal(await page.getByRole('status', { name: '处理中', exact: true }).count(), 1);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.evaluate(() => (document.getElementById('root').style.marginTop = '1000px'));
    await page.waitForFunction(
      () => document.querySelector('[data-activity="working"]').dataset.moving === 'false',
    );
    assert.equal(await eye.evaluate((n) => getComputedStyle(n).animationPlayState), 'paused');
    await page.evaluate(() => (document.getElementById('root').style.marginTop = '0'));
    await page.getByRole('button', { name: '大总管', exact: true }).click();
    await rows.first().getByRole('button', { name: '查看进度', exact: true }).click();
    await rows.first().getByRole('button', { name: '填入停止请求', exact: true }).click();
    assert.deepEqual(await page.evaluate(() => window.calls.map((c) => c.action)), [
      'ask',
      'check',
      'stop',
    ]);
    assert.equal(await page.locator('textarea,input').count(), 0);
    await history.focus();
    await page.mouse.move(430, 650);
    await page.setViewportSize({ width: 440, height: 700 });
    mkdirSync('target/reports/bots-view', { recursive: true });
    await page.screenshot({ path: 'target/reports/bots-view/light.png' });
    await rows.first().hover();
    await actions.evaluate((n) => Promise.all(n.getAnimations().map((a) => a.finished)));
    await page.screenshot({ path: 'target/reports/bots-view/hover.png' });
    await page.mouse.move(430, 650);
    await page.evaluate(() => {
      document.body.style.background = '#171719';
      document.body.style.color = '#eee';
      document.body.style.setProperty('--muted', '#b1b1b6');
      document.body.style.setProperty('--ink', '#eee');
      document.body.style.setProperty('--paper', '#171719');
      document.body.style.setProperty('--hover', '#333');
    });
    await page.screenshot({ path: 'target/reports/bots-view/dark.png' });
    await history.click();
    await page
      .locator('.palboo-bot-messages')
      .evaluate((n) => Promise.all(n.getAnimations().map((a) => a.finished)));
    await page.screenshot({ path: 'target/reports/bots-view/messages.png' });
    await page.setViewportSize({ width: 260, height: 700 });
    assert.equal(
      await page.locator('.palboo-bot-messages').evaluate((n) => n.scrollWidth <= n.clientWidth),
      true,
    );
    await page.evaluate(() => {
      window.state.snapshot.bots.forEach((b) => (b.hidden = true));
      window.state.snapshot.bots[3].hidden = false;
      window.render();
    });
    await page.getByRole('status', { name: '暂无最近消息', exact: true }).waitFor();
    assert.equal(await page.locator('.palboo-bot-preview').count(), 0);
    await page.evaluate(() => {
      Object.assign(window.state.snapshot, {
        localEnabled: true,
        botEnabled: false,
        localAgents: [
          { id: 'agy', name: 'Antigravity', available: true },
          { id: 'missing', name: 'Local test', available: false },
        ],
      });
      window.render();
    });
    const local = page.getByRole('button', { name: 'Antigravity', exact: true });
    await local.click();
    assert.deepEqual(await page.evaluate(() => window.calls.at(-1)), {
      ...(await page.evaluate(() => window.state.snapshot.target)),
      action: 'select-local',
      agentId: 'agy',
      agent: 'Antigravity',
    });
    assert.equal(await page.getByRole('button', { name: /Local test/ }).isDisabled(), true);
    assert.equal(await opener.count(), 0);
    assert.equal(await history.count(), 0);
    await page.evaluate(() => {
      window.state.snapshot.botEnabled = true;
      window.state.snapshot.bots[0].hidden = false;
      window.state.snapshot.catalog.stale = true;
      window.render();
    });
    await opener.waitFor();
    assert.equal(await local.isEnabled(), true, 'the local Agent is independent of Bot sync');
    const localText = await local.locator('.palboo-bot-copy').boundingBox();
    const botText = await rows.first().locator('.palboo-bot-copy').boundingBox();
    assert.ok(Math.abs(localText.x - botText.x) <= 1, 'target names align in a narrow panel');

    await page.evaluate(() => {
      const { snapshot } = window.state;
      snapshot.localAgents[1] = { id: 'grok', name: 'Grok', available: true };
      snapshot.catalog.stale = false;
      snapshot.catalog.sidebar = {
        version: 1,
        groups: [
          { id: 'pinned', kind: 'pinned', name: '置顶', botIds: ['a'] },
          { id: 'other', kind: 'unassigned', name: '', botIds: ['b', 'c', 'd'] },
        ],
      };
      snapshot.bots.forEach((bot) => {
        bot.hidden = false;
        bot.current = null;
        bot.preview = '';
      });
      window.render();
    });
    await rows.nth(3).waitFor();
    assert.deepEqual(await rows.evaluateAll((items) => items.map((e) => e.ariaLabel)), [
      '大总管',
      '优惠雷达',
      '名称很长的资料整理助手',
      '工程主管',
    ]);
    const targetGrid = () =>
      page.locator('.palboo-bot-select').evaluateAll((targets) =>
        targets.map((target) => {
          const row = target.getBoundingClientRect();
          const name = target.querySelector('.palboo-bot-copy').getBoundingClientRect();
          return { x: row.x, y: row.y, height: row.height, nameX: name.x };
        }),
      );
    const narrow = await targetGrid();
    assert.ok(narrow.every((item) => item.x === narrow[0].x && item.height >= 44));
    assert.ok(narrow.slice(1).every((item, i) => item.y > narrow[i].y));

    await page.setViewportSize({ width: 440, height: 700 });
    const [agentLeft, agentRight, botFirst, botSecond, botThird, botFourth] = await targetGrid();
    assert.ok(agentLeft.x < agentRight.x);
    assert.equal(botFirst.y, botSecond.y, 'first Bot shares a row with the following Bot');
    assert.equal(botThird.y, botFourth.y);
    assert.ok(botThird.y > botFirst.y);
    assert.equal(agentLeft.nameX, botFirst.nameX);
    assert.equal(agentRight.nameX, botSecond.nameX);
    assert.equal(botFirst.nameX, botThird.nameX);
    assert.equal(botSecond.nameX, botFourth.nameX);

    await page.evaluate(() => {
      window.state.snapshot.catalog.sidebar.groups[1].name = '资料';
      window.render();
    });
    await page.getByRole('heading', { name: '资料', exact: true }).waitFor();
    const named = await targetGrid();
    assert.ok(named[3].y > named[2].y, 'a named group starts on its own row');
    await page.evaluate(() => {
      window.state.snapshot.target = null;
      window.render();
    });
    await page.waitForFunction(() => document.querySelector('.palboo-local-agent')?.disabled);
  } finally {
    await browser.close();
  }
});
