/* [INPUT]: Current CLI binary, isolated service and synthetic settings/tasks/glossary files.
 * [OUTPUT]: Page discovery, authenticated actions, transition results, task relocation and completion, CLI-scoped model organization and deletion guards, imports, exports and persistence checks.
 * [POS]: Never reads installed configuration or connects to a real host or reminders account.
 * [PROTOCOL]: Keep tests/AGENTS.md in sync. */
import assert from 'node:assert/strict';
import { copyFile, mkdtemp, readFile, rm, writeFile, mkdir, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer } from 'node:http';
import { prepareTestBinary } from '../scripts/verify.mjs';
const exec = promisify(execFile);
const { binary } = prepareTestBinary();
const fixtureRoot = await realpath(await mkdtemp(join(tmpdir(), 'buddy-config-cli-')));
const dev = join(fixtureRoot, 'target/dev');
const data = join(dev, 'real');
const devBinary = join(dev, 'bin/palboo');
const manifest = 'plugins/task-progress/.codex-plugin/plugin.json';
const codexHome = join(fixtureRoot, 'codex-home');
await mkdir(data, { recursive: true });
await mkdir(join(dev, 'bin'));
await mkdir(join(fixtureRoot, 'plugins/task-progress/.codex-plugin'), { recursive: true });
await copyFile(new URL('../Cargo.toml', import.meta.url), join(fixtureRoot, 'Cargo.toml'));
await copyFile(new URL('../' + manifest, import.meta.url), join(fixtureRoot, manifest));
await copyFile(binary, devBinary);
let child;
const cli = async (...args) =>
  JSON.parse(
    (await exec(binary, ['--data-dir', data, 'config', ...args], { maxBuffer: 4 * 1024 * 1024 }))
      .stdout,
  );
