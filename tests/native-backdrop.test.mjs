/*
 * [INPUT]: 实际窗口 boot 脚本与暂停动画帧的合成浏览器环境。
 * [OUTPUT]: 不依赖动画帧的原生外观通知、正文变更不测量背景、同批几何合并及重叠尺寸请求不丢失的回归；隔离枚举两个原生验收入口的截图参数和失败顺序。
 * [POS]: 原生 IPC 时序契约，不截图或连接真实宿主。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { Script, runInNewContext } from 'node:vm';

test('native backdrop updates even while animation frames are suspended', () => {
  const messages = [],
    frames = [],
    microtasks = [];
  let measurements = 0;
  let changed;
  const state = {
    runtimeActive: true,
    open: true,
    material: 'native-glass',
    liquidVariant: 'regular',
    theme: 'light',
    glass: {
      getBoundingClientRect: () => {
        measurements += 1;
        return { x: 12, y: 12, width: 404, height: 420 };
      },
      getAnimations: () => [{ playState: 'running' }],
    },
  };
  const window = {
    __companionNativeBackdrop: true,
    __companionFloatingPanel: { state },
    ipc: { postMessage: (raw) => messages.push(JSON.parse(raw)) },
    addEventListener() {},
  };
  const environment = {
    window,
    matchMedia: () => ({ matches: false }),
    URLSearchParams,
    AbortSignal,
    console,
    location: { hash: '#token=fixture&lease=fixture' },
    history: { replaceState() {} },
    sessionStorage: { getItem: () => null, setItem() {} },
    document: { documentElement: { dataset: {} }, body: {}, getElementById: () => null },
    MutationObserver: class {
      constructor(callback) {
        changed = callback;
      }
      observe() {}
    },
    getComputedStyle: () => ({ borderTopLeftRadius: '25px' }),
    requestAnimationFrame: (callback) => {
      frames.push(callback);
      return frames.length;
    },
    queueMicrotask: (callback) => microtasks.push(callback),
    setTimeout: () => 1,
    clearTimeout() {},
    fetch: () => new Promise(() => {}),
  };
  runInNewContext(
    readFileSync(new URL('../ui/surfaces/desktop/legacy/boot.js', import.meta.url), 'utf8'),
    environment,
  );
  const notify = () => {
    changed([{ type: 'attributes', target: state.glass }]);
    microtasks.shift()?.();
  };
  assert.equal(messages.at(-1)?.material, 'native-glass');
  assert.equal(messages.at(-1)?.theme, 'light', 'backdrop must inherit Codex appearance');
  assert.equal(messages.at(-1)?.open, true);
  state.open = false;
  notify();
  assert.equal(messages.at(-1)?.open, false, 'collapse reaches AppKit without geometry or a frame');
  state.open = true;
  notify();
  assert.equal(messages.at(-1)?.open, true, 'expand restores Regular without a frame');
  state.liquidVariant = 'clear';
  notify();
  assert.equal(
    messages.at(-1)?.liquidVariant,
    'clear',
    'expanded Clear reaches AppKit without waiting for animation frames',
  );
  state.liquidVariant = 'regular';
  notify();
  assert.equal(messages.at(-1)?.liquidVariant, 'regular');
  state.theme = 'dark';
  notify();
  assert.equal(messages.at(-1)?.theme, 'dark');
  state.material = 'frosted';
  notify();
  assert.equal(
    messages.at(-1)?.material,
    'frosted',
    'Frosted selection reaches AppKit without a frame',
  );
  assert.equal('glassStyle' in messages.at(-1), false);
  state.material = 'matte';
  notify();
  assert.equal(messages.at(-1)?.material, 'matte');
  const count = messages.length;
  notify();
  notify();
  assert.equal(messages.length, count, 'unchanged geometry should not send repeated IPC');
  assert.equal(frames.length, 1, 'only animation geometry needs one pending frame');
  const beforeMeasurements = measurements;
  changed([{ type: 'attributes', target: {} }]);
  assert.equal(microtasks.length, 0, 'content mutations do not measure the backdrop');
  for (let i = 0; i < 5; i++) changed([{ type: 'attributes', target: state.glass }]);
  assert.equal(microtasks.length, 1, 'geometry changes in one turn are coalesced');
  microtasks.shift()();
  assert.equal(measurements, beforeMeasurements + 1);
  assert.equal(messages.length, count, 'coalescing does not resend unchanged geometry');
  assert.equal(window.__companionPopout.toggleTheme, undefined);
  assert.equal(
    messages.some((message) => message.kind === 'system-theme'),
    false,
  );
});

test('popout size stays expanded and retains the latest resize request', async () => {
  const { build } = await import('esbuild');
  const result = await build({
    stdin: {
      contents: `export { sizeNativePanel } from './ui/surfaces/desktop/legacy/transport.js'; export { shellState } from './ui/codex/runtime/state.js';`,
      resolveDir: process.cwd(),
    },
    bundle: true,
    write: false,
    format: 'iife',
    globalName: 'subject',
  });
  const requests = [];
  let acknowledge;
  const window = {
    __companionPopout: {
      size: (...size) => {
        requests.push(size);
        return new Promise((resolve) => {
          acknowledge = resolve;
        });
      },
    },
  };
  const context = { window };
  runInNewContext(result.outputFiles[0].text, context);
  const { shellState, sizeNativePanel } = context.subject;
  Object.assign(shellState, { width: 404, height: 420, activeTab: 'next' });
  const collapsed = sizeNativePanel(false);
  const expanded = sizeNativePanel(true);
  acknowledge();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(requests, [
    [428, 464],
    [428, 464],
  ]);
  assert.equal(shellState.nativeSizeChanging, true);
  acknowledge();
  await Promise.all([collapsed, expanded]);
  assert.equal(shellState.nativeSizeChanging, false);
});

test('material migration preserves the old glass choice and new choices remain authoritative', async () => {
  const { build } = await import('esbuild');
  const result = await build({
    stdin: {
      contents: `export { readMaterial } from './ui/surfaces/embedded/shell/panel-appearance.js';`,
      resolveDir: process.cwd(),
    },
    bundle: true,
    write: false,
    format: 'iife',
    globalName: 'subject',
  });
  for (const [style, expected] of [
    ['regular', 'frosted'],
    ['clear', 'native-glass'],
  ]) {
    const values = new Map([
      ['companion-stepwise-material-v3', 'native-glass'],
      ['companion-glass-style', style],
    ]);
    const context = {
      window: {},
      localStorage: {
        getItem: (key) => values.get(key) ?? null,
        setItem: (key, value) => values.set(key, value),
        removeItem: (key) => values.delete(key),
      },
    };
    runInNewContext(result.outputFiles[0].text, context);
    assert.equal(context.subject.readMaterial(), expected);
    assert.equal(values.has('companion-glass-style'), false);
    values.set('companion-stepwise-material-v4', 'matte');
    assert.equal(context.subject.readMaterial(), 'matte');
  }
});

function nativeCaptureFixture(file, source) {
  const native = file === 'native-check';
  // Run only the entry points' option declarations and capture code. Their setup code
  // would compile probes and create windows even in geometry-only mode.
  const options =
    /^(?:const|let) (?:screenshots|featuresOnly|headerOnly|workbenchOnly|genieOnly|fallbackOnly|motionOnly|appearanceOnly)\s*=[^;]+;/gm;
  const capture = source.match(/^(?:async )?function capture\(name\) \{[\s\S]*?^\}/m)[0];
  assert.doesNotMatch(
    source.replace(capture, ''),
    /['"]screencapture['"]/,
    'capture must own every screen capture command',
  );
  const program = [...(source.match(options) || []), capture];
  // A synchronous failure must leave the real pixel loop through its outer handler,
  // including when the shadow shot fails before the main shot for that sample.
  if (native) {
    const sample = source.slice(
      source.indexOf('if (appearanceOnly) {'),
      source.indexOf('for (const r of results)'),
    );
    const failure = source.slice(
      source.lastIndexOf('} catch (e) {'),
      source.lastIndexOf('} finally {') + 1,
    );
    program.push(`(async () => { try { ${sample} } ${failure} })()`);
  } else {
    program.push('(async () => { for (const name of names) await capture(name); })()');
  }
  const script = new Script(program.join('\n'), { filename: file + '-capture.vm.js' });
  return async function run(args, failAt = Infinity) {
    const attempts = [],
      events = [],
      report = { screenshots: [] };
    const process = {
      argv: ['node', 'fixture.mjs', ...args],
      env: { PALBOO_TEST_SCREENSHOTS: '1' },
    };
    const lookup = () => {
      events.push('lookup');
      return { kCGWindowNumber: 17, kCGWindowBounds: { X: 1, Y: 2, Width: 100, Height: 80 } };
    };
    function command(tool, args) {
      assert.equal(tool, 'screencapture');
      assert.equal(args[0], '-x');
      if (!native) assert.deepEqual(Array.from(args.slice(1, 3)), ['-l', '17']);
      else assert.match(args[1], /^-R/);
      const file = args.at(-1);
      attempts.push(file);
      events.push('capture');
      if (attempts.length === failAt) throw Error('fixture refused capture');
    }
    await script.runInNewContext({
      process,
      report,
      names: ['expanded', 'left-compact', 'top-compact'],
      output: '/out',
      dir: '/fixture',
      helper: 'fixture-probe',
      windowInfo: lookup,
      windows: () => [lookup()],
      join: (...parts) => parts.join('/'),
      execFileSync(tool, args) {
        if (tool !== 'fixture-probe') return command(tool, args);
        assert.equal(args[0], 'sample');
        events.push('sample');
        return '[0,0,0]';
      },
      execFile(tool, args, done) {
        try {
          command(tool, args);
        } catch (error) {
          done(error);
          return;
        }
        done(null);
      },
      state: { snapshot: {} },
      telemetry: {},
      commands: [],
      requests: [],
      events: [],
      motionSamples: [],
      pointerDrags: [],
      waitFor() {},
      delay() {},
      rmSync() {},
      writeFileSync() {},
      console: { log() {}, error() {} },
      artifact: {},
      backgroundCheck: {},
      themeChecks: [],
      materialChecks: [],
      geometryChecks: [],
      log: '',
    });
    return { attempts, events, screenshots: report.screenshots, exitCode: process.exitCode };
  };
}

test('native capture requires the exact screenshot flag and stops at the first failed command', async () => {
  for (const file of ['native-check', 'edge-native']) {
    const run = nativeCaptureFixture(
      file,
      readFileSync(new URL(`./${file}.mjs`, import.meta.url), 'utf8'),
    );
    const native = file === 'native-check';
    if (native) {
      for (const mode of [
        '--appearance-only',
        '--features-only',
        '--header-only',
        '--workbench-only',
        '--motion-only',
        '--genie-only',
        '--fallback-only',
      ]) {
        const off = await run([mode, '--screenshots']);
        assert.deepEqual(off.events, [], mode);
        assert.equal(off.exitCode, undefined);
      }
    }
    const full = await run(['--screenshots']);
    assert.equal(full.attempts.length, native ? 23 : 3);
    assert.equal(full.exitCode, undefined);
    if (!native) assert.deepEqual(full.screenshots, full.attempts);
    for (const flags of [
      [],
      ['--screenshot'],
      ['--screenshots=false'],
      ['--screenshots=1'],
      ['--no-input'],
    ]) {
      const off = await run(flags);
      assert.deepEqual(
        off.events,
        [],
        'no capture-related window lookup, command or pixel sampling without explicit opt-in',
      );
      assert.equal(off.exitCode, undefined);
    }
    assert.deepEqual((await run(['--no-input', '--screenshots'])).attempts, full.attempts);
    for (let failed = 1; failed <= full.attempts.length; failed++) {
      const result = await run(['--screenshots'], failed);
      assert.deepEqual(result.attempts, full.attempts.slice(0, failed));
      assert.equal(
        result.events.at(-1),
        'capture',
        'a failure prevents subsequent lookup or sampling',
      );
      if (native) assert.equal(result.exitCode, 1);
      else {
        assert.equal(result.exitCode, undefined);
        assert.deepEqual(result.screenshots.slice(0, -1), full.attempts.slice(0, failed - 1));
        assert.equal(result.screenshots.length, failed);
        assert.equal('/out/' + result.screenshots.at(-1).name + '.png', full.attempts[failed - 1]);
        assert.equal(result.screenshots.at(-1).unavailable, 'fixture refused capture');
      }
    }
  }
});
