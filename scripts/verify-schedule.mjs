/* [INPUT]: Gate commands, prerequisites, exclusive resources and a concurrency limit.
 * [OUTPUT]: Exactly one terminal result per gate, including blocked dependencies and process failures.
 * [POS]: Full verification scheduler. [PROTOCOL]: Keep scripts/AGENTS.md in sync. */
import { spawn } from 'node:child_process';

// These names are stable report keys. Dependencies describe the files a command consumes.
export function verificationPlan(native) {
  const gates = [];
  const add = (id, command, args, needs = [], resource) =>
    gates.push({ id, command, args, needs, resource });
  const node = (id, file, needs, resource) =>
    add(id, process.execPath, ['tests/' + file + '.mjs'], needs, resource);
  const build = (profile, needs) =>
    add(profile, process.execPath, ['scripts/verify-artifacts.mjs', profile], needs, 'cargo');
  add('web', process.execPath, ['scripts/verify-artifacts.mjs', 'web']);
  node('workbench', 'workbench');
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
  node('model-host', 'model-control-host');
  build('debug', ['web']);
  build('release', ['web']);
  add('node', 'npm', ['run', 'test:node'], ['debug']);
  node('features', 'features-e2e', ['debug']);
  node('feature-views', 'feature-views', ['debug']);
  node('e2e', 'e2e', ['release']);
  node('lifecycle', 'lifecycle-test', ['release']);
  node('model', 'model-control-e2e', ['release']);
  node('board', 'board', ['release']);
  node('config', 'config-cli', ['release']);
  node('backup', 'backup-e2e', ['release']);
  node('git', 'chat-git-route', ['release']);
  node('library', 'web-library', ['release']);
  add('clippy', 'cargo', ['clippy', '--locked', '--', '-D', 'warnings'], ['web'], 'cargo');
  add('rust-tests', 'cargo', ['test', '--locked'], ['web'], 'cargo');
  if (native !== 'not-run')
    add(
      'native',
      process.execPath,
      ['tests/native-check.mjs', ...(native === 'appearance' ? ['--appearance-only'] : [])],
      ['release'],
      'exclusive',
    );
  return gates;
}

export async function runPlan(plan, { limit, execute, changed = () => {}, signal }) {
  if (!Number.isInteger(limit) || limit < 1) throw Error('Invalid verification concurrency');
  const states = new Map(
    plan.map(({ id, command, args }) => [
      id,
      {
        id,
        name: [command === process.execPath ? 'node' : command, ...(args || [])].join(' '),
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
        dependencies.some((s) => !s.passed) ||
        resources.has('exclusive') ||
        (gate.resource === 'exclusive' && active.size) ||
        (gate.resource && resources.has(gate.resource))
      )
        continue;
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
  { command, args },
  { cwd, env, stdio = 'inherit', signal, timeoutMs = 15 * 60_000 },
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