const set = (scope, patch, ...args) => cli('set', scope, '--json', JSON.stringify(patch), ...args);
async function api(path, body) {
  const { port, token } = JSON.parse(await readFile(join(data, 'runtime.json'), 'utf8'));
  return fetch(`http://127.0.0.1:${port}/api/${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}
async function start() {
  child = spawn(
    devBinary,
    ['--data-dir', data, 'serve', '--port', '0', '--cdp', 'http://127.0.0.1:9', '--allow-fixture'],
    { env: { ...process.env, CODEX_HOME: codexHome }, stdio: 'ignore' },
  );
  for (let n = 0; n < 100; n++) {
    try {
      await cli('get', 'settings');
      return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw Error('fixture service unavailable');
}
async function stop() {
  if (child?.exitCode === null) {
    const done = new Promise((r) => child.once('exit', r));
    child.kill('SIGTERM');
    await done;
  }
}
try {
  const schema = await cli('schema');
  assert.equal(schema.length, 13);
  assert.deepEqual(schema.find((entry) => entry.scope === 'cross-agent-memory')?.fields, [
    'enabled',
  ]);
  assert.deepEqual(schema.find((entry) => entry.scope === 'codex-update-plan')?.fields, [
    'enabled',
  ]);
  assert.deepEqual(schema.find((entry) => entry.scope === 'icloud-backup')?.fields, [
    'expectedRevision',
    'enabled',
  ]);
  assert.ok(schema.every((entry) => entry.scope !== 'codex-host'));
  await assert.rejects(() => cli('schema', 'codex-host'), /invalid value/);
  await assert.rejects(() => set('codex-host', { op: 'start' }, '--confirm'), /invalid value/);
  const launcher = join(data, 'launcher');
  await mkdir(launcher);
  const env = { ...process.env, PALBOO_LAUNCHER_HOME: launcher };
  for (const key of ['PALBOO_HOME', 'CODEX_BUDDY_HOME', 'CODEX_COMPANION_HOME']) delete env[key];
  const modeFile = join(launcher, 'app-mode.json');
  await writeFile(modeFile, '{');
  const auto = async (...args) =>
    JSON.parse((await exec(binary, ['config', ...args], { env })).stdout);
  await auto('schema', 'settings'); // Offline discovery does not read the broken launcher record.
  await assert.rejects(() => auto('get', 'appearance'), /运行模式配置无法读取/);
  const schemaFor = (scope) => schema.find((item) => item.scope === scope);
  assert.ok(schemaFor('settings').fields.includes('chatArchiveEnabled'));
  const sideChatFields = ['sideChatHandoffEnabled', 'sideChatIndependentEnabled'];
  for (const field of sideChatFields) {
    assert.ok(schemaFor('settings').fields.includes(field));
    assert.ok(schemaFor('settings').notes[field]);
  }
  assert.ok(schemaFor('settings').examples.some((patch) => patch.chatArchiveEnabled === false));
  assert.ok(schemaFor('appearance').nestedFields.ui.includes('promptClickMode'));
  assert.ok(schemaFor('model-control').nestedFields.patch.includes('showUsage'));
  assert.ok(schemaFor('model-control').nestedFields.patch.includes('agentOrganizations'));
  assert.ok(schemaFor('model-control').nestedFields.patch.includes('showPersistent'));
  assert.ok(schemaFor('model-control').examples.some((e) => e.patch?.showPersistent === false));
  assert.ok(schemaFor('model-control').nestedFields['patch.presets[]'].includes('agent'));
  assert.ok(schemaFor('model-control').nestedFields['patch.presets[]'].includes('catalogPin'));
  assert.deepEqual(schemaFor('model-control').choices['patch.presets[].selection.speed'], [
    'standard',
    'fast',
    'ultrafast',
  ]);
  assert.ok(schemaFor('layout').operations.includes('edge-tabs'));
  assert.ok(schemaFor('layout').workbench.includes('config workbench show'));
  assert.ok(schemaFor('layout').workbench.includes('config workbench builtin two-column'));
  assert.ok(schemaFor('terminology').operations.includes('reset-library'));
  assert.ok(schemaFor('tasks').readCommands.includes('config reminders status'));
  assert.ok(
    schemaFor('settings').commands.includes('config action test-model --feature terminology'),
  );
  assert.ok(schemaFor('model-control').commands.includes('config action refresh-models'));
  assert.ok(schemaFor('performance').commands.includes('config action connection'));
  assert.ok(schemaFor('tasks').fields.includes('target'));
  assert.ok(schemaFor('tasks').fields.includes('collapsed'));
  assert.ok(schemaFor('tasks').operations.includes('deleteColumn'));
  assert.ok(schemaFor('tasks').operations.includes('collapse'));
  assert.ok(schemaFor('tasks').nestedFields.fields.includes('parentId'));
  const help = (await exec(binary, ['--data-dir', data, 'config', '--help'])).stdout;
  for (const command of ['catalog', 'import', 'export']) assert.ok(help.includes(command));
  for (const name of ['pages', 'action', 'reminders']) assert.ok(help.includes(name));
  const pages = await auto('pages');
  const outline = await readFile(
    new URL('../ui/settings/settings-outline.tsx', import.meta.url),
    'utf8',
  );
  const keysInUI = outline
    .split('export const pageTitles = {')[1]
    .split('export type SettingsPage')[0];
  const ids = [...keysInUI.matchAll(/^  (?:get ['"]?([a-z-]+)['"]?\(\)|([a-z-]+):)/gm)].map(
    (m) => m[1] || m[2],
  );
  assert.deepEqual(pages.map((p) => p.page).sort(), ids.sort());
  assert.ok(pages.every((p) => p.commands.length > 0));
  assert.ok(pages.find((p) => p.page === 'board').commands.includes('config reminders status'));
  await assert.rejects(() => cli('action', 'test-model', '--feature', 'unknown'), /invalid value/);
  await assert.rejects(() => cli('get', 'settings'), /后台未运行/);
  const baseTerm = (id) => ({
    id,
    name: `Fixture ${id}`,
    definition: 'Synthetic foundation entry',
    category: ['Fixture'],
  });
  await writeFile(
    join(data, 'terminology-library.json'),
    JSON.stringify([baseTerm('BASE-1'), baseTerm('BASE-2')]),
  );
  await writeFile(
    join(data, 'features.json'),
    JSON.stringify({
      main: { placement: 'sidebar' },
      features: {
        outline: { placement: 'sidebar', open: true },
        next: { placement: 'sidebar', open: true },
      },
    }),
  );
  await start();
  assert.equal((await cli('action', 'connection')).status, 'disconnected');
  await assert.rejects(() => cli('action', 'switch-mode', 'release'), /--confirm/);
  await assert.rejects(
    () => cli('action', 'install-update', '1.0.0', '--sha256', 'test'),
    /--confirm/,
  );
  await assert.rejects(() => cli('reminders', 'authorize'), /--confirm/);
  await assert.rejects(() => cli('reminders', 'create-list', '--confirm'), /--source/);
  await assert.rejects(() => cli('reminders', 'create-list', '--source', 'fixture'), /--confirm/);
  await assert.rejects(() => cli('reminders', 'status', '--source', 'fixture'), /--source/);
  await writeFile(modeFile, JSON.stringify({ mode: 'release', releaseData: data }));
  const bundle = join(fixtureRoot, 'Palboo.app/Contents');
  const bundleBinary = join(bundle, 'MacOS/palboo');
  await mkdir(join(bundle, 'MacOS'), { recursive: true });
  await writeFile(join(bundle, 'Info.plist'), '<plist/>');
  await copyFile(binary, bundleBinary);
  await writeFile(join(dev, 'owner.json'), JSON.stringify({ root: fixtureRoot, pid: process.pid }));
  await writeFile(
    join(dev, 'session.json'),
    JSON.stringify({
      controller: fixtureRoot,
      source: fixtureRoot,
      runtime: data,
      supervisorPid: process.pid,
    }),
  );
  await writeFile(modeFile, JSON.stringify({ mode: 'development', source: fixtureRoot }));
  await assert.rejects(
    () => exec(binary, ['--data-dir', fixtureRoot, 'config', 'action', 'dev-sources'], { env }),
    /数据目录与当前开发来源不一致/,
  );
  // A pending stdin patch lets us check exec handoff before the command exits.
  const pending = exec(bundleBinary, ['config', 'set', 'settings', '--file', '-', '--dry-run'], {
    env,
  });
  try {
    let forwarded = false;
    for (let i = 0; i < 100 && !forwarded; i++) {
      const { stdout } = await exec('ps', ['-p', String(pending.child.pid), '-o', 'command=']);
      forwarded = stdout.trimStart().startsWith(devBinary + ' --native-desktop --data-dir ');
      if (!forwarded) await new Promise((resolve) => setTimeout(resolve, 30));
    }
    assert.ok(forwarded, 'bundled CLI delegates to the confirmed active worktree binary');
  } finally {
    pending.child.stdin.end('{"chatArchiveEnabled":false}');
    assert.equal(JSON.parse((await pending).stdout).dryRun, true);
  }
  const runtime = JSON.parse(await readFile(join(data, 'runtime.json'), 'utf8'));
  assert.ok(runtime.configSocket);
  assert.equal((await auto('get', 'settings')).chatArchiveEnabled, true);
  const wrongToken = join(data, 'unauthorized');
  await mkdir(wrongToken);
  await writeFile(join(wrongToken, 'runtime.json'), JSON.stringify({ ...runtime, token: 'wrong' }));
  await assert.rejects(
    () => exec(binary, ['--data-dir', wrongToken, 'config', 'get', 'settings']),
    /连接凭据/,
  );
  await writeFile(
    join(wrongToken, 'runtime.json'),
    JSON.stringify({ ...runtime, configSocket: join(wrongToken, 'missing') }),
  );
  await assert.rejects(
    () =>
      exec(binary, [
        '--data-dir',
        wrongToken,
        'config',
        'set',
        'settings',
        '--json',
        '{"chatArchiveEnabled":false}',
      ]),
    /套接字不可用/,
  );
  assert.equal((await auto('get', 'settings')).chatArchiveEnabled, true);
  assert.ok(schemaFor('performance').commands.includes('config archive-local-chats'));
  assert.ok(
    schemaFor('performance').commands.includes(
      'config archive-local-chats --cli antigravity --sessions',
    ),
  );
  await assert.rejects(() => cli('archive-local-chats'), /尚未连接 Codex/);
  await assert.rejects(() => cli('archive-local-chats', '--list'), /尚未连接 Codex/);
  assert.ok(
    schemaFor('performance').commands.includes('config archive-local-chats --cloud --list'),
  );
  await assert.rejects(() => cli('archive-local-chats', '--cloud', '--list'), /尚未连接 Codex/);
  for (const sourceFlag of ['--chatgpt', '--chatgpt-work', '--all']) {
    assert.ok(
      schemaFor('performance').commands.includes(`config archive-local-chats ${sourceFlag} --list`),
    );
    await assert.rejects(() => cli('archive-local-chats', sourceFlag, '--list'), /尚未连接 Codex/);
    for (const flag of [
      '--cloud',
      ...(sourceFlag === '--all' ? [] : ['--protect']),
      '--cli=codex',
      '--confirm=fedcba98-7654-4321-8123-0123456789ab',
    ]) {
      await assert.rejects(
        () => cli('archive-local-chats', sourceFlag, flag),
        /cannot be used with/,
      );
    }
  }
  await assert.rejects(() => cli('archive-local-chats', '--all', '--protect'), /尚未连接 Codex/);
  for (const flag of ['--project=projectless', '--chatgpt', '--chatgpt-work']) {
    await assert.rejects(() => cli('archive-local-chats', '--all', flag), /cannot be used with/);
  }
  await assert.rejects(
    () => cli('archive-local-chats', '--chatgpt', '--chatgpt-work'),
    /cannot be used with/,
  );
  await assert.rejects(
    () =>
      cli('archive-local-chats', '--cloud', '--confirm', 'fedcba98-7654-4321-8123-0123456789ab'),
    /cannot be used/,
  );
  await assert.rejects(() => cli('archive-local-chats', '--cli', 'antigravity'), /尚未连接 Codex/);
  await assert.rejects(() => cli('archive-local-chats', '--sessions'), /尚未连接 Codex/);
  await assert.rejects(() => cli('archive-local-chats', '--list', '--sessions'), /cannot be used/);
  await assert.rejects(
    () =>
      cli(
        'archive-local-chats',
        '--cli',
        'codex',
        '--inactive-days',
        '7',
        '--keep-recent',
        '3',
        '--protect',
      ),
    /尚未连接 Codex/,
  );
  await assert.rejects(
    () => cli('archive-local-chats', '--inactive-days', '7', '--from', '2026-11-01'),
    /cannot be used/,
  );
  await assert.rejects(
    () => cli('archive-local-chats', '--list', '--cli', 'antigravity'),
    /cannot be used/,
  );
  await assert.rejects(() => cli('archive-local-chats', '--confirm', 'invalid'), /invalid value/);
  await assert.rejects(
    () => cli('archive-local-chats', '--confirm', 'fedcba98-7654-4321-8123-0123456789ab'),
    /尚未连接 Codex/,
  );
  assert.ok(
    schemaFor('performance').commands.includes(
      'config archive-local-chats --project projectless --keep-pinned',
    ),
  );
  await assert.rejects(
    () => cli('archive-local-chats', '--project', 'projectless', '--keep-pinned'),
    /尚未连接 Codex/,
  );
  await assert.rejects(
    () => cli('archive-local-chats', '--list', '--keep-pinned'),
    /cannot be used/,
  );
  const sideChatSettings = await auto('get', 'settings');
  for (const field of sideChatFields) {
    const other = sideChatFields.find((key) => key !== field);
    assert.equal(sideChatSettings[field], true);
    const saved = await set('settings', { [field]: false });
    assert.equal(saved.current[field], false);
    assert.equal(saved.current[other], true);
    assert.equal(saved.current.generationRevision, sideChatSettings.generationRevision);
    assert.equal((await cli('get', 'settings'))[field], false);
    await set('settings', { [field]: true });
  }
  const archiveSettings = await auto('get', 'settings');
  assert.equal(archiveSettings.chatArchiveEnabled, true);
  await set('settings', { chatArchiveEnabled: false }, '--dry-run');
  assert.equal((await cli('get', 'settings')).chatArchiveEnabled, true);
  const archiveOff = await auto(
    'set',
    'settings',
    '--json',
    JSON.stringify({
      chatArchiveEnabled: false,
      expectedRevision: archiveSettings.configurationRevision,
    }),
  );
  assert.equal(archiveOff.current.chatArchiveEnabled, false);
  assert.equal(archiveOff.current.generationRevision, archiveSettings.generationRevision);
  for (const args of [[], ['--list'], ['--confirm', 'fedcba98-7654-4321-8123-0123456789ab']]) {
    await assert.rejects(() => cli('archive-local-chats', ...args), /批量归档已关闭/);
  }
  const denied = await api('chat-archive', { op: 'preview' });
  assert.equal(denied.status, 400);
  assert.deepEqual(await denied.json(), {
    ok: false,
    code: 'request_failed',
    message: '批量归档已关闭。',
  });
  const libraryBefore = await cli('get', 'web-library');
  assert.equal(libraryBefore.vault, null);
  assert.ok(Array.isArray((await cli('catalog', 'vaults')).vaults));
  const notesFolder = join(data, 'synthetic-vault');
  await mkdir(notesFolder);
  await assert.rejects(() => set('web-library', { vault: notesFolder }), /明确确认/);
  const libraryDry = await set('web-library', { vault: notesFolder }, '--dry-run');
  assert.equal(libraryDry.dryRun, true);
  assert.equal((await cli('get', 'web-library')).revision, libraryBefore.revision);
  await set(
    'web-library',
    {
      vault: notesFolder,
      sites: [{ id: 'example', name: 'Example', url: 'https://example.invalid' }],
    },
    '--confirm',
  );
  const librarySaved = await cli('get', 'web-library');
  assert.equal(librarySaved.vault, await realpath(notesFolder));
  await set('web-library', { attachments: [] });
  assert.deepEqual((await cli('get', 'web-library')).sites, librarySaved.sites);
  await assert.rejects(
    () => set('web-library', { expectedRevision: 0, enabled: false }),
    /修订已变化/,
  );
  await assert.rejects(() => set('web-library', { sites: [] }), /明确确认/);
  await assert.rejects(
    () =>
      set('web-library', { sites: [{ id: 'bad', name: 'Bad', url: 'file:///tmp' }] }, '--confirm'),
    /HTTP/,
  );
  assert.equal((await cli('get', 'web-library')).sites[0].id, 'example');
  const anotherFolder = join(data, 'second-vault');
  await mkdir(anotherFolder);
  const folderList = [
    ...librarySaved.folders,
    { id: 'second', name: 'Second', path: anotherFolder, attachments: [] },
  ];
  await assert.rejects(() => set('web-library', { folders: folderList }), /明确确认/);
  await set('web-library', { folders: folderList }, '--confirm');
  assert.equal((await cli('get', 'web-library')).folders.length, 2);
  await assert.rejects(() => cli('open-website', 'folder:second'), /ChatGPT.*连接/);
  await assert.rejects(() => set('web-library', { folders: librarySaved.folders }), /明确确认/);
  await set('web-library', { folders: librarySaved.folders }, '--confirm');
  assert.equal((await cli('get', 'web-library')).folders.length, 1);

  await assert.rejects(() => cli('open-website', 'example'), /ChatGPT.*连接/);
  const original = await cli('get', 'settings');
  const dry = await set('settings', { generationMode: 'manual' }, '--dry-run');
  assert.equal(dry.dryRun, true);
  assert.equal(
    (await cli('get', 'settings')).configurationRevision,
    original.configurationRevision,
  );
  await assert.rejects(
    () => set('settings', { maxItems: 4, expectedRevision: original.configurationRevision + 1 }),
    /修订已变化/,
  );
  await assert.rejects(() => set('appearance', { setingsTheme: 'dark' }), /未知/);
  for (const patch of [
    { clearApiKey: true },
    { apiKey: 'fixture-key' },
    { model: 'custom' },
    { jev: { consent: true } },
    { maxInputChars: 12000 },
    { timeoutMs: 1500 },
  ]) {
    await assert.rejects(() => set('settings', patch), /未知/);
  }
  const modelFields = ['nextCodexModel', 'promptCodexModel', 'terminologyCodexModel'];
  for (const field of modelFields) {
    assert.ok(schema.find((entry) => entry.scope === 'settings').fields.includes(field));
    const chosen = await set('settings', { [field]: '' });
    assert.equal(chosen.current[field], '');
    const onDisk = JSON.parse(await readFile(join(data, 'config.json'), 'utf8'));
    assert.deepEqual(
      modelFields.filter((key) => Object.hasOwn(onDisk, key)),
      modelFields.slice(0, modelFields.indexOf(field) + 1),
    );
  }
  assert.equal((await cli('get', 'settings')).codexModel, '');
  const changed = await set('settings', { maxItems: 4 });
  assert.equal(changed.current.maxItems, 4);
  const customDirection = {
    id: 'cli-custom',
    name: 'Review coverage',
    instruction: 'Check omitted cases.',
    enabled: true,
  };
  const generated = await set('settings', {
    directionLibrary: [...changed.current.directionLibrary, customDirection],
    selectedDirections: [...changed.current.selectedDirections].reverse(),
    quickPrompts: [
      ...changed.current.quickPrompts,
      { label: 'Review', prompt: 'Review the plan.' },
    ],
    grokbotAutoSync: false,
    tokenMeterEnabled: false,
  });
  assert.equal(generated.current.directionLibrary.at(-1).id, 'cli-custom');
  assert.equal(generated.current.builtInDirections.length, 12);
  assert.equal(generated.current.quickPrompts.at(-1).label, 'Review');
  const appearance = await cli('get', 'appearance');
  assert.equal(appearance.settingsTheme, null);
  assert.deepEqual(appearance.startup, { mode: 'restore', location: 'inside' });
  await set('appearance', { startup: { mode: 'closed', location: 'outside' } });
  const startup = await set('appearance', { startup: { mode: 'restore' } });
  assert.deepEqual(startup.current.startup, { mode: 'restore', location: 'outside' });
  assert.deepEqual(startup.current.ui, appearance.ui);
  assert.equal(startup.current.detached, appearance.detached);
  await assert.rejects(
    () => set('appearance', { startup: { mode: 'invalid' } }),
    /启动显示选项无效/,
  );
  await assert.rejects(() => set('appearance', { startup: { unknown: true } }), /未知/);
  const dark = await set('appearance', { settingsTheme: 'dark' });
  assert.equal(dark.current.settingsTheme, 'dark');
  assert.deepEqual(dark.current.ui, appearance.ui);
  await assert.rejects(() => set('appearance', { settingsTheme: 'other' }), /主题无效/);
  assert.equal((await cli('get', 'appearance')).settingsTheme, 'dark');
  assert.equal(appearance.settingsAccent.source, 'chatgpt');
  await set('appearance', { settingsAccent: { source: 'custom', color: '#008866' } });
  const accent = await set('appearance', { settingsAccent: { source: 'palboo' } });
  assert.deepEqual(accent.current.settingsAccent, { source: 'palboo', color: '#008866' });
  assert.deepEqual(accent.current.ui, appearance.ui);
  await assert.rejects(
    () => set('appearance', { settingsAccent: { color: 'invalid' } }),
    /强调色无效/,
  );
  await set('appearance', {
    language: 'en',
    ui: { labelOnly: true, promptClickMode: 'hybrid', dockWidth: 360, sidebarNewChat: true },
  });
  await set('appearance', {
    typography: { mode: 'custom', source: 'composer', customSize: 21, scale: 120 },
  });
  const font = await set('appearance', { typography: { scale: 110 } });
  assert.deepEqual(font.current.typography, {
    mode: 'custom',
    source: 'composer',
    customSize: 21,
    scale: 110,
  });
  assert.equal(font.current.ui.promptClickMode, 'hybrid');
  await assert.rejects(() => set('appearance', { typography: { scle: 110 } }), /未知/);
  await set('tasks', { op: 'modules', boardEnabled: true });
  const taskLayout = await cli('get', 'tasks');
  assert.equal(taskLayout.store.viewMode, 'merged');
  const expandedBoard = await set('tasks', { op: 'view', viewMode: 'expanded' });
  assert.equal(expandedBoard.current.store.viewMode, 'expanded');
  assert.deepEqual(expandedBoard.current.store.tasks, taskLayout.store.tasks);
  assert.equal(expandedBoard.current.store.syncEnabled, taskLayout.store.syncEnabled);
  await assert.rejects(() => set('tasks', { op: 'view', viewMode: 'invalid' }), /看板视图无效/);
  await set('tasks', { op: 'view', viewMode: 'merged' });
  const created = await set('tasks', {
    op: 'create',
    fields: {
      title: 'CLI 合成任务',
      notes: '保留说明',
      priority: 3,
      due: { year: 2026, month: 10, day: 20, hour: 9, minute: 0, timeZone: 'Asia/Shanghai' },
    },
  });
  const task = created.current.store.tasks[0];
  const edited = await set('tasks', { op: 'update', id: task.id, fields: { priority: 5 } });
  assert.equal(edited.current.store.tasks[0].fields.priority, 5);
  assert.equal(edited.current.store.tasks[0].fields.notes, '保留说明');
  assert.equal(edited.current.store.tasks[0].fields.due.timeZone, 'Asia/Shanghai');
  const archivedUpdate = await set('tasks', { op: 'update', id: task.id, archived: true });
  assert.equal(archivedUpdate.current.store.tasks[0].archived, true);
  assert.equal(archivedUpdate.current.store.tasks[0].fields.priority, 5);
  await set('tasks', { op: 'update', id: task.id, archived: false });
  await assert.rejects(
    () =>
      set('tasks', { op: 'update', id: task.id, expectedTask: task, fields: { title: 'stale' } }),
    /修订已变化/,
  );
  await assert.rejects(() => set('tasks', { op: 'remove', id: task.id }), /明确确认/);
  assert.equal((await cli('get', 'tasks')).store.tasks.length, 1);
  const withCustomCol = await set('tasks', { op: 'createColumn', title: '自定义分组' });
  const customColId = withCustomCol.current.store.columns.find((c) => c.title === '自定义分组').id;
  const subCreated = await set('tasks', {
    op: 'create',
    fields: { title: 'CLI 子任务', parentId: task.id },
  });
  const subTask = subCreated.current.store.tasks.find((t) => t.fields.parentId === task.id);
  assert.equal(subTask.fields.column, 'todo');
  const up = await set('tasks', {
    op: 'relocate',
    id: subTask.id,
    parentId: null,
    column: 'doing',
  });
  assert.equal(up.current.store.tasks.find((t) => t.id === subTask.id).fields.parentId, null);
  await set('tasks', { op: 'relocate', id: subTask.id, parentId: task.id });
  const finished = await set('tasks', { op: 'update', id: task.id, fields: { completed: true } });
  assert.ok(finished.current.store.tasks.every((t) => t.fields.completed));
  await set('tasks', { op: 'update', id: task.id, fields: { completed: false } });
  await set('tasks', { op: 'update', id: task.id, fields: { column: customColId } });
  assert.equal(
    (await cli('get', 'tasks')).store.tasks.find((t) => t.id === subTask.id).fields.column,
    customColId,
  );
  await set('tasks', { op: 'collapse', target: 'column', id: customColId, collapsed: true });
  await assert.rejects(() => set('tasks', { op: 'deleteColumn', id: customColId }), /明确确认/);
  const deletedCol = await set('tasks', { op: 'deleteColumn', id: customColId }, '--confirm');
  assert.deepEqual(deletedCol.current.store.collapsedColumns, []);
  assert.equal(
    deletedCol.current.store.tasks.find((t) => t.id === subTask.id).fields.column,
    'todo',
  );
  await set('tasks', { op: 'remove', id: subTask.id }, '--confirm');
  assert.equal((await cli('get', 'tasks')).store.tasks.length, 1);
  await set('terminology', { jumpOnClick: false });
  const surface = await cli('get', 'surfaces');
  await set('surfaces', {
    placement: 'sidebar',
    theme: { theme: 'matte', liquidVariant: 'regular' },
  });
  const latest = await cli('get', 'surfaces');
  assert.equal(latest.preferences.themes.sidebar.theme, 'matte');
  assert.deepEqual(latest.preferences.themes.desktop, surface.preferences.themes.desktop);
  await set('surfaces', { placement: 'sidebar', theme: { liquidVariant: 'clear' } });
  const material = await set('surfaces', {
    placement: 'sidebar',
    theme: { theme: 'native-glass' },
  });
  assert.equal(material.current.preferences.themes.sidebar.liquidVariant, 'clear');
  await set('surfaces', { edge: { edge: 'top', screen: 'codex', keepOpen: true } });
  const edgePosition = await set('surfaces', { edge: { position: 0.4 } });
  assert.equal(edgePosition.current.preferences.edge.screen, 'codex');
  assert.equal(edgePosition.current.preferences.edge.keepOpen, true);
  assert.equal((await cli('get', 'model-control')).preferences.showPersistent, true);
  await set('model-control', { patch: { showPersistent: false } });
  await assert.rejects(() => set('model-control', { patch: { showPersistent: 'true' } }));
  await set('model-control', { patch: { modelColumnWidth: 240 } });
  assert.equal((await cli('get', 'model-control')).preferences.showPersistent, false);
  await set('model-control', { patch: { showPersistent: true } });
  assert.equal((await cli('get', 'model-control')).preferences.showPersistent, true);
  assert.equal((await cli('get', 'model-control')).preferences.modelColumnWidth, 240);
  const organization = {
    showUsage: false,
    pinned: ['fixture-model'],
    groups: [{ id: 'cli-group', name: 'Fixture' }],
    modelOverrides: { 'fixture-model': { groupId: 'cli-group' } },
    presets: [
      {
        id: 'fixture-preset',
        name: 'Fixture',
        selection: { model: 'fixture-model', reasoning: 'low', speed: 'standard' },
      },
      {
        id: 'ultrafast-preset',
        agent: 'codex',
        name: 'Fixture',
        selection: { model: 'fixture-model', reasoning: 'low', speed: 'ultrafast' },
      },
    ],
  };
  await set('model-control', { patch: organization });
  const modelWidth = await set('model-control', { patch: { modelColumnWidth: 220 } });
  assert.equal(modelWidth.current.preferences.showUsage, false);
  assert.deepEqual(modelWidth.current.preferences.presets, organization.presets);
  const replaced = structuredClone(organization.presets);
  replaced[1].selection = { model: 'replacement', reasoning: 'high', speed: 'fast' };
  await set('model-control', { patch: { presets: replaced } });
  assert.deepEqual((await cli('get', 'model-control')).preferences.presets, replaced);
  await set('model-control', { patch: { presets: organization.presets } });
  await assert.rejects(() => set('model-control', { patch: { presets: [] } }), /明确确认/);
  const agentOrganizations = {
    claude: {
      modelColumnWidth: 190,
      pinned: ['shared-model'],
      modelOrder: ['shared-model'],
      groups: [{ id: 'claude-group', name: 'Claude fixture' }],
      modelOverrides: { 'shared-model': { groupId: 'claude-group' } },
      groupOrder: ['claude-group'],
      expandedGroups: ['claude-group'],
    },
    gemini: {
      modelColumnWidth: 210,
      pinned: ['shared-model'],
      modelOrder: ['shared-model'],
      groups: [],
      modelOverrides: { 'shared-model': { manufacturer: 'Fixture' } },
      groupOrder: [],
      expandedGroups: [],
    },
  };
  const scopedPresets = [
    ...organization.presets,
    { ...organization.presets[0], id: 'claude-preset', agent: 'claude' },
    { ...organization.presets[0], id: 'claude-pin', agent: 'claude', catalogPin: true },
  ];
  await set('model-control', { patch: { agentOrganizations, presets: scopedPresets } });
  const scoped = (await cli('get', 'model-control')).preferences;
  assert.deepEqual(scoped.agentOrganizations, agentOrganizations);
  assert.deepEqual(
    scoped.presets,
    scopedPresets,
    'legacy and scoped presets retain their identities',
  );
  assert.deepEqual(scoped.pinned, organization.pinned, 'CLI edits preserve the Codex organization');
  assert.deepEqual(scoped.groups, organization.groups);
  assert.deepEqual(scoped.modelOverrides, organization.modelOverrides);
  const unrelated = await set('model-control', { patch: { modelColumnWidth: 230 } });
  assert.deepEqual(unrelated.current.preferences.agentOrganizations, agentOrganizations);
  for (const key of ['pinned', 'groups']) {
    const removed = structuredClone(agentOrganizations);
    removed.claude[key] = [];
    if (key === 'groups') {
      removed.claude.modelOverrides = {};
      removed.claude.groupOrder = [];
      removed.claude.expandedGroups = [];
    }
    await assert.rejects(
      () => set('model-control', { patch: { agentOrganizations: removed } }),
      /明确确认/,
    );
    assert.deepEqual(
      (await cli('get', 'model-control')).preferences.agentOrganizations,
      agentOrganizations,
    );
  }
  const onlyGemini = { gemini: agentOrganizations.gemini };
  const removal = { patch: { agentOrganizations: onlyGemini } };
  const removalPreview = await set('model-control', removal, '--dry-run');
  assert.equal(removalPreview.confirmationRequired, true);
  await assert.rejects(() => set('model-control', removal), /明确确认/);
  assert.deepEqual(
    (await cli('get', 'model-control')).preferences.agentOrganizations,
    agentOrganizations,
  );
  const confirmedRemoval = await set('model-control', removal, '--confirm');
  assert.deepEqual(confirmedRemoval.current.preferences.agentOrganizations, onlyGemini);
  assert.deepEqual(confirmedRemoval.current.preferences.presets, scopedPresets);
  assert.deepEqual(confirmedRemoval.current.preferences.pinned, organization.pinned);
  const layout = {
    axis: 'vertical',
    groups: [
      { ids: ['outline'], active: 'outline', weight: 1 },
      { ids: ['next'], active: 'next', weight: 1 },
    ],
  };
  const arranged = await set('layout', { op: 'main-layout', placement: 'sidebar', layout });
  assert.deepEqual(arranged.current.layouts.sidebar, layout);
  await assert.rejects(
    () => set('layout', { op: 'main-layout', placement: 'sidebar', layout, expectedLayout: null }),
    /布局已变化/,
  );
  for (const op of [
    'main-preset-save',
    'main-preset-apply',
    'main-preset-rename',
    'main-preset-update',
    'main-preset-delete',
  ])
    assert.ok(schemaFor('layout').operations.includes(op));
  assert.ok(schemaFor('layout').nestedFields.layout.includes('visible'));
  // Complete the same owner handshake as a mounted view in this isolated service.
  for (const entry of (await cli('get', 'layout')).features) {
    if (!entry.pending) continue;
    const ready = await api('features', {
      op: 'ready',
      id: entry.id,
      owner: entry.pending.owner,
    });
    assert.equal(ready.ok, true, JSON.stringify(await ready.json()));
  }
  const presetLayout = { ...layout, visible: ['outline'] };
  const savedPreset = await set('layout', {
    op: 'main-preset-save',
    placement: 'sidebar',
    name: '阅读',
    scope: 'sidebar',
    layout: presetLayout,
  });
  const preset = savedPreset.current.layoutPresets[0];
  assert.equal(preset.scope, 'sidebar');
  assert.deepEqual(schemaFor('layout').choices.scope, ['all', 'sidebar', 'overlay', 'desktop']);
  const updatedPreset = await set('layout', {
    op: 'main-preset-update',
    id: preset.id,
    scope: 'all',
  });
  assert.equal(updatedPreset.current.layoutPresets[0].scope, 'sidebar');
  assert.equal(updatedPreset.current.layoutPresets[0].name, '阅读');
  assert.deepEqual(updatedPreset.current.layoutPresets[0].layout, presetLayout);
  await assert.rejects(
    () => set('layout', { op: 'main-preset-update', id: preset.id, scope: 'edge' }),
    /适用形式无效/,
  );
  const oldPresetRevision = savedPreset.current.layoutPresetsRevision;
  await set('layout', { op: 'main-preset-apply', placement: 'sidebar', id: preset.id });
  assert.deepEqual((await cli('get', 'layout')).layouts.sidebar, presetLayout);
  await set('layout', { op: 'main-preset-rename', id: preset.id, name: '专注' });
  await assert.rejects(
    () =>
      set('layout', {
        op: 'main-preset-rename',
        id: preset.id,
        name: '过期',
        expectedRevision: oldPresetRevision,
      }),
    /修订已变化/,
  );
  await assert.rejects(
    () =>
      set('layout', {
        op: 'main-preset-save',
        id: preset.id,
        name: '覆盖',
        placement: 'sidebar',
        layout,
      }),
    /明确确认/,
  );
  await set(
    'layout',
    {
      op: 'main-preset-save',
      id: preset.id,
      name: '对照',
      placement: 'sidebar',
      layout: { ...layout, visible: ['outline', 'next'] },
    },
    '--confirm',
  );
  assert.equal(
    (await cli('get', 'layout')).layoutPresets[0].scope,
    'sidebar',
    'overwrite retains scope',
  );
  await assert.rejects(
    () => set('layout', { op: 'main-preset-delete', id: preset.id }),
    /明确确认/,
  );
  await set('layout', { op: 'main-preset-delete', id: preset.id }, '--confirm');
  const afterPresetDelete = await cli('get', 'layout');
  assert.equal(afterPresetDelete.layoutPresets.length, 0);
  assert.deepEqual(afterPresetDelete.layouts.sidebar, presetLayout);
  const noHost = await api('settings/open', { section: 'layout-presets' });
  assert.equal(noHost.ok, false);
  assert.match((await noHost.json()).message, /ChatGPT.*连接/);
  await assert.rejects(
    () => exec(binary, ['--data-dir', data, 'start']),
    /无法在 ChatGPT 内打开设置/,
  );
  assert.ok(await cli('get', 'settings'), 'failed settings navigation keeps the service alive');
  const stacked = {
    axis: 'vertical',
    groups: [
      {
        axis: 'horizontal',
        weight: 1,
        groups: [
          { ids: ['outline', 'next'], active: 'next', weight: 1, collapsed: true },
          { ids: ['terms'], active: 'terms', weight: 1 },
        ],
      },
      { ids: ['board'], active: 'board', weight: 1, collapsed: true },
    ],
  };
  assert.deepEqual(
    (await set('layout', { op: 'main-layout', placement: 'sidebar', layout: stacked })).current
      .layouts.sidebar,
    stacked,
  );
  await set('layout', {
    op: 'edge-tabs',
    tabs: { order: ['model', 'board', 'terms'], selected: 'model' },
  });
  const edgeTabs = await set('layout', { op: 'edge-tabs', tabs: { selected: 'board' } });
  assert.deepEqual(edgeTabs.current.edgeTabs.order, ['model', 'board', 'terms']);
  await assert.rejects(
    () =>
      set('layout', {
        op: 'edge-tabs',
        tabs: { selected: 'terms' },
        expected: { order: [], selected: '' },
      }),
    /修订已变化/,
  );

  // Names and opaque files queue work; this CLI never triggers a chat or replaces the foundation.
  await set('terminology', {
    action: 'manual',
    entries: [
      {
        id: 'ignored',
        name: 'Personal fixture',
        definition: 'Synthetic personal entry',
        category: ['Fixture'],
      },
    ],
  });
  await set('terminology', { action: 'favorite', id: 'BASE-1' });
  await set('terminology', { action: 'master', id: 'BASE-1' });
  const names = await set('terminology', { action: 'add-names', names: ['Fixture deferred name'] });
  const job = names.current.imports.jobs[0];
  assert.equal(job.status, 'queued');
  assert.equal(job.kind, 'name');
  await assert.rejects(() => set('terminology', { names: ['silently ignored'] }), /不接受/);
  const stale = await api('terminology', {
    action: 'add-names',
    names: ['stale name'],
    revision: names.current.imports.revision - 1,
  });
  assert.equal(stale.ok, false, 'backend rejects concurrent library writes, not only the CLI');
  const stalePreferences = await api('terminology', {
    action: 'unfavorite',
    id: 'BASE-1',
    revision: 0,
  });
  assert.equal(stalePreferences.ok, false);
  await set('terminology', { action: 'retry-import', id: job.id });
  const file = join(data, 'terms # & 术语.any');
  const opaque = Buffer.alloc(70_000, 0xe3); // Beyond the JSON-patch limit, intentionally not text/JSON.
  await writeFile(file, opaque);
  const importsBefore = (await cli('get', 'terminology')).imports;
  assert.equal((await cli('import', 'terminology', '--file', file, '--dry-run')).uploaded, false);
  assert.deepEqual((await cli('get', 'terminology')).imports, importsBefore);
  const uploaded = await cli('import', 'terminology', '--file', file);
  const fileJob = uploaded.current.imports.jobs.find((entry) => entry.kind === 'file');
  assert.equal(uploaded.execution, 'next-user-message');
  assert.equal(fileJob.name, 'terms # & 术语.any');
  assert.equal(fileJob.status, 'queued');
  assert.deepEqual(
    await readFile(join(data, 'terminology-imports', fileJob.id, 'source.any')),
    opaque,
  );
  await writeFile(join(data, 'too-big.bin'), Buffer.alloc(8_000_001));
  await assert.rejects(
    () => cli('import', 'terminology', '--file', join(data, 'too-big.bin')),
    /8 MB/,
  );
  assert.equal((await cli('get', 'terminology')).imports.jobs.length, 2);
  const exported = await cli('export', 'terminology');
  assert.equal(exported.entries.length, 2);
  assert.ok(exported.entries.some((entry) => entry.id === 'BASE-1'));
  assert.ok(!exported.entries.some((entry) => entry.id === 'BASE-2'));
  const exportedPath = join(data, 'personal.md');
  await cli('export', 'terminology', '--format', 'markdown', '--output', exportedPath);
  assert.ok((await readFile(exportedPath, 'utf8')).includes('Personal fixture'));
  await assert.rejects(() => cli('export', 'terminology', '--output', exportedPath), /不会被覆盖/);
  assert.ok((await readFile(exportedPath, 'utf8')).includes('Personal fixture'));
  await assert.rejects(
    () => set('terminology', { action: 'remove-import', id: fileJob.id }),
    /明确确认/,
  );
  await set('terminology', { action: 'remove-import', id: fileJob.id }, '--confirm');
  await assert.rejects(
    () => readFile(join(data, 'terminology-imports', fileJob.id, 'source.any')),
    /ENOENT/,
  );
  const resetPreview = await set('terminology', { action: 'reset-library' }, '--dry-run');
  assert.equal(resetPreview.confirmationRequired, true);
  assert.equal(resetPreview.patch.revision, resetPreview.before.imports.revision);
  await assert.rejects(() => set('terminology', { action: 'reset-library' }), /明确确认/);
  const reset = await set('terminology', { action: 'reset-library' }, '--confirm');
  assert.deepEqual(
    reset.current.entries.map((entry) => entry.id),
    ['BASE-1', 'BASE-2'],
  );
  assert.deepEqual(reset.current.preferences.favorites, ['BASE-1']);
  assert.deepEqual(reset.current.preferences.mastered, ['BASE-1']);
  assert.equal(reset.current.imports.jobs.length, 0);
  const keys = Object.keys(await cli('get'));
  assert.deepEqual(keys.sort(), schema.map((entry) => entry.scope).sort());
  await stop();
  await start();
  assert.equal((await cli('get', 'appearance')).settingsTheme, 'dark');
  assert.equal((await cli('get', 'settings')).chatArchiveEnabled, false);
  await assert.rejects(() => cli('archive-local-chats', '--list'), /批量归档已关闭/);
  assert.equal(
    (await set('settings', { chatArchiveEnabled: true })).current.chatArchiveEnabled,
    true,
  );
  await assert.rejects(() => cli('archive-local-chats', '--list'), /尚未连接 Codex/);
  assert.equal((await cli('get', 'settings')).codexModel, '');
  assert.equal((await cli('get', 'tasks')).store.tasks[0].fields.priority, 5);
  assert.equal((await cli('get', 'appearance')).language, 'en');
  assert.equal((await cli('get', 'appearance')).typography.customSize, 21);
  assert.equal((await cli('get', 'model-control')).preferences.showUsage, false);
  assert.equal((await cli('get', 'layout')).edgeTabs.selected, 'board');
  assert.equal((await cli('get', 'terminology')).entries.length, 2);
  const tasksCli = async (dir, ...args) =>
    JSON.parse(
      (await exec(binary, ['--data-dir', dir, 'tasks', ...args], { maxBuffer: 4 * 1024 * 1024 }))
        .stdout,
    );
  const liveList = await tasksCli(data, 'list', '--json');
  assert.equal(liveList.store.tasks.length, 1);
  const liveAdded = await tasksCli(data, 'add', '--title', 'Live CLI task', '--json');
  const liveAddedTask = liveAdded.store.tasks.find((t) => t.fields.title === 'Live CLI task');
  assert.ok(liveAddedTask);
  const liveToggled = await tasksCli(data, 'toggle', liveAddedTask.id, '--json');
  assert.equal(
    liveToggled.store.tasks.find((t) => t.id === liveAddedTask.id).fields.completed,
    true,
  );
  const liveCollapsed = await tasksCli(
    data,
    'collapse',
    '--target',
    'column',
    '--id',
    'todo',
    '--collapsed',
    'true',
    '--json',
  );
  assert.deepEqual(liveCollapsed.store.collapsedColumns, ['todo']);
  const liveSynced = await tasksCli(data, 'sync', '--json');
  assert.equal(liveSynced.store.syncEnabled, false);
  await stop();
  const offlineTasksDir = join(data, 'offline-tasks');
  await mkdir(offlineTasksDir);
  const offlineInitial = await tasksCli(offlineTasksDir, 'list', '--json');
  assert.equal(offlineInitial.store.boardEnabled, false);
  const offlineParent = await tasksCli(
    offlineTasksDir,
    'add',
    '--title',
    'Offline Parent',
    '--column',
    'doing',
    '--json',
  );
  assert.equal(offlineParent.store.boardEnabled, true);
  const offlineParentId = offlineParent.store.tasks[0].id;
  const offlineChild = await tasksCli(
    offlineTasksDir,
    'add',
    '--title',
    'Offline Child',
    '--parent',
    offlineParentId,
    '--json',
  );
  assert.equal(offlineChild.store.tasks[1].fields.parentId, offlineParentId);
  assert.equal(offlineChild.store.tasks[1].fields.column, 'doing');
  const offlineToggled = await tasksCli(offlineTasksDir, 'toggle', offlineParentId, '--json');
  assert.equal(offlineToggled.store.tasks[0].fields.completed, true);
  const offlineUncompleted = await tasksCli(offlineTasksDir, 'toggle', offlineParentId, '--json');
  assert.equal(offlineUncompleted.store.tasks[0].fields.completed, false);
  assert.equal(offlineUncompleted.store.tasks[0].archived, false);
  const offlineCollapsed = await tasksCli(
    offlineTasksDir,
    'collapse',
    '--target',
    'task',
    '--id',
    offlineParentId,
    '--json',
  );
  assert.deepEqual(offlineCollapsed.store.collapsedTasks, [offlineParentId]);
  // Catalog transport is checked with synthetic responses, never real BDK profiles or a model API.
  const requests = [];
  const handoverPath = '/switch/' + 'a'.repeat(32);
  let phase = 'done';
  let invalidRoute = false;
  const catalogServer = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push({
      path: req.url,
      method: req.method,
      authorized: req.headers.authorization === 'Bearer fixture-catalog-token',
      body: chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null,
    });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    const local = 'http://127.0.0.1:' + catalogServer.address().port;
    if (req.url === '/api/settings') return res.end(JSON.stringify({ configurationRevision: 8 }));
    if (req.url === '/api/settings/test') await new Promise((resolve) => setTimeout(resolve, 2100));
    if (req.url === '/api/app-mode' && req.method === 'GET')
      return res.end(JSON.stringify({ revision: 4 }));
    if (req.url === '/api/app-update/check')
      return res.end(
        JSON.stringify({
          revision: 4,
          currentVersion: '1.0.0',
          hasUpdate: true,
          canInstall: true,
          release: { version: '1.0.1', asset: { sha256: 'fixture' } },
        }),
      );
    if (req.url === '/api/app-mode' || req.url === '/api/app-update')
      return res.end(JSON.stringify({ url: local + (invalidRoute ? '/api/other' : handoverPath) }));
    if (req.url === handoverPath + '/state/start') return res.end(JSON.stringify({ ok: true }));
    if (req.url === handoverPath + '/state')
      return res.end(
        JSON.stringify({
          phase,
          message: 'fixture handover failed',
          url: local + '/#token=private-return',
        }),
      );
    res.end(JSON.stringify({ fixture: true }));
  });
  await new Promise((resolve) => catalogServer.listen(0, '127.0.0.1', resolve));
  try {
    await writeFile(
      join(data, 'runtime.json'),
      JSON.stringify({
        pid: process.pid,
        port: catalogServer.address().port,
        token: 'fixture-catalog-token',
        version: '1.0.0',
        executable: binary,
      }),
    );
    for (const args of [['models'], ['displays'], ['bots'], ['bots', '--refresh']])
      assert.equal((await cli('catalog', ...args)).fixture, true);
    assert.deepEqual(requests, [
      { path: '/api/settings/models', method: 'GET', authorized: true, body: null },
      { path: '/api/surfaces/displays', method: 'GET', authorized: true, body: null },
      {
        path: '/api/features',
        method: 'POST',
        authorized: true,
        body: { op: 'bots-catalog', refresh: false },
      },
      {
        path: '/api/features',
        method: 'POST',
        authorized: true,
        body: { op: 'bots-catalog', refresh: true },
      },
    ]);
    requests.length = 0;
    assert.equal((await cli('action', 'test-model', '--feature', 'terminology')).fixture, true);
    await cli('reminders', 'status');
    await cli('reminders', 'create-list', '--source', 'fixture', '--confirm');
    await cli('action', 'connect', '--endpoint', 'http://127.0.0.1:9', '--target', 'fixture');
    await cli('action', 'disconnect');
    await cli('action', 'refresh-models');
    await cli('action', 'update-status');
    assert.deepEqual(
      requests.map((r) => [r.path, r.body]),
      [
        ['/api/settings', null],
        ['/api/settings/test', { feature: 'terminology', expectedRevision: 8 }],
        ['/api/tasks/command', { op: 'remindersStatus' }],
        ['/api/tasks/command', { op: 'createLists', source: 'fixture', iCloudConfirmed: true }],
        ['/api/connect', { endpoint: 'http://127.0.0.1:9', targetId: 'fixture' }],
        ['/api/disconnect', {}],
        ['/api/model-control/refresh', {}],
        ['/api/app-update', null],
      ],
    );
    assert.ok(requests.every((r) => r.authorized));
    requests.length = 0;
    assert.deepEqual(await cli('action', 'switch-mode', 'release', '--confirm'), {
      started: true,
      phase: 'done',
    });
    assert.deepEqual(requests[1].body, {
      mode: 'release',
      node: null,
      source: null,
      expectedRevision: 4,
    });
    assert.deepEqual(
      requests.slice(2).map((r) => [r.method, r.path, r.authorized]),
      [
        ['POST', handoverPath + '/state/start', false],
        ['GET', handoverPath + '/state', false],
      ],
    );
    requests.length = 0;
    await assert.rejects(
      () => cli('action', 'install-update', '1.0.1', '--sha256', 'mismatch', '--confirm'),
      /版本和摘要/,
    );
    assert.equal(requests.length, 1);
    phase = 'failed';
    await assert.rejects(
      () => cli('action', 'install-update', '1.0.1', '--sha256', 'fixture', '--confirm'),
      (e) => e.stderr.includes('fixture handover failed') && !e.stderr.includes('private-return'),
    );
    assert.deepEqual(requests[2].body, {
      version: '1.0.1',
      currentVersion: '1.0.0',
      expectedRevision: 4,
      sha256: 'fixture',
    });
    invalidRoute = true;
    await assert.rejects(
      () => cli('action', 'switch-mode', 'release', '--confirm'),
      /交接地址无效/,
    );
    assert.equal(requests.at(-1).path, '/api/app-mode');
    const session = {
      controller: fixtureRoot,
      source: fixtureRoot,
      runtime: data,
      supervisorPid: process.pid,
      url: 'http://127.0.0.1:' + catalogServer.address().port,
      token: 'fixture-catalog-token',
    };
    await writeFile(join(dev, 'session.json'), JSON.stringify(session));
    await writeFile(modeFile, JSON.stringify({ mode: 'development', source: fixtureRoot }));
    const devAction = async (...args) =>
      exec(binary, ['--data-dir', data, 'config', 'action', ...args], { env });
    await devAction('dev-sources');
    assert.equal(requests.at(-1).path, '/api/dev/sources');
    assert.equal(requests.at(-1).authorized, true);
    await assert.rejects(() => devAction('switch-dev-source', fixtureRoot), /--confirm/);
    await devAction('switch-dev-source', fixtureRoot, '--confirm');
    assert.deepEqual(requests.at(-1).body, { path: fixtureRoot });
    await writeFile(
      join(dev, 'session.json'),
      JSON.stringify({ ...session, url: 'https://example.invalid' }),
    );
    await assert.rejects(() => devAction('dev-sources'), /本机回环/);
  } finally {
    await new Promise((resolve) => catalogServer.close(resolve));
  }
  await mkdir('target/reports', { recursive: true });
  await writeFile(
    'target/reports/config-cli.json',
    JSON.stringify({ passed: true, scopes: keys, realUserDataAccessed: false }, null, 2),
  );
  console.log(
    'PASS CLI settings/catalog discovery, partial writes, glossary transfer/reset, secrets, revisions and persistence',
  );
} finally {
  await stop();
  await rm(fixtureRoot, { recursive: true, force: true });
}
