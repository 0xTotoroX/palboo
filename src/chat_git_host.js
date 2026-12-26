// [INPUT]: 后端 CDP 的目标聊天、桌面实例 owner 与可选的原面板实例 ID。
// [OUTPUT]: 无指定聊天时只返回当前本机聊天身份；指定聊天时回读工作目录或复核身份。
// [POS]: chat_git.rs 按需执行的只读宿主适配，优先用宿主线程目录，旧版沿用 Electron 本机 RPC。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
async function readChatGitMetadata(threadId, owner, expectedInstance) {
  const panel = window.__companionFloatingPanel;
  const unavailable = { status: 'unavailable' };
  const noChat = { status: 'noChat' };
  if (
    !panel ||
    panel.__palbooOwner !== owner ||
    !panel.instanceId ||
    typeof panel.gitChatTarget !== 'function'
  )
    return unavailable;
  if (expectedInstance !== null && panel.instanceId !== expectedInstance) return noChat;
  const validDirectory = (cwd) =>
    typeof cwd === 'string' && cwd.startsWith('/') && !cwd.includes('\0');
  const currentTarget = async () => {
    const target = await panel.gitChatTarget(threadId);
    return window.__companionFloatingPanel === panel && target?.hostId === 'local' ? target : null;
  };
  const target = await currentTarget();
  const selected = target?.threadId;
  if (typeof selected !== 'string' || !selected.trim()) return noChat;
  if (threadId === null)
    return {
      status: 'ready',
      instanceId: panel.instanceId,
      chatIdentity: { hostId: 'local', threadId: selected },
    };
  if (selected !== threadId) return noChat;
  if (Object.hasOwn(target, 'cwd')) {
    if (!validDirectory(target.cwd)) return unavailable;
    return {
      status: 'bound',
      threadId,
      hostId: 'local',
      cwd: target.cwd,
      instanceId: panel.instanceId,
      source: 'scope',
    };
  }
  if (expectedInstance !== null) return { status: 'bound' };

  const bridge = window.electronBridge;
  if (typeof bridge?.sendMessageFromView !== 'function') return unavailable;
  const id = 'palboo-git:' + crypto.randomUUID();
  // 只订阅本次读取，丢弃其他请求/宿主以及账号或连接切换后的应答。
  const thread = await new Promise((resolve) => {
    const finish = (value) => {
      clearTimeout(timer);
      window.removeEventListener('message', receive);
      resolve(value);
    };
    const receive = (event) => {
      if (event.source && event.source !== window) return;
      const data = event.data;
      if (data?.hostId !== 'local') return;
      if (
        data.type === 'codex-app-server-connection-changed' ||
        (data.type === 'mcp-notification' &&
          (data.method ?? data.notification?.method) === 'account/updated')
      ) {
        finish(null);
        return;
      }
      const rpc = data.message ?? data.response;
      if (data.type === 'mcp-response' && rpc?.id === id) {
        finish(rpc.error ? null : rpc.result?.thread);
      }
    };
    const timer = setTimeout(() => {
      finish(null);
      Promise.resolve()
        .then(() =>
          bridge.sendMessageFromView({
            type: 'mcp-request-abandon',
            hostId: 'local',
            requestId: id,
          }),
        )
        .catch(() => {});
    }, 4000);
    window.addEventListener('message', receive);
    Promise.resolve()
      .then(() =>
        bridge.sendMessageFromView({
          type: 'mcp-request',
          hostId: 'local',
          request: { id, method: 'thread/read', params: { threadId, includeTurns: false } },
        }),
      )
      .catch(() => finish(null));
  });
  if ((await currentTarget())?.threadId !== threadId) return noChat;
  if (
    thread?.id !== threadId ||
    (thread.hostId != null && thread.hostId !== 'local') ||
    thread.ephemeral === true ||
    !validDirectory(thread.cwd)
  )
    return unavailable;
  return {
    status: 'bound',
    threadId,
    hostId: 'local',
    cwd: thread.cwd,
    projectId: thread.projectId ?? null,
    instanceId: panel.instanceId,
  };
}
