// The locked SDK owns credentials, connections, contact locks and reply cursors.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runBot } from './rpc.mjs';
import { readCatalog, hash } from './catalog.mjs';

const sdk = (path) =>
  import(pathToFileURL(join(process.cwd(), 'node_modules/@cursor/bdk/dist', path)));
export async function credentialHash() {
  const { resolveApiKeySync } = await sdk('internal/cursor/credentials.js');
  const key = resolveApiKeySync({})?.apiKey;
  return key ? hash(key) : null;
}

export function accountMatches(catalog, identity) {
  return (
    typeof identity?.authId === 'string' &&
    !!identity.authId &&
    hash(identity.authId) === catalog.account
  );
}

export function authorize(name, catalog, binding, fingerprint) {
  if (
    !binding ||
    !fingerprint ||
    fingerprint !== binding.fingerprint ||
    catalog.account !== binding.account
  )
    throw Error('BDK account changed. Verify the sign-in in Palboo.');
  if (catalog.stale) throw Error('Open Grok Bot and refresh the roster.');
  const matches = catalog.bots.filter((b) => b.name === name);
  if (matches.length !== 1 || !matches[0].available)
    throw Error('Select an existing, uniquely named Bot.');
  return matches[0];
}

export async function guardedTool(action) {
  const original = (await sdk('extensions/cursor-grokbot-agents/tools/' + action + '.js')).default;
  const { defineTool } = await sdk('tools.js');
  return defineTool({
    description: original.description,
    effect: original.effect,
    inputSchema: original.inputSchema,
    async execute(input, ctx) {
      const binding = JSON.parse(readFileSync(join(process.cwd(), 'binding.json'), 'utf8'));
      const fingerprint = await credentialHash();
      const catalog = readCatalog();
      catalog.installationId = binding.installationId;
      catalog.callUnavailable =
        !fingerprint || fingerprint !== binding.fingerprint || binding.account !== catalog.account;
      if (action === 'list')
        return {
          catalog,
          configured: catalog.bots.map(({ name, description }) => ({ name, description })),
        };
      const verify = async () => {
        const current = JSON.parse(readFileSync(join(process.cwd(), 'binding.json'), 'utf8'));
        if (
          current.installationId !== binding.installationId ||
          current.account !== binding.account ||
          current.fingerprint !== binding.fingerprint
        )
          throw Error('BDK binding changed.');
        const bot = authorize(input.agent, readCatalog(), current, await credentialHash());
        if (bot.hidden) throw Error('Select a visible Bot.');
        return bot;
      };
      return runBot(sdk, binding, verify, action, input, ctx);
    },
  });
}
