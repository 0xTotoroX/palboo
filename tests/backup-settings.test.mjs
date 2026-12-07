/* [INPUT]: Actual backup page, compiled settings styles and isolated API fixtures.
 * [OUTPUT]: Ordinary-mode rows, progressive restore, preview/apply, encryption and bilingual layout.
 * [POS]: Browser regression; no real backups, host data or external service access.
 * [PROTOCOL]: Keep tests/AGENTS.md in sync. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { readFile, mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';
import { pausePageClock } from './browser-motion.mjs';
const targets = [
  { id: 'current', label: '当前运行环境', path: '/synthetic/dev', version: '1.6.0', current: true },
  { id: 'release', label: '正式版', path: '/synthetic/release', version: '1.6.0', current: false },
];
const sections = [
  ['settings', '功能与模型服务', true],
  ['appearance', '外观与字体', true],
  ['data', '任务与术语数据', false],
  ['machine', '本机目录与设备设置', false],
  ['secrets', 'API 密钥', false],
].map(([id, label, enabled]) => ({ id, label, default: enabled }));
const script = build({
  stdin: {
    resolveDir: process.cwd(),
    loader: 'tsx',
    contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { BackupSettings } from './ui/settings/backup-settings';
      import { setLocale } from './ui/shared/i18n.js';
      window.locale = setLocale;
      function App() {
        const [dirty, setDirty] = React.useState(false);
        const [active, setActive] = React.useState(true);
        const [advanced, setAdvanced] = React.useState(false);
        const [repaints, render] = React.useState(0);
        window.dirty = setDirty;
        window.setBackupActive = setActive;
        window.setBackupAdvanced = setAdvanced;
        window.repaint = () => render(v => v + 1);
        return <div className="settings-app" data-repaints={repaints}>
          <main className="settings-content"><div className="settings-form-column">
            <h1>Backup fixture</h1><BackupSettings advanced={advanced} active={active} live dirty={dirty}/>
          </div></main>
        </div>;
      }
      createRoot(document.getElementById('root')).render(<App/>);`,
  },
  bundle: true,
  write: false,
  jsx: 'automatic',
}).then((r) => r.outputFiles[0].text);
test('backup requires a reviewed operation and keeps feedback outside the form flow', async (t) => {
  const browser = await chromium.launch({
    executablePath: process.env.PALBOO_CHROME_BIN || undefined,
  });
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 1040, height: 1000 },
    reducedMotion: 'reduce',
  });
  await page.clock.install();
  page.setDefaultTimeout(5000);
  const writes = [],
    errors = [];
  let visibleTargets = targets.slice(0, 1);
  let icloud = {
    enabled: false,
    revision: 0,
    folder: '/fixture/iCloud Drive/Palboo Backups',
    error: null,
  };
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    assert.equal(url.origin, 'https://backup.test');
    if (url.pathname != '/api/backup')
      return route.fulfill({
        contentType: 'text/html',
        body: '<meta name="viewport" content="width=device-width"><div id="root"></div>',
      });
    const body = route.request().postDataJSON();
    writes.push(body);
    let result;
    if (body.op === 'status')
      result = { targets: visibleTargets, sections, canUndo: false, icloud };
    else if (body.op === 'icloudStatus') result = icloud;
    else if (body.op === 'icloudConfigure') {
      assert.equal(body.expectedRevision, icloud.revision);
      icloud = {
        ...icloud,
        revision: icloud.revision + 1,
        enabled: body.enabled,
        error: body.enabled ? 'folderUnavailable' : null,
      };
      result = icloud;
    } else if (body.op === 'export')
      result = {
        data: Buffer.from('synthetic-encrypted-archive').toString('base64'),
        filename: 'synthetic.palboo.age',
      };
    else if (body.op === 'apply') result = { ok: true, restarting: false };
    else
      result = {
        previewId: 'synthetic-preview',
        sections: body.sections || [],
        target: targets.find((v) => v.id === body.target),
        changes: [{ file: 'config.json', fields: ['stepwise.maxItems'], secret: false }],
        restart: false,
      };
    return route.fulfill({ json: result });
  });
  await page.goto('https://backup.test/#token=fixture');
  await page.evaluate(() => {
    document.documentElement.dataset.settingsTheme = 'light';
  });
  const html = await readFile('target/web/index.html', 'utf8');
  for (const [, href] of html.matchAll(/<link rel="stylesheet"[^>]*href="([^"]+)"/g))
    await page.addStyleTag({ content: await readFile(`target/web${href}`, 'utf8') });
  await page.addScriptTag({ content: await script });
  await page.locator('#settings-backup > h2').waitFor();
  const backup = page.getByRole('region', { name: '本地备份', exact: true });
  const restore = page.getByRole('region', { name: '从文件恢复', exact: true });
  const copy = page.getByRole('region', { name: '在本机环境间复制', exact: true });
  await backup.waitFor();
  assert.equal(await restore.isVisible(), false);
  assert.equal(await copy.count(), 0, 'one environment has no copy action');
  const fileInput = backup.getByLabel('选择文件', { exact: true });
  assert.equal(await fileInput.isVisible(), true);
  const download = await backup.getByRole('button', { name: '导出备份' }).boundingBox();
  const upload = await fileInput.boundingBox();
  assert.equal(download.y, upload.y);
  assert.equal(download.height, upload.height);
  assert.equal(upload.x - download.x - download.width, 8);
  assert.equal(await backup.locator('.settings-control-group').count(), 0);
  assert.equal(await backup.locator('h3').count(), 0);
  assert.equal(await page.locator('#backup-export-options').isVisible(), false);
  assert.equal(await restore.locator('.settings-control-group').count(), 0);
  assert.equal(await restore.getByRole('button', { name: '预览恢复' }).count(), 0);
  assert.equal(await page.getByRole('dialog').count(), 0, 'ordinary actions are inline');
  assert.equal(await page.locator('#settings-feedback-center').count(), 0);
  const cloudSwitch = page.getByRole('switch', { name: 'iCloud 自动备份' });
  assert.equal(await cloudSwitch.isVisible(), true);
  assert.equal(await cloudSwitch.evaluate((node) => Boolean(node.closest('details'))), false);
  await cloudSwitch.click();
  const cloudAlert = page
    .getByRole('alert')
    .filter({ hasText: /目录不可用|iCloud Drive is unavailable/ });
  await cloudAlert.waitFor();
  assert.match(await cloudAlert.innerText(), /目录不可用/);
  const location = page.locator('.settings-backup-cloud-status dd').last();
  assert.equal(await location.textContent(), 'iCloud 云盘 / Palboo Backups');
  await page.evaluate(() => window.locale('en'));
  assert.match(await cloudAlert.innerText(), /iCloud Drive is unavailable/);
  await page.getByRole('switch', { name: 'iCloud automatic backup' }).click();
  await cloudAlert.waitFor({ state: 'hidden' });
  await page.evaluate(() => window.locale('zh-CN'));
  await fileInput.setInputFiles({
    name: 'ordinary.palboo',
    mimeType: 'application/json',
    buffer: Buffer.from('{}'),
  });
  await restore.getByRole('button', { name: '预览恢复' }).waitFor();
  assert.equal(await restore.getByText('ordinary.palboo', { exact: true }).isVisible(), true);
  assert.equal(await restore.getByRole('group', { name: '恢复范围' }).count(), 0);
  await fileInput.setInputFiles([]);
  await restore.getByRole('button', { name: '预览恢复' }).waitFor({ state: 'hidden' });
  await page.evaluate(() => window.setBackupAdvanced(true));
  const exportForm = page.getByRole('region', { name: '本地备份', exact: true });
  await page.locator('#backup-export-options').waitFor();
  assert.equal(await exportForm.locator('summary').count(), 0);
  assert.equal(await exportForm.getByLabel('备份密码').isVisible(), false);
  await exportForm.getByRole('switch', { name: '包含 API 密钥', exact: true }).click();
  const exportButton = exportForm.getByRole('button', { name: '导出备份', exact: true });
  assert.equal(await exportButton.isDisabled(), true);
  await exportForm.getByLabel('备份密码', { exact: true }).fill('synthetic backup password');
  const before = await fileInput.boundingBox();
  const feedback = page.getByRole('status').filter({ hasText: '备份已生成' });
  await pausePageClock(page);
  let repaint;
  try {
    await Promise.all([page.waitForEvent('download'), exportButton.click()]);
    const exported = writes.find((w) => w.op === 'export');
    assert.equal(exported.includeSecrets, true);
    assert.equal(exported.includeData, false);
    await feedback.waitFor();
    assert.deepEqual(
      await fileInput.boundingBox(),
      before,
      'fixed feedback must not move the actions',
    );
    repaint = await page.evaluate(() => setInterval(window.repaint, 100));
    // Keep the original expiry deadline active while React commits real parent updates.
    const driveRepaints = async () => {
      await page.clock.runFor(3000);
      await page.locator('.settings-app[data-repaints="30"]').waitFor();
      assert.ok(await feedback.isVisible());
      await page.clock.runFor(2900);
      await page.locator('.settings-app[data-repaints="59"]').waitFor();
      assert.ok(await feedback.isVisible());
      await page.clock.runFor(1600);
    };
    const results = await Promise.allSettled([
      feedback.waitFor({ state: 'hidden', timeout: 7500 }),
      driveRepaints(),
    ]);
    for (const result of results) if (result.status === 'rejected') throw result.reason;
  } finally {
    if (repaint !== undefined) await page.evaluate((timer) => clearInterval(timer), repaint);
    await page.clock.resume();
  }

  let restoreForm = page.getByRole('region', { name: '从文件恢复', exact: true });
  assert.equal(await restoreForm.getByRole('group', { name: '恢复范围' }).count(), 0);
  await fileInput.setInputFiles({
    name: 'renamed.palboo',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from('age-encryption.org/v1\n'),
  });
  await restoreForm.getByLabel('备份密码').waitFor();
  assert.equal(await restoreForm.getByLabel('目标环境').count(), 0);
  assert.equal(await restoreForm.getByRole('button', { name: '预览恢复' }).isDisabled(), true);
  await restoreForm.getByLabel('备份密码').fill('synthetic import password');
  await restoreForm.getByRole('button', { name: '预览恢复', exact: true }).click();
  const drawer = page.getByRole('region', { name: '确认恢复范围', exact: true });
  await drawer.waitFor();
  assert.equal(writes.find((w) => w.op === 'preview').password, 'synthetic import password');
  assert.equal(writes.filter((w) => w.op === 'apply').length, 0);
  await page.keyboard.press('Escape');
  assert.equal(await drawer.isVisible(), false);
  assert.equal(
    await restoreForm.getByLabel('备份密码').evaluate((node) => node === document.activeElement),
    true,
    'cleared password receives focus when the preview button is disabled',
  );

  visibleTargets = targets;
  await page.evaluate(() => window.setBackupActive(false));
  await backup.waitFor({ state: 'hidden' });
  await page.evaluate(() => window.setBackupActive(true));
  const copyForm = page.getByRole('region', { name: '在本机环境间复制', exact: true });
  await copyForm.waitFor();
  const spacing = await copyForm.evaluate((section) => {
    const heading = section.querySelector('h2').getBoundingClientRect();
    const previous = section.previousElementSibling.getBoundingClientRect();
    const controls = section.querySelector('.settings-control-group').getBoundingClientRect();
    const style = getComputedStyle(section);
    return {
      gaps: [heading.top - previous.bottom, controls.top - heading.bottom],
      expected: ['--settings-group-gap', '--settings-heading-gap'].map((key) =>
        parseFloat(style.getPropertyValue(key)),
      ),
    };
  });
  assert.deepEqual(spacing.gaps, spacing.expected);
  await copyForm.getByLabel('目标环境', { exact: true }).selectOption('release');
  await copyForm.getByLabel('API 密钥', { exact: true }).check();
  await copyForm.getByRole('button', { name: '预览复制', exact: true }).click();
  await drawer.waitFor();
  assert.match(await drawer.innerText(), /正式版/);
  assert.match(await drawer.innerText(), /自动保存恢复点/);
  assert.equal(writes.filter((w) => w.op === 'apply').length, 0);
  await page.keyboard.press('Escape');
  assert.equal(
    await copyForm
      .getByRole('button', { name: '预览复制', exact: true })
      .evaluate((node) => node === document.activeElement),
    true,
  );

  restoreForm = page.getByRole('region', { name: '从文件恢复', exact: true });
  await fileInput.setInputFiles({
    name: 'synthetic.palboo',
    mimeType: 'application/json',
    buffer: Buffer.from('{}'),
  });
  await restoreForm.getByLabel('任务与术语数据', { exact: true }).check();
  assert.equal(await restoreForm.getByLabel('目标环境').inputValue(), 'current');
  assert.equal(await restoreForm.getByLabel('API 密钥', { exact: true }).isChecked(), false);
  assert.equal(await restoreForm.getByLabel('备份密码').count(), 0);
  await restoreForm.getByRole('button', { name: '预览恢复', exact: true }).click();
  await drawer.waitFor();
  assert.match(await drawer.innerText(), /同步保持暂停/);
  assert.equal(writes.filter((w) => w.op === 'apply').length, 0);
  await drawer.getByRole('button', { name: '应用配置' }).click();
  await page.getByRole('status').filter({ hasText: '目标下次启动时生效' }).waitFor();
  assert.equal(writes.filter((w) => w.op === 'apply').length, 1);
  assert.equal(writes.find((w) => w.op === 'apply').confirm, true);
  await page.evaluate(() => window.dirty(true));
  await page.getByRole('status').filter({ hasText: '请先保存或还原当前设置' }).waitFor();
  assert.equal(await cloudSwitch.isDisabled(), true);
  assert.equal(await fileInput.isDisabled(), true);
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.dirty(false));
  await mkdir('target/reports/local-backup', { recursive: true });
  for (const lang of ['zh-CN', 'en'])
    for (const width of [390, 1280]) {
      await page.evaluate((lang) => window.locale(lang), lang);
      await page.setViewportSize({ width, height: 1000 });
      await page.evaluate(() => (document.documentElement.dataset.settingsTheme = 'dark'));
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
        false,
        `${lang}/${width} has no horizontal overflow`,
      );
      if (lang === 'en')
        assert.equal(
          await page.getByRole('region', { name: 'Restore from a file', exact: true }).count(),
          1,
        );
      await page.screenshot({
        path: `target/reports/local-backup/${lang}-${width}.png`,
        fullPage: true,
      });
    }
  assert.deepEqual(errors, []);
});
