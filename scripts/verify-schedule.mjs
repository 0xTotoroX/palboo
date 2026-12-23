/* [INPUT]: Gate commands, prerequisites, exclusive resources and CPU/memory budgets.
 * [OUTPUT]: Exactly one terminal result per gate, including blocked dependencies and process failures.
 * [POS]: Full verification scheduler. [PROTOCOL]: Keep scripts/AGENTS.md in sync. */
import { spawn } from 'node:child_process';
import { availableParallelism, totalmem } from 'node:os';

// Browser slots bound actual browser concurrency independently of the gate process limit.
// Chromium renderers and compiler threads also need room outside these slots.
export function verificationBudget(cpus = availableParallelism(), bytes = totalmem()) {
  const browserSlots = Math.max(
    1,
    Math.min(6, Math.floor(cpus / 2), Math.floor(bytes / (4 * 1024 ** 3))),
  );
  return {
    limit: Math.min(4, browserSlots),
    browserSlots,
    compilerJobs: Math.max(1, Math.min(4, cpus)),
  };
}

// Full-gate limits apply to children, including Cargo called by a Node build wrapper.
export function gateEnvironment(gate, budget, env) {
  const base = { ...env };
  for (const key of ['CARGO_BUILD_JOBS', 'RUST_TEST_THREADS']) {
    let requested = Number(base[key]);
    if (key === 'CARGO_BUILD_JOBS' && Number.isInteger(requested) && requested < 0)
      requested = Math.max(1, availableParallelism() + requested);
    base[key] = String(
      requested > 0 ? Math.min(requested, budget.compilerJobs) : budget.compilerJobs,
    );
  }
  if (gate.id === 'workbench') base.PALBOO_WORKBENCH_WORKERS = String(gate.browserSlots);
  if (gate.id === 'node') base.PALBOO_NODE_WORKERS = String(gate.browserSlots);
  if (gate.id === 'node-debug' || gate.id === 'node-cpu') base.PALBOO_NODE_WORKERS = '1';
  return base;
}

export const verificationScopes = ['all', 'linux-static', 'macos'];
const linuxStaticGates = new Set([
  'format',
  'audit',
  'python',
  'web',
  'feature-views',
  'model-host',
]);
const macosGates = new Set([
  'rustfmt',
  'web',
  'release',
  'debug',
  'clippy',
  'rust-tests',
  'node-cpu',
  'node-debug',
  'e2e',
  'features',
  'lifecycle',
  'model',
  'board',
  'config',
  'backup',
  'git',
  'library',
]);

// These names are stable report keys. Dependencies describe the files a command consumes.
export function verificationPlan(native, { browserSlots } = verificationBudget(), scope = 'all') {
  if (!verificationScopes.includes(scope)) throw Error('Invalid verification scope: ' + scope);
  const gates = [];
  const add = (id, command, args, needs = [], resource, slots = 0, timeoutMs) =>
    gates.push({ id, command, args, needs, resource, browserSlots: slots, timeoutMs });
  const node = (id, file, needs, resource, slots = 1) =>
    add(id, process.execPath, ['tests/' + file + '.mjs'], needs, resource, slots);
  const build = (profile, needs) =>
    add(profile, process.execPath, ['scripts/verify-artifacts.mjs', profile], needs, 'cargo');
  // Start long compiler and browser chains as soon as their real inputs exist.
  add('web', process.execPath, ['scripts/verify-artifacts.mjs', 'web']);
  // On the measured four-slot layout, leave one slot for the release-dependent browser checks.
  const workbenchSlots = browserSlots === 4 ? 3 : browserSlots;
  node('workbench', 'workbench', [], undefined, workbenchSlots);
  build('release', ['web']);
  build('debug', ['web']);
  add('clippy', 'cargo', ['clippy', '--locked', '--', '-D', 'warnings'], ['web'], 'cargo');
  // The Rust CDP reconnect regression starts one isolated Chromium through its Node peer.
  add('rust-tests', 'cargo', ['test', '--locked'], ['web'], 'cargo', 1);
  // model-host starts four fixed cases. On smaller machines it runs alone, including CPU jobs.
  node(
    'model-host',
    'model-control-host',
    [],
    browserSlots < 4 ? 'exclusive' : undefined,
    Math.min(4, browserSlots),
  );
  // Only startup-progress in the CPU group can opt into a native test window.
  const cpuResource = process.env.PALBOO_NATIVE_LAUNCHER_TEST === '1' ? 'desktop' : undefined;
  add('node-cpu', process.execPath, ['scripts/test-node.mjs', '--cpu-tests'], [], cpuResource);
  add(
    'node',
    process.execPath,
    ['scripts/test-node.mjs', '--browser-tests'],
    ['web'],
    undefined,
    Math.max(1, Math.min(4, browserSlots - 1)),
    // GitHub's Apple Silicon runner executes this browser suite serially.
    20 * 60_000,
  );
  // app-mode uses a copied debug CLI, isolated Node adapters and loopback HTTP.
  add('node-debug', process.execPath, ['scripts/test-node.mjs', '--debug-tests'], ['debug']);
  if (native !== 'not-run')
    add(
      'native',
      process.execPath,
      ['tests/native-check.mjs', ...(native === 'appearance' ? ['--appearance-only'] : [])],
      ['release'],
      process.env.PALBOO_NATIVE_LAUNCHER_TEST === '1' ? 'exclusive' : 'desktop',
      1,
    );
  // Standard e2e drives the legacy popout in a browser page; native-check owns its own gate.
  node('e2e', 'e2e', ['release']);
  // Headless feature windows and the fixture clipboard stay inside this gate.
  node('features', 'features-e2e', ['debug']);
  // Installs/signs temporary Apps, checks the launcher with --check, starts services with --no-open.
  node('lifecycle', 'lifecycle-test', ['release'], 'desktop', 0);
  add('format', 'npm', ['run', 'format:check']);
  add('rustfmt', 'cargo', ['fmt', '--check']);
  add('audit', 'npm', ['run', 'audit:source']);
  add('python', 'python3', [
    '-B',
    '-m',
    'unittest',
    'discover',
    '-s',
    'tests',
    '-p',
    'test_agent*.py',
  ]);

  node('feature-views', 'feature-views', ['web']);

  node('model', 'model-control-e2e', ['release']);
  node('board', 'board', ['release']);
  node('config', 'config-cli', ['release'], undefined, 0);
  node('backup', 'backup-e2e', ['release'], undefined, 0);
  node('git', 'chat-git-route', ['release']);
  node('library', 'web-library', ['release']);
  if (scope === 'linux-static') return gates.filter((gate) => linuxStaticGates.has(gate.id));
  if (scope === 'macos')
    return gates.filter((gate) => macosGates.has(gate.id) || gate.id === 'native');
  return gates;
}

