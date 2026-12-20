// [INPUT] Pinned BDK login and the locally verified account and Bot.
// [OUTPUT] Guarded GrokBotService send, check and interrupt with existing contact cursors.
// [POS] Palboo provider transport. [PROTOCOL] Keep bot_setup.rs and features/AGENTS.md in sync.
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

const number = (v) => {
  if (!/^(?:-1|\d+)$/.test(String(v))) throw Error('Invalid Grok Bot sequence.');
  return BigInt(v);
};
const service = 'GrokBotService';
const lib = 'extensions/cursor-grokbot-agents/lib/';
let lock;
let shared;

async function connection(sdk, bound) {
  const { CursorBackendClient } = await sdk('internal/cursor/backend-client.js');
  const { cursorBackendUrl, resolveApiKeySync } = await sdk('internal/cursor/credentials.js');
  const apiKey = resolveApiKeySync({})?.apiKey;
  const hash = (v) => createHash('sha256').update(v).digest('hex');
  if (!apiKey || hash(apiKey) !== bound.fingerprint) throw Error('BDK login changed.');
  const backendUrl = cursorBackendUrl();
  if (!shared || shared.fingerprint !== bound.fingerprint || shared.backendUrl !== backendUrl) {
    const client = new CursorBackendClient({ backendUrl, apiKey });
    shared = { fingerprint: bound.fingerprint, backendUrl, client };
  }
  const { client } = shared;
  const me = await client.getMe();
  if (!me.authId || hash(me.authId) !== bound.account) throw Error('BDK account mismatch.');
  return (method, body) => client.serviceRpc(service, method, body, 9000);
}

async function readPage(rpc, agentId, cursor) {
  const rows = new Map();
  let beforeSeq;
  const limit = 40;
  for (;;) {
    const page = await rpc('ListGrokBotTranscriptEntries', {
      agentId,
      sessionId: '',
      limit,
      ...(beforeSeq ? { beforeSeq } : {}),
    });
    const entries = page.entries ?? [];
    if (!Array.isArray(entries)) throw Error('Invalid Grok Bot transcript.');
    let oldest;
    for (const row of entries) {
      const seq = number(row.seq);
      if (oldest === undefined || seq < oldest) oldest = seq;
      if (cursor === null || number(row.updatedSeq ?? row.seq) > number(cursor))
        rows.set(String(seq), row);
    }
    if (cursor === null || entries.length < limit || oldest <= number(cursor)) break;
    if (beforeSeq && number(beforeSeq) <= oldest) throw Error('Grok Bot pagination stalled.');
    beforeSeq = String(oldest);
  }
  const deliveries = [];
  let streaming = false;
  let next = cursor ?? '-1';
  for (const row of [...rows.values()].sort((a, b) => Number(number(a.seq) - number(b.seq)))) {
    const updated = row.updatedSeq ?? row.seq;
    if (row.entryKind === 'send-message' && cursor !== null) {
      const body = JSON.parse(Buffer.from(row.body, 'base64').toString('utf8'));
      if (body.isStreaming) {
        streaming = true;
        break;
      }
      const msg = body.message;
      if (msg?.type === 'text' && typeof msg.content === 'string') deliveries.push(msg.content);
      else if (msg?.type === 'attachment') deliveries.push('[Attachment] ' + (msg.file_name ?? ''));
      else if (msg?.type) deliveries.push('[Grok Bot: ' + msg.type + ']');
    }
    if (number(updated) > number(next)) next = String(updated);
  }
  return { cursor: next, deliveries, streaming };
}

async function activity(rpc, agentId) {
  const { statuses } = await rpc('ListGrokBotAgentStatuses', { agentIds: [agentId] });
  const state = statuses?.find((s) => s.agentId === agentId);
  if (!state) throw Error('Grok Bot status unavailable.');
  const live = state.live ?? {};
  const busy = !!(
    state.isRunning ||
    live.isRunning ||
    live.isComposingMessage ||
    live.isRetrying ||
    live.hasRunningSubagents
  );
  return { busy, awaiting: !!live.awaiting, settlement: live.lastTurnSettlement };
}

