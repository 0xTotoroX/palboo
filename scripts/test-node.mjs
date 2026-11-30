/* [INPUT]: Discovered Node test files and verified web assets. app-mode also consumes the debug CLI.
 * [OUTPUT]: All Node tests standalone, or two exhaustive, disjoint groups for full verification.
 * [POS]: npm run test:node and verify scheduler. [PROTOCOL]: Keep scripts/AGENTS.md in sync. */
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isolatedEnvironment, prepareWebBuild } from './verify-artifacts.mjs';

const root = resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const group = ['--web-tests', '--debug-tests'].includes(args[0]) ? args.shift() : null;
const files = readdirSync(join(root, 'tests'))
  .filter((name) => {
    if (!name.endsWith('.test.mjs')) return false;
    if (!group) return true;
    return (name === 'app-mode.test.mjs') === (group === '--debug-tests');
  })
  .sort();
if (!files.length) throw Error('No matching Node test files');
prepareWebBuild();
// Node silently skips a nested --test run when the parent test runner marker leaks.
const env = { ...isolatedEnvironment(), PALBOO_TEST_WEB_DIR: join(root, 'target/web') };
delete env.NODE_TEST_CONTEXT;
execFileSync(
  process.execPath,
  ['--test', '--test-concurrency=4', ...args, ...files.map((f) => 'tests/' + f)],
  {
    cwd: root,
    env,
    stdio: 'inherit',
  },
);
