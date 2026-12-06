/* [INPUT]: App 创建的私有短期事件文件及固定启动阶段。
 * [OUTPUT]: 启动阶段写入和本次 Dev 重开确认的等待时间，无正文、无凭据。
 * [POS]: 启动反馈适配，失败不改变业务，启动器移除文件后停止记录。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import { openSync, closeSync, fstatSync, readFileSync, writeSync, constants } from 'node:fs';
import { isAbsolute } from 'node:path';

const phases = new Set([
  'supervisor',
  'preparing',
  'source',
  'development',
  'tools',
  'checking',
  'web',
  'build',
  'compatibility',
  'confirmation',
  'closing',
  'opening',
  'host',
  'renderer',
  'connecting',
  'workspace',
  'presenting',
]);
function withProgressFile(file, flags, useFile) {
  if (!file || !isAbsolute(file)) return;
  let fd;
  try {
    fd = openSync(file, flags | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.uid !== process.getuid() || stat.mode & 0o077 || stat.size >= 262144)
      return;
    return useFile(fd);
  } catch {
    // 反馈不可用时继续原启动流程，不创建或修复外部文件。
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export function startupPhase(phase, file = process.env.PALBOO_STARTUP_PROGRESS) {
  if (!phases.has(phase)) return;
  withProgressFile(file, constants.O_WRONLY | constants.O_APPEND, (fd) => {
    writeSync(fd, JSON.stringify({ phase, atMs: Date.now(), pid: process.pid }) + '\n');
  });
}

export function restartConfirmationMs(supervisorPid, now, file) {
  if (!supervisorPid) return 0;
  const events = withProgressFile(file, constants.O_RDONLY, (fd) => readFileSync(fd, 'utf8'));
  if (!events) return 0;
  // The App reuses its progress file on retry. Ignore events from earlier supervisors.
  let currentLaunch = false;
  let confirmation;
  for (const line of events.trimEnd().split('\n')) {
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    if (!Number.isSafeInteger(event?.atMs) || event.atMs > now) continue;
    if (event.phase === 'supervisor') {
      currentLaunch = event.pid === supervisorPid;
      confirmation = undefined;
    } else if (currentLaunch) {
      if (!confirmation && event.phase === 'confirmation') confirmation = event;
      // The Rust launcher owns confirmation and closing, while the Dev supervisor owns connecting.
      if (confirmation && event.phase === 'closing' && event.pid === confirmation.pid)
        return Math.max(0, event.atMs - confirmation.atMs);
      if (event.phase === 'connecting' && event.pid === supervisorPid)
        return confirmation ? Math.max(0, event.atMs - confirmation.atMs) : 0;
    }
  }
  return currentLaunch && confirmation ? Math.max(0, now - confirmation.atMs) : 0;
}
