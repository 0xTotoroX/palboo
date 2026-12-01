/* [INPUT]: A local Playwright BrowserServer whose Chromium bound a loopback port.
 * [OUTPUT]: That Chromium's bound port and browser CDP endpoint from its own temporary profile.
 * [POS]: Shared by e2e, features-e2e and model-control-e2e. [PROTOCOL]: See tests/AGENTS.md. */
import { readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

export const fixtureDebugArgs = [
  '--remote-debugging-address=127.0.0.1',
  '--remote-debugging-port=0',
];

export function fixtureDebugEndpoint(browserServer) {
  const args = browserServer.process().spawnargs;
  const profiles = args.filter((arg) => arg.startsWith('--user-data-dir='));
  const profile = profiles[0]?.slice('--user-data-dir='.length);
  if (profiles.length !== 1 || !isAbsolute(profile) || !args.includes('--remote-debugging-port=0'))
    throw Error('Missing isolated Chromium debug profile');
  const receipt = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8');
  const match = /^(\d+)\r?\n(\/devtools\/browser\/[\w-]+)\s*$/.exec(receipt);
  const port = Number(match?.[1]);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw Error('Invalid Chromium debug port');
  return { port, browserSocket: `ws://127.0.0.1:${port}${match[2]}` };
}

export function fixtureDebugPort(browserServer) {
  return fixtureDebugEndpoint(browserServer).port;
}