async function exchange({ action, input, ctx, rpc, contacts, verify }) {
  const { name, id: agentId } = await verify();
  const { agents } = await rpc('ListGrokBotAgents', {});
  const matches = agents?.filter((b) => b.name === name);
  const row = matches?.[0];
  if (
    matches?.length !== 1 ||
    row.agentId !== agentId ||
    row.kind !== 'GROK_BOT_AGENT_KIND_AGENT' ||
    !/^\d+$/.test(row.id)
  )
    throw Error('Grok Bot identity changed. Refresh the roster.');
  const sessionId = row.id;
  const history = (await contacts.listContacts(ctx)).filter(
    (c) => c.name.toLowerCase() === name.toLowerCase() || c.sessionId === sessionId,
  );
  const previous = history[0];
  if (
    history.length > 1 ||
    (previous && (previous.sessionId !== sessionId || previous.name !== name))
  )
    throw Error('The Bot contact has changed.');
  if (!previous && action !== 'ask') throw Error('No existing Bot contact.');
  const recheck = async () => {
    if ((await verify()).id !== agentId) throw Error('Grok Bot identity changed.');
  };
  const base = { agent: name, sessionId };
  const start = Date.now();
  const until = start + Math.min(input.wait_seconds ?? 30, 30) * 1000;
  const save = (cursor) =>
    contacts.saveContact(ctx, {
      name,
      sessionId,
      cursor,
      firstContactAt: previous?.firstContactAt ?? new Date(start).toISOString(),
      lastContactAt: action === 'ask' ? new Date(start).toISOString() : previous.lastContactAt,
    });
  if (action === 'interrupt') {
    await recheck();
    await rpc('InterruptGrokBotAgentRun', { agentId, reason: 'user_interrupt' });
    return { ...base, interrupted: true };
  }
  let cursor = previous?.cursor ?? null;
  const earlierReplies = [];
  if (action === 'ask') {
    const [before, state] = await Promise.all([
      readPage(rpc, agentId, cursor),
      activity(rpc, agentId),
    ]);
    if (before.streaming || state.busy || state.awaiting)
      throw Error('Bot is busy or awaiting input. Nothing sent.');
    cursor = before.cursor;
    earlierReplies.push(...before.deliveries);
    await recheck();
    const sent = await rpc('SendGrokBotUserMessage', {
      agentId,
      sessionId: '',
      messageId: randomUUID(),
      text: input.message,
      sentAtMs: String(Date.now()),
    });
    if (!sent.dispatched || sent.delivery?.endsWith('REFUSED'))
      throw Error(
        'Grok Bot delivery unconfirmed: ' + (sent.refusal?.reason ?? sent.delivery ?? 'unknown'),
      );
    await save(cursor);
  } else if (action !== 'check') throw Error('Unsupported Grok Bot action.');
  const replies = [];
  let status = 'running';
  let note;
  let idle = 0;
  do {
    let page, state;
    try {
      [page, state] = await Promise.all([readPage(rpc, agentId, cursor), activity(rpc, agentId)]);
    } catch (err) {
      if (action !== 'ask') throw err;
      note = 'Message accepted; read failed. Use check, do not resend.';
      break;
    }
    replies.push(...page.deliveries);
    if (page.streaming || state.busy || cursor !== page.cursor) idle = 0;
    else idle++;
    cursor = page.cursor;
    if (state.awaiting) {
      note = 'Bot awaiting input.';
      break;
    }
    if (idle >= 2 && (action !== 'ask' || replies.length || Date.now() - start >= 6500)) {
      status = 'finished';
      if (state.settlement?.outcome === 'error')
        note = 'Grok Bot turn error: ' + (state.settlement.errorCode ?? 'unknown');
      break;
    }
    if (Date.now() >= until) break;
    await sleep(1500);
  } while (true);
  await recheck();
  await save(cursor);
  return {
    ...base,
    status,
    reply: replies.join('\n\n') || undefined,
    earlierReplies: earlierReplies.length ? earlierReplies : undefined,
    note,
  };
}

export async function runBot(sdk, bound, verify, action, input, ctx) {
  const { KeyedLock } = await sdk(lib + 'lock.js');
  lock ??= new KeyedLock();
  const bot = await verify();
  return lock.run(bot.id, async () => {
    if ((await verify()).id !== bot.id) throw Error('Grok Bot identity changed.');
    const rpc = await connection(sdk, bound);
    const contacts = await sdk(lib + 'contacts.js');
    return exchange({ rpc, contacts, action, input, ctx, verify });
  });
}
