// Runs only in a private staged/installed project. Output consists of setup state codes.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { readCatalog } from './catalog.mjs';
import { accountMatches, credentialHash } from './guard.mjs';

const cli = join(process.cwd(), 'node_modules/@cursor/bdk/dist/bin/agent-serve.js');
function run(file, args, timeout, capture = false) {
  return spawnSync(process.execPath, [file, ...args], {
    stdio: ['ignore', capture ? 'pipe' : 'ignore', 'ignore'],
    encoding: 'utf8',
    timeout,
    maxBuffer: 65536,
  });
}

export async function prepare(action) {
  if (action === 'install') {
    const npm = join(dirname(process.execPath), 'npm');
    if (run(npm, ['--version'], 10000).status !== 0) return 'nodeRequired';
    if (
      run(
        npm,
        [
          'ci',
          '--ignore-scripts',
          '--omit=dev',
          '--no-audit',
          '--no-fund',
          '--registry=https://registry.npmjs.org',
          '--fetch-retries=1',
          '--fetch-timeout=30000',
          '--userconfig=/dev/null',
        ],
        300000,
      ).status !== 0
    )
      return 'upstreamUnavailable';
    if (run(cli, ['validate'], 30000).status !== 0) return 'upstreamIncompatible';
    writeFileSync('palboo-provider.json', JSON.stringify({ version: 1, id: randomUUID() }), {
      mode: 0o600,
      flag: 'wx',
    });
    return 'loginRequired';
  }
  if (
    action === 'login' &&
    run(cli, ['login', '--key-name', 'Palboo Grok Bot'], 240000).status !== 0
  )
    return 'loginFailed';
  const fingerprint = await credentialHash();
  if (!fingerprint) return 'loginRequired';
  const who = run(cli, ['whoami', '--json'], 25000, true);
  if (who.status !== 0) return 'identityUnavailable';
  let catalog;
  try {
    catalog = readCatalog();
  } catch {
    return 'rosterRequired';
  }
  if (catalog.stale) return 'rosterRequired';
  if (!accountMatches(catalog, JSON.parse(who.stdout)) || fingerprint !== (await credentialHash()))
    return 'accountMismatch';
  if (action !== 'connect') return 'canConnect';
  const { id: installationId } = JSON.parse(readFileSync('palboo-provider.json', 'utf8'));
  const path = 'binding.' + randomUUID();
  writeFileSync(path, JSON.stringify({ account: catalog.account, fingerprint, installationId }), {
    mode: 0o600,
    flag: 'wx',
  });
  renameSync(path, 'binding.json');
  return 'canConnect';
}

if (process.argv[1] === import.meta.filename) {
  const [major, minor] = process.versions.node.split('.').map(Number);
  try {
    console.log(
      major < 22 || (major === 22 && minor < 16) ? 'nodeRequired' : await prepare(process.argv[2]),
    );
  } catch {
    console.log('setupFailed');
  }
}
