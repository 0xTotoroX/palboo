/*
 * [INPUT]: 隔离源码副本、esbuild 开发构建器。
 * [OUTPUT]: CSS/逻辑更新版本分离、坏代码不覆盖上次快照的回归。
 * [POS]: 开发资源发布契约；不修改工作区业务源码或启动宿主。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  mkdtempSync,
  mkdirSync,
  cpSync,
  readFileSync,
  appendFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildDevPanel, isDevPanelInput } from '../scripts/dev-panel.mjs';

test('dev snapshots publish CSS independently and preserve the last successful bundle on error', async () => {
  const root = mkdtempSync(join(tmpdir(), 'buddy-dev-panel-'));
  const output = join(root, 'panel.json');
  try {
    cpSync(resolve(import.meta.dirname, '../ui'), join(root, 'ui'), { recursive: true });
    const initial = await buildDevPanel(root, output);
    const initialInode = statSync(output).ino;
    assert.deepEqual(await buildDevPanel(root, output), initial);
    assert.equal(
      statSync(output).ino,
      initialInode,
      'unchanged input reused the published snapshot',
    );
    const damaged = { ...initial, script: 'damaged' };
    writeFileSync(output, JSON.stringify(damaged));
    assert.deepEqual(await buildDevPanel(root, output), initial, 'damaged output rebuilds');
    writeFileSync(join(root, 'package-lock.json'), '{"lockfileVersion":3}');
    const dependency = await buildDevPanel(root, output);
    assert.notEqual(dependency.buildCache.input, initial.buildCache.input);
    appendFileSync(join(root, 'ui/shared/tokens.css'), '\n:root { --buddy-development-check: 1; }');
    const css = await buildDevPanel(root, output);
    assert.notEqual(css.revision, initial.revision);
    assert.equal(css.page, initial.page);
    assert.match(css.script, /--buddy-development-check/);
    const code = (snapshot) => snapshot.script.match(/"code":"([a-f0-9]+)"/)[1];
    assert.equal(code(css), code(initial));
    appendFileSync(join(root, 'ui/shared/constants.js'), '\n// Development logic update\n');
    const logic = await buildDevPanel(root, output);
    assert.notEqual(code(logic), code(css));
    appendFileSync(
      join(root, 'ui/features/board/styles.css'),
      '\n.board-app { --board-update: 1; }',
    );
    const boardStyles = await buildDevPanel(root, output);
    assert.notEqual(code(boardStyles), code(logic));
    assert.notEqual(boardStyles.featureRevision, logic.featureRevision);
    assert.match(boardStyles.featureHtml, /feature-dev.js/);
    assert.match(boardStyles.featureScript, /--board-update/);
    appendFileSync(join(root, 'ui/features/board/app.tsx'), '\n// Board logic update\n');
    const boardLogic = await buildDevPanel(root, output);
    assert.notEqual(code(boardLogic), code(boardStyles));
    appendFileSync(join(root, 'ui/terminology/host.js'), '\n// Term anchor update\n');
    const terms = await buildDevPanel(root, output);
    assert.notEqual(code(terms), code(boardLogic));
    const saved = readFileSync(output, 'utf8');
    appendFileSync(join(root, 'ui/shared/constants.js'), '\nexport const broken = ;\n');
    await assert.rejects(buildDevPanel(root, output));
    assert.equal(readFileSync(output, 'utf8'), saved);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('selected source owns its panel build and feature file changes invalidate only panel inputs', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'palboo-source-build-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const output = join(root, 'snapshot');
  for (const name of ['current', 'source with spaces']) {
    const source = join(root, name);
    mkdirSync(join(source, 'scripts'), { recursive: true });
    writeFileSync(
      join(source, 'scripts/dev-panel.mjs'),
      `import { writeFileSync } from 'node:fs';
       export function buildDevPanel(root, output) {
         writeFileSync(output, JSON.stringify([${JSON.stringify(name)}, root]));
       }`,
    );
  }
  for (const selected of ['current', 'source with spaces', 'current']) {
    const source = join(root, selected);
    await buildDevPanel(source, output);
    assert.deepEqual(JSON.parse(readFileSync(output, 'utf8')), [selected, source]);
  }
  for (const directory of [
    'ui/features/model',
    'ui/board',
    'ui/surfaces/edge',
    'ui/featurestore',
    'src',
  ]) {
    const watched = ['ui/features/model', 'ui/board', 'ui/surfaces/edge'].includes(directory);
    for (const suffix of ['tsx', 'css', 'md', 'log']) {
      const input = `${directory}/view.${suffix}`;
      assert.equal(isDevPanelInput(input), watched && ['tsx', 'css'].includes(suffix), input);
    }
  }
  assert.equal(isDevPanelInput('ui/settings/api.ts'), true);
  assert.equal(isDevPanelInput('ui/settings/api.ts.old'), false);
});
