/*
 * [INPUT]: 独立 Foundation 偏好域、旧/新 Dev Dock 固定项和私有临时备份目录。
 * [OUTPUT]: 原位迁移、旧书签清理、追加重复固定项后迁移结果不变、无固定项零新增及其他偏好保留回归。
 * [POS]: 开发安装器的系统偏好集成验收；不读写用户 Dock 或刷新 Dock。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, statSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { migrateDockItems, repairDevelopmentDock } from '../scripts/dev-dock.mjs';

function run(source) {
  const result = spawnSync('/usr/bin/osascript', ['-l', 'JavaScript', '-'], {
    encoding: 'utf8',
    input: `ObjC.import('Foundation');\n${source}`,
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim() ? JSON.parse(result.stdout) : undefined;
}

test(
  'unified Dock migration preserves foreign items, replaces the first owned identity and is idempotent',
  {
    skip: process.platform !== 'darwin',
  },
  () => {
    // Use the same Foundation objects and migration routine as the installer, in memory.
    // Nothing opens a preferences suite, writes a Dock record, or refreshes the Dock.
    const ids = [
      'other',
      'local.codex-buddy.dev-launcher',
      'local.palboo.dev-launcher',
      'local.palboo.launcher',
    ];
    const inputs = [[]];
    for (let n = 1; n <= 3; n++) {
      for (const prefix of inputs.filter((row) => row.length === n - 1))
        for (const id of ids) inputs.push([...prefix, id]);
    }
    const destination = '/private/tmp/Space Name/Palboo.app';
    const actual = run(`
    ${migrateDockItems.toString()}
    const destination = ${JSON.stringify(destination)};
    const observations = ${JSON.stringify(inputs)}.map(ids => {
      const original = ids.map((id, i) => ({ GUID: i, 'tile-data': {
        'bundle-identifier': id, 'file-data': { _CFURLString: 'file:///old/' }, book: 'bookmark-' + i } }));
      const apps = $(original);
      const first = migrateDockItems(apps, true, destination);
      const second = migrateDockItems(first.next, true, destination);
      return { saved: ObjC.deepUnwrap(first.next), input: ObjC.deepUnwrap(apps),
        changed: first.changed, repeated: second.changed, identical: !!second.next.isEqualToArray(first.next) };
    });
    JSON.stringify(observations)`);
    for (const [i, ids] of inputs.entries()) {
      const expected = [];
      let owned = 0;
      for (const [index, id] of ids.entries()) {
        const original = {
          GUID: index,
          'tile-data': {
            'bundle-identifier': id,
            'file-data': { _CFURLString: 'file:///old/' },
            book: 'bookmark-' + index,
          },
        };
        assert.deepEqual(actual[i].input[index], original);
        if (id === 'other') expected.push(original);
        else if (owned++ === 0)
          expected.push({
            'tile-type': 'file-tile',
            'tile-data': {
              'file-data': {
                _CFURLString: 'file:///private/tmp/Space%20Name/Palboo.app/',
                _CFURLStringType: 15,
              },
              'file-label': 'Palboo',
              'bundle-identifier': 'local.palboo.launcher',
              'file-type': 41,
            },
          });
      }
      assert.deepEqual(actual[i].saved, expected);
      assert.equal(actual[i].changed, owned);
      assert.equal(actual[i].repeated, 0);
      assert.equal(actual[i].identical, true);
    }
  },
);

// Exercise the installed-App branch of install:dev. Only its requests to migrate Dock
// pins feed the real in-memory planner. No filesystem or process commands are exposed.
async function layoutsAfterInstall(pairs) {
  const source = readFileSync(new URL('../scripts/dev-launcher.mjs', import.meta.url), 'utf8');
  const install = source.match(/^async function install\(\) \{[\s\S]*?^\}/m);
  assert.ok(install, 'install:dev entry');
  const plans = [];
  await runInNewContext(`(${install[0]})()`, {
    root: '/fixture/source',
    join,
    process: { execPath: '/fixture/node' },
    existsSync: (path) => path.endsWith('/Contents/MacOS/palboo'),
    spawnSync: () => ({ status: 0, stdout: '1' }),
    hasDevelopmentOwner: () => false,
    stableNodePath: (path) => path,
    command: () => '{}',
    repairDevelopmentDock(options) {
      plans.push(options);
      return { changed: 0 };
    },
  });
  return run(`
    ${migrateDockItems.toString()}
    const plans = ${JSON.stringify(plans)};
    const installed = pins => ObjC.deepUnwrap(plans.reduce(
      (apps, plan) => migrateDockItems(apps, plan.unified, plan.destination).next, $(pins)));
    JSON.stringify(${JSON.stringify(pairs)}.map(pair => pair.map(installed)))`);
}

test(
  'inserting a duplicate Dev pin after the first pin leaves the installed Dock layout identical',
  { skip: process.platform !== 'darwin' },
  async () => {
    const pinned = {
      'tile-type': 'file-tile',
      'tile-data': {
        'bundle-identifier': 'local.palboo.dev-launcher',
        'file-label': 'Palboo Dev',
        'file-type': 41,
        'file-data': {
          _CFURLString: 'file:///Applications/Palboo%20Dev.app/',
          _CFURLStringType: 15,
        },
      },
    };
    const legacy = {
      'tile-data': { 'bundle-identifier': 'local.codex-buddy.dev-launcher', book: 'old' },
    };
    const foreign = (guid) => ({
      GUID: guid,
      'tile-data': { 'bundle-identifier': 'other', book: 'keep' },
    });
    const pairs = [];
    for (const prefix of [[], [foreign(1)]]) {
      for (const suffix of [[], [foreign(2)], [foreign(2), foreign(3)]]) {
        const base = [...prefix, pinned, ...suffix];
        for (let gap = 0; gap <= suffix.length; gap++) {
          const at = prefix.length + 1 + gap;
          for (const extra of [pinned, legacy])
            pairs.push([base, [...base.slice(0, at), extra, ...base.slice(at)]]);
        }
      }
    }
    const layouts = await layoutsAfterInstall(pairs);
    assert.equal(layouts.length, pairs.length);
    for (const [i, [single, duplicate]] of layouts.entries()) {
      assert.equal(single.length, pairs[i][0].length);
      assert.deepEqual(duplicate, single, `input pair ${JSON.stringify(pairs[i])}`);
    }
  },
);

test(
  'unified App replaces the first owned Dock item and removes release/Dev duplicates',
  { skip: process.platform !== 'darwin' },
  (t) => {
    const domain = `local.palboo.dock-test.${randomUUID()}`;
    const root = mkdtempSync(join(tmpdir(), 'palboo-unified-dock-'));
    const defaults = `const d = $.NSUserDefaults.alloc.initWithSuiteName(${JSON.stringify(domain)});`;
    t.after(() => {
      run(`${defaults} d.removePersistentDomainForName(${JSON.stringify(domain)}); d.synchronize;`);
      rmSync(root, { recursive: true, force: true });
    });
    const item = (id) => ({
      'tile-type': 'file-tile',
      'tile-data': { 'bundle-identifier': id, book: 'old-bookmark' },
    });
    const other = item('other.app');
    run(
      `${defaults} d.setPersistentDomainForName($({'persistent-apps':${JSON.stringify([other, item('local.palboo.dev-launcher'), other, item('local.palboo.launcher')])}}),${JSON.stringify(domain)});d.synchronize;`,
    );
    repairDevelopmentDock({ domain, unified: true, backupDirectory: join(root, 'backup') });
    const saved = run(
      `${defaults} JSON.stringify(ObjC.deepUnwrap(d.persistentDomainForName(${JSON.stringify(domain)}))['persistent-apps']);`,
    );
    assert.equal(saved.length, 3);
    assert.deepEqual(saved[0], other);
    assert.deepEqual(saved[2], other);
    assert.equal(saved[1]['tile-data']['bundle-identifier'], 'local.palboo.launcher');
    assert.equal(
      saved[1]['tile-data']['file-data']._CFURLString,
      'file:///Applications/Palboo.app/',
    );
    assert.equal(saved[1]['tile-data'].book, undefined);
    assert.equal(
      repairDevelopmentDock({ domain, unified: true, backupDirectory: join(root, 'again') })
        .changed,
      0,
    );
  },
);

test(
  'Dev Dock migration preserves position and unrelated preferences, removes old aliases and duplicates',
  {
    skip: process.platform !== 'darwin',
  },
  (t) => {
    const domain = `local.palboo.dock-test.${randomUUID()}`;
    const root = mkdtempSync(join(tmpdir(), 'palboo-dock-'));
    const defaults = `const d = $.NSUserDefaults.alloc.initWithSuiteName(${JSON.stringify(domain)});`;
    t.after(() => {
      run(`${defaults} d.removePersistentDomainForName(${JSON.stringify(domain)}); d.synchronize;`);
      rmSync(root, { recursive: true, force: true });
    });
    const other = {
      'tile-type': 'file-tile',
      'tile-data': { 'bundle-identifier': 'other.app', book: 'keep' },
    };
    const old = {
      GUID: 99,
      'tile-type': 'file-tile',
      'tile-data': {
        'bundle-identifier': 'local.codex-buddy.dev-launcher',
        book: 'old-file-identity',
        'file-data': { _CFURLString: 'file:///private/archive/CodexBuddy%20Dev.app/' },
      },
    };
    run(
      `${defaults} d.setPersistentDomainForName($({'persistent-apps': ${JSON.stringify([other, old, other, old])}, 'other-setting': 42}), ${JSON.stringify(domain)}); d.synchronize;`,
    );
    const result = repairDevelopmentDock({ domain, backupDirectory: join(root, 'backup') });
    assert.equal(result.changed, 2);
    assert.equal(statSync(result.backup).mode & 0o777, 0o600);
    assert.match(readFileSync(result.backup, 'utf8'), /old-file-identity/);
    const saved = run(
      `${defaults} JSON.stringify(ObjC.deepUnwrap(d.persistentDomainForName(${JSON.stringify(domain)})));`,
    );
    assert.equal(saved['other-setting'], 42);
    assert.equal(saved['persistent-apps'].length, 3);
    assert.deepEqual(saved['persistent-apps'][0], other);
    assert.deepEqual(saved['persistent-apps'][2], other);
    const tile = saved['persistent-apps'][1]['tile-data'];
    assert.equal(tile['bundle-identifier'], 'local.palboo.dev-launcher');
    assert.equal(tile['file-data']._CFURLString, 'file:///Applications/Palboo%20Dev.app/');
    assert.equal(tile.book, undefined);
    assert.deepEqual(repairDevelopmentDock({ domain, backupDirectory: join(root, 'repeat') }), {
      changed: 0,
    });
    run(
      `${defaults} d.setObjectForKey($(${JSON.stringify([other])}), 'persistent-apps'); d.synchronize;`,
    );
    assert.deepEqual(repairDevelopmentDock({ domain, backupDirectory: join(root, 'unpinned') }), {
      changed: 0,
    });
    assert.deepEqual(
      run(`${defaults} JSON.stringify(ObjC.deepUnwrap(d.objectForKey('persistent-apps')));`),
      [other],
    );
  },
);
