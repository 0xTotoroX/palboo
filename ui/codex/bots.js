import { tr } from '../shared/i18n.js';
/* [INPUT]: Local MCP notifications and the unique current Codex composer.
 * [OUTPUT]: Display-only roster for handoff, identity-checked local delegation drafts and Grok follow-up drafts from current calls or a fresh catalog reply, with composer focus.
 * [POS]: Host adapter; no remote requests, reply consumption, submission or timers.
 * [PROTOCOL]: Keep ui/codex/AGENTS.md and runtime/AGENTS.md in sync. */
import { createBotTracker } from './bots-state.js';
import { composerDraftText, setEditableText, setNativeValue } from './composer.js';

function editableCaret(editor) {
  const selection = window.getSelection();
  if (!selection?.rangeCount || !editor.contains(selection.getRangeAt(0).endContainer)) return null;
  const caret = selection.getRangeAt(0).cloneRange();
  caret.collapse(false);
  return caret;
}

/** @param {{getTarget?:()=>any, isEnabled?:()=>boolean, botEnabled?:()=>boolean, localEnabled?:()=>boolean}} options */
export function installBots({
  getTarget = () => window.__palbooModelControl?.inputTarget({ includeTrigger: false }),
  isEnabled = () => true,
  botEnabled = () => true,
  localEnabled = () => false,
} = {}) {
  window.__palbooBots?.destroy();
  const tracker = createBotTracker();
  let listener = null;
  let agents = [];
  let lastLocal = localEnabled();
  let catalog = { bots: [], revision: '', stale: true, error: tr('正在同步 Grok Bot…') };
  const nonempty = (value) => typeof value === 'string' && value.trim().length > 0;
  let target = null,
    token = '',
    savedCaret = null,
    disposed = false;
  const caretListener = new AbortController();
  document.addEventListener(
    'blur',
    (event) => {
      const editor = event.target;
      if (editor !== target?.composer) return;
      if (editor instanceof HTMLTextAreaElement || editor instanceof HTMLInputElement)
        savedCaret = editor.selectionEnd;
      else if (editor instanceof HTMLElement && editor.isContentEditable)
        savedCaret = editableCaret(editor);
    },
    { capture: true, signal: caretListener.signal },
  );
  function current() {
    const next = !disposed && isEnabled() ? getTarget() : null;
    if (!next?.id || !next.composer?.isConnected || !next.scope?.isConnected) {
      target = null;
      token = '';
      savedCaret = null;
      return null;
    }
    if (
      target?.id !== next.id ||
      target?.composer !== next.composer ||
      target?.scope !== next.scope
    ) {
      token = crypto.randomUUID();
      savedCaret = null;
    }
    target = next;
    return next;
  }
  // 交接只借用已经显示过的名单，不访问输入框，也不转交回复、调用记录或输入凭证。
  function preview(allowLocal, allowBots) {
    if (disposed || !isEnabled()) return null;
    const local = allowLocal && localEnabled();
    const remote = allowBots && botEnabled();
    const localAgents = local
      ? agents.map(({ id, name, available }) => ({ id, name, available }))
      : [];
    const bots = remote
      ? catalog.bots
          .filter((bot) => !bot.hidden)
          .map(({ id, name, available, avatar }) => ({
            id,
            name,
            available,
            avatar: avatar && { shape: avatar.shape, color: avatar.color },
            occupied: false,
            current: null,
          }))
      : [];
    if (!localAgents.length && !bots.length) return null;
    const visible = new Set(bots.map((bot) => bot.id));
    const sidebar =
      remote && catalog.sidebar
        ? {
            version: 1,
            groups: catalog.sidebar.groups
              .map(({ id, kind, name, botIds }) => ({
                id,
                kind,
                name,
                botIds: botIds.filter((bot) => visible.has(bot)),
              }))
              .filter((group) => group.botIds.length),
          }
        : undefined;
    return {
      target: null,
      localEnabled: local,
      botEnabled: remote,
      localAgents,
      bots,
      catalog: { revision: '', stale: true, sidebar },
    };
  }
  function read() {
    const next = current();
    return {
      target: next ? { threadId: next.id, token } : null,
      localEnabled: localEnabled(),
      botEnabled: botEnabled(),
      localAgents: localEnabled() ? agents : [],
      bots: botEnabled() ? tracker.snapshot(next?.id) : [],
      catalog: {
        revision: catalog.revision,
        stale: catalog.stale,
        error: catalog.error,
        updatedAt: catalog.updatedAt,
        sidebar: catalog.sidebar,
        sidebarError: catalog.sidebarError,
        disconnected: catalog.disconnected === true,
        callUnavailable: catalog.callUnavailable === true,
      },
    };
  }
  function fill(input) {
    const next = current();
    if (!next || input.token !== token || input.threadId !== next.id)
      return { ok: false, message: tr('聊天或输入框已变化，请重新选择 Bot。') };
    if (input.action === 'select-local') {
      const agent = agents.find((row) => row.id === input.agentId && row.available);
      if (!localEnabled() || !agent || (input.agent !== undefined && input.agent !== agent.name))
        return { ok: false, message: tr('Bot 操作无效。') };
      return fillDraft(next.composer, input, `@${agent.name}`);
    }
    if (!botEnabled()) return { ok: false, message: tr('Bot 操作无效。') };
    if (catalog.callUnavailable === true)
      return { ok: false, message: tr('请先接入当前账号，再在 Codex 中调用 Grok Bot。') };
    if (
      !nonempty(catalog.account) ||
      !nonempty(catalog.revision) ||
      !nonempty(input.botId) ||
      !nonempty(input.agent) ||
      !catalog.bots.some(
        (b) =>
          b?.name === input.agent &&
          b.id === input.botId &&
          b.available === true &&
          b.hidden !== true,
      ) ||
      catalog.stale !== false ||
      input.revision !== catalog.revision ||
      !['ask', 'followup', 'check', 'stop'].includes(input.action)
    )
      return { ok: false, message: tr('Bot 操作无效。') };
    const state = tracker.snapshot(next.id).find((b) => b.name === input.agent);
    if (state.occupied)
      return { ok: false, message: tr('另一条聊天正在调用此 Bot，请先在原聊天确认进度。') };
    // A recent Grok reply survives host reloads; it does not prove a call belongs to this chat.
    const replyFollowup =
      input.action === 'followup' && !state.current && !input.key && nonempty(state.preview);
    if (
      input.action !== 'ask' &&
      !replyFollowup &&
      (!state.current || input.key !== state.current.key)
    )
      return { ok: false, message: tr('调用记录已变化，请刷新后重试。') };
    if (
      input.action === 'followup' &&
      !replyFollowup &&
      !['finished', 'interrupted'].includes(state.current.status)
    )
      return {
        ok: false,
        message: tr('此调用暂时无法追问，请先在主聊天确认状态。'),
      };
    if (input.action === 'stop' && !['calling', 'running'].includes(state.current.status))
      return { ok: false, message: tr('此调用当前没有可停止的任务。') };
    const mention = `@${input.agent}`;
    const prompt =
      input.action === 'stop'
        ? tr('停止{{mention}} 在本聊天中的任务。', { mention })
        : input.action === 'check'
          ? tr('查看{{mention}} 的进度。', { mention })
          : input.action === 'followup'
            ? replyFollowup
              ? tr('追问{{mention}}：', { mention })
              : tr('追问{{mention}}，沿用本聊天中对该 Bot 的上一次调用和上下文，不要新建会话：', {
                  mention,
                })
            : mention;
    return fillDraft(next.composer, input, prompt);
  }
  function fillDraft(editor, input, prompt) {
    if (editor.matches(':disabled,[readonly],[aria-disabled="true"]'))
      return { ok: false, message: tr('Codex 输入框暂时不可编辑。') };
    const textInput = editor instanceof HTMLTextAreaElement || editor instanceof HTMLInputElement;
    if (!textInput && !editor.isContentEditable)
      return { ok: false, message: tr('无法确认可编辑的 Codex 输入框。') };
    const targetOnly = input.action === 'select-local' || input.action === 'ask';
    // A workbench button can take focus before its action reaches the host.
    const caret = targetOnly && !textInput ? editableCaret(editor) || savedCaret : null;
    const offset = textInput
      ? ((document.activeElement === editor ? editor.selectionEnd : savedCaret) ??
        editor.value.length)
      : 0;
    editor.focus();
    // Focusing the host can change its active chat or replace the editor.
    if (current()?.composer !== editor || input.token !== token || input.threadId !== target?.id)
      return { ok: false, message: tr('聊天或输入框已变化，请重新选择 Bot。') };
    if (input.action === 'select-local' ? !localEnabled() : !botEnabled())
      return { ok: false, message: tr('Bot 操作无效。') };
    if (targetOnly) return insertMention(editor, textInput, offset, caret, prompt);
    const draft = composerDraftText(editor);
    const hasAttachment =
      !textInput &&
      Boolean(editor.querySelector('[contenteditable="false"],[data-attachment],img'));
    if (!draft.includes(prompt)) {
      const addition = `${draft && !/[\r\n]$/.test(draft) ? '\n' : ''}${prompt}`;
      if (textInput) {
        setNativeValue(editor, draft + addition);
        editor.dispatchEvent(
          new InputEvent('input', { bubbles: true, inputType: 'insertText', data: addition }),
        );
        editor.dispatchEvent(new Event('change', { bubbles: true }));
      } else {
        setEditableText(editor, addition, Boolean(draft || hasAttachment), {
          softLineBreak: true,
        });
        editor.dispatchEvent(
          new InputEvent('input', { bubbles: true, inputType: 'insertText', data: addition }),
        );
      }
    }
    // Also restore the insertion point on repeated clicks and insertText fallbacks.
    if (textInput) editor.setSelectionRange(editor.value.length, editor.value.length);
    else {
      const range = document.createRange();
      range.selectNodeContents(editor);
      range.collapse(false);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    }
    return { ok: true };
  }
  function insertMention(editor, textInput, offset, caret, prompt) {
    const needsSpace = /[A-Za-z0-9_.%+/@-]$/;
    const mentionAt = (before, after) => {
      const preceding = before.replace(/[ \t\u00a0]+$/, '');
      if (preceding.endsWith(prompt) && !needsSpace.test(preceding.slice(0, -prompt.length)))
        return '';
      return `${needsSpace.test(before) ? ' ' : ''}${prompt}${/^\s/.test(after) ? '' : ' '}`;
    };
    let addition;
    if (textInput) {
      const before = editor.value.slice(0, offset);
      const after = editor.value.slice(offset);
      addition = mentionAt(before, after);
      if (!addition) return { ok: true };
      setNativeValue(editor, before + addition + after);
      const end = offset + addition.length + (after.startsWith(' ') ? 1 : 0);
      editor.setSelectionRange(end, end);
    } else if (
      !composerDraftText(editor) &&
      !editor.querySelector('[contenteditable="false"],[data-attachment],[data-file-id],img')
    ) {
      addition = `${prompt} `;
      setEditableText(editor, addition);
    } else {
      if (!caret || !editor.contains(caret.startContainer)) {
        caret = document.createRange();
        caret.selectNodeContents(editor);
        caret.collapse(false);
      }
      const { startContainer: node, startOffset: position } = caret;
      const before =
        node.nodeType === Node.TEXT_NODE
          ? node.textContent.slice(0, position)
          : node.childNodes[position - 1]?.textContent;
      const after =
        node.nodeType === Node.TEXT_NODE
          ? node.textContent.slice(position)
          : node.childNodes[position]?.textContent;
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(caret);
      addition = mentionAt(before || '', after || '');
      if (!addition) return { ok: true };
      if (!document.execCommand('insertText', false, addition)) {
        const inserted = document.createTextNode(addition);
        caret.insertNode(inserted);
        selection.collapse(inserted, addition.length);
      }
    }
    editor.dispatchEvent(
      new InputEvent('input', { bubbles: true, inputType: 'insertText', data: addition }),
    );
    if (textInput) editor.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true };
  }
  const api = {
    preview,
    read,
    fill,
    syncAccess,
    setLocalAgents(rows) {
      agents =
        !disposed && isEnabled() && localEnabled() && Array.isArray(rows)
          ? rows.filter(
              (row) =>
                row &&
                /^[a-z][a-z0-9-]{0,62}$/.test(row.id) &&
                nonempty(row.name) &&
                typeof row.available === 'boolean',
            )
          : [];
    },
    setCatalog(next) {
      if (disposed || !isEnabled() || !botEnabled()) return;
      if (!next || next.version !== 1 || !Array.isArray(next.bots)) return;
      if (
        next.bots.some(
          (b) => !b || !nonempty(b.id) || !nonempty(b.name) || typeof b.available !== 'boolean',
        )
      ) {
        next = { version: 1, bots: [], stale: true, error: tr('Bot 资料不完整，请检查接入。') };
      }
      if (catalog.account !== next.account) {
        tracker.clear();
        target = null;
        token = '';
      }
      catalog = next;
      tracker.setCatalog(next.bots);
    },
    destroy() {
      disposed = true;
      caretListener.abort();
      savedCaret = null;
      listener?.abort();
      agents = [];
      tracker.clear();
      target = null;
      token = '';
      if (window.__palbooBots === api) delete window.__palbooBots;
    },
  };
  function receive(event) {
    if (disposed || !isEnabled() || !botEnabled() || (event.source && event.source !== window))
      return;
    const d = event.data;
    if (d?.type === 'codex-app-server-connection-changed' && d.hostId === 'local')
      tracker.disconnect();
    if (d?.type !== 'mcp-notification') return;
    const notification = d.method ? d : d.notification;
    tracker.receive(d.hostId, notification?.method, notification?.params);
  }
  function syncAccess() {
    if (disposed) return;
    if (lastLocal !== localEnabled()) {
      lastLocal = localEnabled();
      agents = [];
      target = null;
    }
    if (botEnabled() && !listener) {
      listener = new AbortController();
      window.addEventListener('message', receive, { signal: listener.signal });
    } else if (!botEnabled() && listener) {
      listener.abort();
      listener = null;
      tracker.clear();
      tracker.setCatalog([]);
      catalog = { bots: [], stale: true, revision: '', error: '' };
      target = null;
    }
  }
  syncAccess();
  window.__palbooBots = api;
  return api;
}