export async function runPlan(
  plan,
  { limit, browserSlots = Infinity, execute, changed = () => {}, signal },
) {
  if (!Number.isInteger(limit) || limit < 1) throw Error('Invalid verification concurrency');
  if (browserSlots !== Infinity && (!Number.isSafeInteger(browserSlots) || browserSlots < 1))
    throw Error('Invalid browser slot capacity');
  for (const { browserSlots: slots = 0 } of plan) {
    if (!Number.isSafeInteger(slots) || slots < 0 || slots > browserSlots)
      throw Error('Invalid gate browser slot reservation');
  }
  let usedSlots = 0;
  const states = new Map(
    plan.map(({ id, command, args, browserSlots = 0 }) => [
      id,
      {
        id,
        name: [command === process.execPath ? 'node' : command, ...(args || [])].join(' '),
        browserSlots,
        status: 'pending',
        passed: false,
      },
    ]),
  );
  if (states.size !== plan.length || plan.some((gate) => gate.needs?.some((id) => !states.has(id))))
    throw Error('Invalid verification dependencies');
  const snapshot = () => [...states.values()].map((step) => ({ ...step }));
  const active = new Map();
  const resources = new Set();
  changed(snapshot());
  while (true) {
    let blocked = false;
    for (const gate of plan) {
      const step = states.get(gate.id);
      if (step.status !== 'pending') continue;
      const dependencies = (gate.needs || []).map((id) => states.get(id));
      const blockedBy = dependencies
        .filter((s) => ['failed', 'blocked', 'cancelled'].includes(s.status))
        .map((s) => s.id);
      if (signal?.aborted || blockedBy.length) {
        step.status = signal?.aborted ? 'cancelled' : 'blocked';
        blocked = true;
        step.blockedBy = blockedBy;
        changed(snapshot());
        continue;
      }
      if (
        active.size >= limit ||
        usedSlots + (gate.browserSlots ?? 0) > browserSlots ||
        dependencies.some((s) => !s.passed) ||
        resources.has('exclusive') ||
        (gate.resource === 'exclusive' && active.size) ||
        (gate.resource && resources.has(gate.resource))
      )
        continue;
      usedSlots += gate.browserSlots ?? 0;
      step.status = 'running';
      step.startedAt = Date.now();
      if (gate.resource) resources.add(gate.resource);
      changed(snapshot());
      active.set(
        gate.id,
        Promise.resolve()
          .then(() => execute(gate))
          .then(
            (result) => {
              if (result) Object.assign(step, result);
              step.passed = true;
              step.status = 'passed';
            },
            (error) => {
              step.status = signal?.aborted ? 'cancelled' : 'failed';
              step.error = error.message;
              step.exitCode = error.exitCode ?? null;
              step.signal = error.signal ?? null;
            },
          )
          .finally(() => {
            step.durationMs = Date.now() - step.startedAt;
            usedSlots -= gate.browserSlots ?? 0;
            if (gate.resource) resources.delete(gate.resource);
            active.delete(gate.id);
            changed(snapshot());
          }),
      );
    }
    if (active.size) await Promise.race(active.values());
    else if (![...states.values()].some((step) => step.status === 'pending')) return snapshot();
    else if (!blocked) throw Error('Cycle in verification dependencies');
  }
}

// Each suite owns a process group. A timed-out npm/Node wrapper must not leave workers behind.
export function runCommand(
  { command, args, timeoutMs = 15 * 60_000 },
  { cwd, env, stdio = 'inherit', signal },
) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const child = spawn(command, args, { cwd, env, stdio, detached: true });
    let stopped;
    const stop = (reason) => {
      stopped = reason;
      if (child.pid && child.exitCode === null) {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch (error) {
          if (error.code !== 'ESRCH') throw error;
        }
      }
    };
    const abort = () => stop('verification cancelled');
    const timer = setTimeout(() => stop('verification timed out'), timeoutMs);
    signal?.addEventListener('abort', abort, { once: true });
    let spawnError;
    child.once('error', (error) => {
      spawnError = error;
    });
    child.once('close', (exitCode, childSignal) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (!spawnError && !stopped && exitCode === 0) return resolve({ exitCode });
      reject(
        Object.assign(
          new Error(stopped || spawnError?.message || `exit ${childSignal || exitCode}`),
          { exitCode, signal: childSignal },
        ),
      );
    });
  });
}
