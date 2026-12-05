// The locked SDK owns credentials, connections, contact locks and reply cursors.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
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
  const list = (await sdk('extensions/cursor-grokbot-agents/tools/list.js')).default;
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
      const bot = authorize(input.agent, catalog, binding, fingerprint);
      if (action !== 'ask') {
        const { contacted } = await list.execute({}, ctx);
        const matches = contacted.filter((c) => c.name.toLowerCase() === bot.name.toLowerCase());
        if (matches.length !== 1 || matches[0].sessionId !== bot.id)
          throw Error('The Bot contact has changed.');
        const current = authorize(input.agent, readCatalog(), binding, await credentialHash());
        if (current.id !== bot.id) throw Error('The Bot identity has changed.');
      }
      return original.execute(input, ctx);
    },
  });
}
