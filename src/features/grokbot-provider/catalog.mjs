// Read only the active account and its saved roster/sidebar. No login files or transcripts.
import { readFileSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { homedir } from 'node:os';

export const hash = (value) => createHash('sha256').update(value).digest('hex');
function encodeBase32(bytes) {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  let bits = 0,
    value = 0,
    out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += alphabet[(value >>> bits) & 31];
    }
  }
  if (bits) out += alphabet[(value << (5 - bits)) & 31];
  return out;
}
export function cacheFile(key) {
  return encodeBase32(Buffer.from(key, 'utf8')) + '.blob';
}
export function kblobCacheFile(key) {
  return encodeBase32(createHash('sha256').update(key, 'utf8').digest()) + '.kblob';
}
export function parseKblob(raw, expectedKey) {
  const newline = raw.indexOf('\n');
  if (newline === -1) throw Error('roster');
  let storedKey;
  try {
    storedKey = JSON.parse(raw.slice(0, newline));
  } catch {
    throw Error('roster');
  }
  if (typeof storedKey !== 'string' || storedKey !== expectedKey) throw Error('roster');
  let body;
  try {
    body = JSON.parse(raw.slice(newline + 1));
  } catch {
    throw Error('roster');
  }
  if (!body || typeof body !== 'object') throw Error('roster');
  return body;
}

function running() {
  try {
    execFileSync('/usr/bin/pgrep', ['-x', 'Grok Bot'], { timeout: 1000, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function sidebar(bots, refs, layout) {
  const strings = (v) => Array.isArray(v) && v.every((id) => typeof id === 'string');
  if (
    refs?.hasJoinedCachedPins !== true ||
    !strings(refs.pinnedAgentIds) ||
    !Array.isArray(layout?.sections)
  )
    throw Error('sidebar');
  const visible = bots.filter((b) => !b.hidden).map((b) => b.id);
  const pins = [...new Set(refs.pinnedAgentIds)].filter((id) => visible.includes(id));
  const groups = pins.length ? [{ id: 'pinned', kind: 'pinned', name: '置顶', botIds: pins }] : [];
  const sections = new Map(),
    membership = new Map();
  for (const s of layout.sections) {
    if (
      !s?.id ||
      typeof s.id !== 'string' ||
      typeof s.name !== 'string' ||
      !strings(s.agentIds) ||
      sections.has(s.id)
    )
      throw Error('sidebar');
    sections.set(s.id, s.name);
    if (s.id !== '__agents__')
      for (const id of s.agentIds) if (!membership.has(id)) membership.set(id, s.id);
  }
  if (!sections.has('__agents__')) sections.set('__agents__', '');
  for (const [id, title] of sections) {
    const unassigned = id === '__agents__';
    const botIds = visible.filter(
      (bot) => !pins.includes(bot) && (membership.get(bot) ?? '__agents__') === id,
    );
    if (botIds.length || !unassigned)
      groups.push({
        id: 'section:' + id,
        kind: unassigned ? 'unassigned' : 'section',
        name: unassigned ? (sections.size > 1 ? '未分组' : '') : title,
        botIds,
      });
  }
  return { version: 1, groups };
}

export function readCatalog({
  root = join(homedir(), 'Library/Application Support/Grok Bot/sand-client-persistence'),
  active = running(),
  now = Date.now(),
} = {}) {
  const stamps = new Map();
  const absentKblobs = new Set();
  const stamp = (s) => [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join('/');
  const statIfExists = (path) => {
    try {
      return statSync(path, { bigint: true });
    } catch (error) {
      if (error?.code === 'ENOENT') return null;
      throw error;
    }
  };
  function read(key, version) {
    const kblobPath = join(root, kblobCacheFile(key));
    let path = kblobPath;
    let isKblob = true;
    let stat = statIfExists(kblobPath);
    if (!stat) {
      isKblob = false;
      path = join(root, cacheFile(key));
      stat = statSync(path, { bigint: true });
    }
    if (!stat.isFile() || stat.size > 2_000_000n) throw Error('roster');
    stamps.set(path, stamp(stat));
    const raw = readFileSync(path, 'utf8');
    const body = isKblob ? parseKblob(raw, key) : JSON.parse(raw);
    if (!isKblob) absentKblobs.add(kblobPath);
    if (!body || typeof body !== 'object' || body.schemaVersion !== version) throw Error('roster');
    return { value: body.value, modified: Number(stat.mtimeMs) };
  }
  const slot = read('sand.client.slice.client-meta.account-slot', 1).value;
  if (!slot || typeof slot !== 'string') throw Error('roster');
  const prefix = 'sand.client.slice.account.' + encodeURIComponent(slot) + '.';
  const roster = read(prefix + 'roster.last-roster', 4);
  if (!Array.isArray(roster.value?.rows)) throw Error('roster');
  const ids = new Set(),
    names = new Map();
  const bots = roster.value.rows
    .filter((r) => !r.isGroup && r.harness === 'temporal')
    .map((r) => {
      if (
        typeof r.id !== 'string' ||
        !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(r.id) ||
        ids.has(r.id) ||
        typeof r.name !== 'string' ||
        !r.name.trim() ||
        r.name.length > 255
      )
        throw Error('roster');
      ids.add(r.id);
      const key = r.name.trim().toLowerCase();
      names.set(key, (names.get(key) ?? 0) + 1);
      const preview = r.lastEntry?.sessionPreview?.text ?? r.lastEntry?.text;
      return {
        id: r.id,
        name: r.name,
        available: false,
        hidden:
          r.isHiddenFromSidebar === true &&
          !(r.viewerIsOwner === false && r.isTeamDefault === true),
        description: typeof r.description === 'string' ? r.description.slice(0, 4000) : '',
        preview: typeof preview === 'string' ? preview.slice(0, 240) : '',
        ...(typeof r.avatarShape === 'string' && typeof r.avatarColor === 'string'
          ? {
              avatar: {
                shape: r.avatarShape,
                color: r.avatarColor,
                photoAvailable: !!r.avatarPhoto,
              },
            }
          : {}),
      };
    });
  for (const b of bots)
    b.available = b.name.trim() === b.name && names.get(b.name.toLowerCase()) === 1;
  let layout;
  try {
    layout = {
      sidebar: sidebar(
        bots,
        read(prefix + 'ui-agent-refs', 1).value,
        read(prefix + 'sidebar.last-sections', 1).value,
      ),
    };
  } catch {
    layout = { sidebarError: '无法读取 Grok Bot 已保存的侧栏，请打开应用同步或更新接入。' };
  }
  for (const [path, before] of stamps) {
    const current = statIfExists(path);
    if (!current || stamp(current) !== before) throw Error('roster changed');
  }
  for (const path of absentKblobs) {
    if (statIfExists(path)) throw Error('roster changed');
  }
  const account = hash(slot);
  return {
    version: 1,
    account,
    revision: hash(
      JSON.stringify([
        account,
        bots.map(({ id, name }) => [id, name]).sort((a, b) => a[0].localeCompare(b[0])),
      ]),
    ),
    stale: !active || now - roster.modified > 86400000 || roster.modified > now + 60000,
    bots,
    ...layout,
  };
}
