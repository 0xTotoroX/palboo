/* [INPUT]: A verified executable, isolated lifecycle fixture directory and owner pipe.
 * [OUTPUT]: Scoped normal shutdown on successful completion or process-group cancellation.
 * [POS]: Lifecycle test support. [PROTOCOL]: Keep tests/AGENTS.md in sync. */
import { spawn } from 'node:child_process';
import { once } from 'node:events';

export async function armLifecycleCleanup(executable, dataDir, env) {
  // The verification scheduler can kill the whole owner group. Both the fixture
  // service and this cleanup process have their own groups.
  const child = spawn(
    '/bin/sh',
    [
      '-c',
      `if ! IFS= read -r finished && [ -f "$2/service.log" ]; then
        # An interrupted start can still publish its runtime within the CLI startup budget.
        pending=80
        while [ ! -f "$2/runtime.json" ] && [ "$pending" -gt 0 ]; do
          sleep 0.1
          pending=$((pending - 1))
        done
      fi
      attempts=3
      while [ -f "$2/runtime.json" ] && [ "$attempts" -gt 0 ]; do
        "$1" --data-dir "$2" stop || exit $?
        attempts=$((attempts - 1))
      done
      [ ! -f "$2/runtime.json" ]`,
      'lifecycle-cleanup',
      executable,
      dataDir,
    ],
    { detached: true, stdio: ['pipe', 'ignore', 'ignore'], env },
  );
  child.stdin.on('error', () => {});
  await once(child, 'spawn');
  const exited = once(child, 'close');
  return async (completed) => {
    child.stdin.end(completed ? 'done\n' : undefined);
    const [status] = await exited;
    if (status !== 0) throw Error(`Cleanup failed for lifecycle fixture ${dataDir}`);
  };
}
