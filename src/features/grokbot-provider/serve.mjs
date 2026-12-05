// The Palboo parent holds the write end of stdin. EOF also covers a crashed parent.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readCatalog } from './catalog.mjs';
import { credentialHash } from './guard.mjs';

process.stdin.once('end', () => process.exit(0));
process.stdin.resume();
const binding = JSON.parse(readFileSync('binding.json', 'utf8'));
const roster = readCatalog();
if (
  roster.stale ||
  binding.account !== roster.account ||
  binding.fingerprint !== (await credentialHash())
)
  process.exit(1);
const cli = join(process.cwd(), 'node_modules/@cursor/bdk/dist/bin/agent-serve.js');
process.argv = [
  process.execPath,
  cli,
  'serve',
  '--mode',
  'single',
  '--dev',
  '--host',
  '127.0.0.1',
  '--port',
  process.env.PALBOO_BDK_PORT,
  '--state-root',
  join(process.cwd(), 'state', roster.account),
  '--no-docs',
  '--no-playground',
];
await import(cli);
