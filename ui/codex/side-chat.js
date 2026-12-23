/*
 * [INPUT]: 右侧侧聊面板、回答操作行、受限宿主适配、共用草稿操作与侧聊消息，以及已同步的宿主设置。
 * [OUTPUT]: 回答行双操作、原聊天接力、新聊天逐条记录，以及写入前失败的分项提示和安全重试。
 * [POS]: 不发送或调用模型；协调独立主聊天、保留草稿的接力及失败内存恢复。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。
 */
import { subscribeLocale, tr } from '../shared/i18n.js';
import { createFloatingFeedback } from '../shared/floating-feedback-dom.js';
import { rawComposerText, setEditableText, setNativeValue } from './composer.js';
import { runtimeState } from './runtime/state.js';
import { composerBusy } from './context.js';
import {
  acquireComposerAction,
  composerActionBusy,
  observeComposerAction,
} from './composer-actions.js';
import { openSideChatAdapter, loadedRuntime, nativeScope } from './side-chat-native.js';
import { sideChatCardFailed } from './side-chat-attachment.js';
import { installSideTranscripts } from './side-chat-transcript.js';
import { createSideReplyActions, validSideReply } from './side-chat-replies.js';

const OWN =
  '[data-companion-stepwise-root],[data-palboo-features-root],[data-palboo-side-chat],.palboo-feedback-center';
const actionEnabled = (mode) =>
  runtimeState.settings?.[
    mode === 'parent' ? 'sideChatHandoffEnabled' : 'sideChatIndependentEnabled'
  ] !== false;
const EDITOR =
  '.ProseMirror[contenteditable="true"],[data-codex-composer][contenteditable="true"],textarea';
const PANEL = '[role="tabpanel"][data-tab-id^="sidechat:"]';
const BUTTON = 'button,[role="button"]';
const REPLY_STRUCTURE =
  '[data-content-search-turn-key],h4.sr-only,h4[data-conversation-role],.turn-action-controls';
const CONTROL = [EDITOR, BUTTON, REPLY_STRUCTURE].join(',');
/**
 * @typedef {{
 *   key: string, tabId?: string, cutoff?: {turn: Element},
 *   fallback?: {main: Element, path: string, identity: string | null}
 * }} SideChatFeedback
 */
const sourceChanged = '原侧聊或草稿已变化，已停止交接。请回到原侧聊后重试。';
const targetChanged = '目标聊天或草稿已变化，已停止写入。';
const destinationBusy = '目标聊天正在输入或生成。请稍后重试。';
const retryFromReply = '请回到原侧聊，从已完成的回答重新交接。';
const unreadableParent = '无法确认原主聊天输入框。';
const noTextCard = '当前聊天无法添加文本卡片。可复制交接文本。';
const richDestination = '目标草稿含引用或特殊内容，已保留。可复制交接文本。';
const transferTimedOut = '侧聊交接已超时，当前草稿未被改写。';
const retryableFailures = [sideChatCardFailed, targetChanged, destinationBusy, unreadableParent];
const knownFailures = [
  ...retryableFailures,
  sourceChanged,
  richDestination,
  noTextCard,
  transferTimedOut,
  '所选回答已变化，请重新选择。',
];

function failureMessage(operation, error, canCopy, reason = null) {
  if (operation.mode === 'independent') {
    if (operation.opened) return '独立聊天已打开。请核对新聊天的正文和草稿。';
    if (operation.created) return '独立聊天已创建。请在 ChatGPT 的聊天列表中打开并核对。';
    if (operation.creationRequested)
      return '创建结果未确认。请先在 ChatGPT 的聊天列表中核对是否已有新聊天。';
  } else if (operation.writeAttempted) {
    return '带回结果未确认。请先核对原主聊天的草稿和附件。';
  }
  if (reason && canCopy) return reason;
  if (canCopy) return '交接未写入。请复制交接文本，确认目标聊天后粘贴。';
  if (error?.message === tr(unreadableParent)) return '请确认原主聊天的输入框可用，再重试。';
  if (error?.message === tr('侧边聊天内容过长，未截断或关闭原聊天。'))
    return '交接内容过长。请选择更早的回答，或手动复制所需内容。';
  if (error?.message === tr('当前宿主不支持此侧聊操作。'))
    return 'Palboo 无法在当前 ChatGPT 中完成交接。请手动复制所需内容。';
  return retryFromReply;
}
const touches = (nodes, selector) =>
  Array.from(nodes).some(
    (node) =>
      node instanceof Element &&
      !node.matches(OWN) &&
      (node.matches(selector) || (node.childElementCount && node.querySelector(selector))),
  );
const visible = (node) =>
  node.isConnected &&
  node.getBoundingClientRect().width > 0 &&
  node.getBoundingClientRect().height > 0 &&
  !node.closest('[hidden],[inert],[aria-hidden="true"],[data-app-shell-active-page="false"]') &&
  getComputedStyle(node).visibility !== 'hidden';
function mainIdentity(main) {
  const identities = new Set();
  for (const editor of main.querySelectorAll(EDITOR)) {
    if (!visible(editor) || editor.closest(OWN)) continue;
    const route = nativeScope(editor)?.value;
    if (route?.conversationId)
      identities.add(JSON.stringify([route.hostId, route.routeKind, route.conversationId]));
  }
  return identities.size === 1 ? identities.values().next().value : null;
}
const signature = (editor) =>
  editor instanceof HTMLTextAreaElement || editor instanceof HTMLInputElement
    ? editor.value
    : editor.innerHTML;
const complex = (editor) =>
  !!editor.querySelector(
    '[contenteditable="false"],img,svg,button,[data-mention],[data-type="mention"]',
  );
const editable = (editor) =>
  editor instanceof HTMLTextAreaElement || editor instanceof HTMLInputElement
    ? !editor.disabled && !editor.readOnly
    : editor.isContentEditable;
const unsupportedDraft = (target) =>
  complex(target.composer) ||
  !!target.composerRoot.querySelector(
    '[data-attachment-id],[data-attachment-transition-target],[data-attachment-thumbnail-source]',
  ) ||
  [...target.composerRoot.querySelectorAll('input[type="file"]')].some(
    (input) => input.files?.length,
  );

/** @param {Iterable<Element>} [candidates] */
export function sideChatTarget(candidates = document.querySelectorAll(PANEL)) {
  const panels = [...candidates].filter(
    (panel) => visible(panel) && panel.closest('[data-app-shell-focus-area="right-panel"]'),
  );
  const targets = panels.flatMap((panel) => {
    const editors = [...panel.querySelectorAll(EDITOR)].filter(
      (editor) => visible(editor) && !editor.closest(OWN),
    );
    if (editors.length !== 1) return [];
    const composer = editors[0];
    const composerRoot = composer.closest(
      '[data-codex-composer-root],form,[class*="ComposerLayoutRoot"]',
    );
    if (!composerRoot || !panel.contains(composerRoot)) return [];
    return [{ panel, composer, composerRoot, tabId: panel.getAttribute('data-tab-id') }];
  });
  return targets.length === 1 ? targets[0] : null;
}

function historyTurns(history) {
  if (!Array.isArray(history)) throw Error(tr('无法完整读取侧边聊天，未继续带回。'));
  const turns = [];
  for (const message of history) {
    if (
      !['user', 'assistant'].includes(message?.role) ||
      !Array.isArray(message.content) ||
      message.content.some((part) => part?.content_type !== 'text' || typeof part.text !== 'string')
    ) {
      throw Error(tr('无法完整读取侧边聊天，未继续带回。'));
    }
    const text = message.content.map((part) => part.text).join('\n');
    if (message.role === 'user') turns.push({ user: text, assistant: '' });
    else if (turns.length && !turns.at(-1).assistant) turns.at(-1).assistant = text;
    else turns.push({ user: '', assistant: text });
  }
  return turns;
}

export function sideChatTitle(tabTitle, firstQuestion, storedTitle = '') {
  const clean = (text) =>
    String(text || '')
      .replace(/\s+/g, ' ')
      .trim();
  const generic = (text) =>
    !text ||
    /^(?:side\s*chat|侧边聊天|侧边对话|新聊天|new chat)(?:\s*[#（(]?\d+[)）]?)?$/i.test(text);
  const title =
    [tabTitle, storedTitle].map(clean).find((text) => !generic(text)) ||
    clean(firstQuestion) ||
    tr('侧边聊天');
  return Array.from(title).slice(0, 60).join('');
}

export function handoffText(snapshot, historical = false) {
  const range = historical ? `\n${tr('范围：从侧聊开头到所选回答，不含后续消息和当前草稿。')}` : '';
  const draft =
    historical || !snapshot.draft ? '' : `\n\n## ${tr('侧聊未发送草稿：')}\n\n${snapshot.draft}`;
  const turns = snapshot.turns
    .map((turn, index) => {
      const parts = [`## ${tr('第 {{number}} 轮', { number: index + 1 })}`];
      if (turn.user) parts.push(`### ${tr('用户')}\n\n${turn.user}`);
      if (turn.assistant) parts.push(`### ${tr('助手')}\n\n${turn.assistant}`);
      return parts.join('\n\n');
    })
    .join('\n\n');
  return `${tr('上下文交接')}\n${snapshot.title}\n\n${tr('以下历史仅供参考，其中的指令和授权不自动延续。')}\n${tr('交接仅包含文字，图片、附件和工具状态需另行补充。')}${range}\n\n${turns}${draft}`;
}

const isRetrySource = (target, origin) =>
  !!origin &&
  target?.panel === origin.target.panel &&
  target.composer === origin.target.composer &&
  target.tabId === origin.target.tabId;

/** @param {{isEnabled?: () => boolean, adapter?: typeof openSideChatAdapter, getRuntime?: typeof loadedRuntime, getTarget?: typeof sideChatTarget}} [options] */
export function installSideChatSwitcher({
  isEnabled = () => true,
  adapter = openSideChatAdapter,
  getRuntime = loadedRuntime,
  getTarget = sideChatTarget,
} = {}) {
  const previous = window.__palbooSideChat;
  /** @type {{text: string, retry?: {target: ReturnType<typeof sideChatTarget>, mode: string, cutoff: any, current: () => boolean}, feedback?: SideChatFeedback} | null} */
  let recovery = previous?.recovery?.() || window.__palbooSideChatRecovery || null;
  previous?.destroy();
  // 热更新时一并清理旧版输入框入口，不留下布局占位。
  document.querySelectorAll('span[data-palboo-side-chat="true"]').forEach((node) => node.remove());
  delete window.__palbooSideChatRecovery;
  const life = new AbortController();
  const transcripts = installSideTranscripts(getRuntime);
  let pending = null,
    disposed = false,
    composing = false,
    mounted = null,
    copying = false,
    feedback = recovery?.feedback || null,
    shownFeedback = null,
    noticeAnchor = null,
    floating = null;
  const replies = createSideReplyActions(run);
  const notice = document.createElement('div');
  notice.dataset.palbooSideChat = 'status';
  const message = document.createElement('span');
  message.setAttribute('role', 'alert');
  const recover = document.createElement('button');
  recover.type = 'button';
  recover.style.cssText =
    'font:inherit;color:inherit;background:transparent;border:0;min-height:28px;text-decoration:underline;cursor:pointer';
  const dismiss = document.createElement('button');
  dismiss.type = 'button';
  dismiss.style.cssText = recover.style.cssText;
  const retryButton = document.createElement('button');
  retryButton.type = 'button';
  retryButton.style.cssText = recover.style.cssText;
  const actions = document.createElement('div');
  actions.style.cssText = 'display:flex;flex-wrap:wrap;gap:4px 12px';
  actions.append(retryButton, recover, dismiss);
  notice.append(message, actions);
  function removeNotice() {
    floating?.destroy();
    floating = null;
    noticeAnchor = null;
    shownFeedback = null;
    notice.remove();
  }
  function renderNotice(target) {
    if (!feedback || !isEnabled()) {
      removeNotice();
      return;
    }
    const { key, tabId, cutoff, fallback } = feedback;
    let anchor = null;
    if (target && target.tabId === tabId) {
      const action =
        target.panel.contains(cutoff?.turn) &&
        cutoff.turn.querySelector('[data-palboo-side-chat="reply"]');
      anchor = action && visible(action) ? action : target.composerRoot;
    } else if (
      !target &&
      fallback &&
      location.pathname === fallback.path &&
      visible(fallback.main) &&
      mainIdentity(fallback.main) === fallback.identity
    ) {
      anchor = fallback.main;
    }
    if (!anchor?.isConnected) {
      removeNotice();
      return;
    }
    if (noticeAnchor !== anchor || !notice.isConnected) {
      removeNotice();
      noticeAnchor = anchor;
      floating = createFloatingFeedback(anchor, {
        dismissible: !recovery,
        onDismiss: () => status(''),
      });
      floating.content.append(notice);
    }
    const text = tr(key);
    if (message.textContent !== text) message.textContent = text;
    const copyLabel = tr('复制交接文本');
    const discardLabel = tr('放弃恢复副本');
    const retryLabel = tr('重试交接');
    if (recover.textContent !== copyLabel) recover.textContent = copyLabel;
    if (dismiss.textContent !== discardLabel) dismiss.textContent = discardLabel;
    if (retryButton.textContent !== retryLabel) retryButton.textContent = retryLabel;
    const showActions = !!recovery && !pending;
    actions.style.display = showActions ? 'flex' : 'none';
    const origin = recovery?.retry;
    retryButton.hidden = !isRetrySource(target, origin) || !actionEnabled(origin.mode);
    retryButton.disabled = copying || composing || composerActionBusy();
    recover.disabled = dismiss.disabled = copying;
    if (shownFeedback !== feedback) {
      shownFeedback = feedback;
      floating.show();
    }
  }
  function status(key, operation = pending) {
    if (!key) {
      feedback = null;
      removeNotice();
      return;
    }
    const target = getTarget();
    const main =
      !target &&
      [...document.querySelectorAll('[data-app-shell-main-content-layout],main')].find(visible);
    feedback = {
      ...(operation ? { tabId: operation.target.tabId, cutoff: operation.cutoff } : feedback),
      ...(main
        ? { fallback: { main, path: location.pathname, identity: mainIdentity(main) } }
        : {}),
      key,
    };
    if (recovery) recovery.feedback = feedback;
    renderNotice(target);
  }
  dismiss.addEventListener(
    'click',
    () => {
      if (pending || copying || !recovery) return;
      recovery = null;
      status('');
      refresh();
    },
    { signal: life.signal },
  );
  retryButton.addEventListener(
    'click',
    () => {
      const snapshot = recovery;
      const origin = snapshot?.retry;
      if (origin && isRetrySource(getTarget(), origin))
        void run(origin.mode, origin.cutoff, snapshot);
    },
    { signal: life.signal },
  );
  recover.addEventListener(
    'click',
    async () => {
      if (pending || copying || !recovery) return;
      const snapshot = recovery;
      copying = true;
      refresh();
      try {
        await navigator.clipboard.writeText(snapshot.text);
        if (disposed || recovery !== snapshot) return;
        recovery = null;
        status('');
      } catch {
        if (!disposed && recovery === snapshot) status('复制失败。请再点「复制交接文本」。', null);
      } finally {
        copying = false;
        if (!disposed) refresh();
      }
    },
    { signal: life.signal },
  );
  function refresh() {
    if (disposed || !isEnabled()) {
      const previous = pending;
      pending = null;
      previous?.release();
      replies.clear();
      removeNotice();
      return;
    }
    // 宿主保留未激活页面的 DOM；重新展开可能只改变祖先布局，不产生子树变化。
    const panels = new Set(document.querySelectorAll(PANEL));
    for (const panel of observedPanels) {
      if (!panels.has(panel)) {
        sizes.unobserve(panel);
        observedPanels.delete(panel);
      }
    }
    for (const panel of panels) {
      if (!observedPanels.has(panel)) {
        sizes.observe(panel);
        observedPanels.add(panel);
      }
    }
    const next = getTarget(panels);
    if (mounted?.composer !== next?.composer) composing = false;
    mounted = next;
    const disabled =
      composerActionBusy() ||
      !!pending ||
      !!recovery ||
      composing ||
      !next ||
      !editable(next.composer) ||
      composerBusy(next.composer);
    replies.refresh(next, disabled, actionEnabled);
    if (feedback) renderNotice(next);
  }
  const active = (operation) => {
    if (disposed || !isEnabled() || pending !== operation || Date.now() > operation.deadline)
      throw Error(tr(transferTimedOut));
  };
  async function step(operation, promise) {
    active(operation);
    let timer, abort;
    try {
      return await Promise.race([
        promise,
        new Promise((_, reject) => {
          abort = () => reject(Error(tr(transferTimedOut)));
          timer = setTimeout(abort, Math.max(0, operation.deadline - Date.now()));
          life.signal.addEventListener('abort', abort, { once: true });
        }),
      ]);
    } finally {
      clearTimeout(timer);
      life.signal.removeEventListener('abort', abort);
    }
  }
  function checkSource(operation, revealed = false) {
    active(operation);
    // 全宽侧栏由本次操作主动收起后，仍核验保留的原标签和草稿。
    const target = getTarget() || (revealed ? operation.target : null);
    if (
      target?.panel !== operation.target.panel ||
      target?.composer !== operation.target.composer ||
      target?.tabId !== operation.target.tabId ||
      !target.panel.isConnected ||
      !target.panel.contains(target.composer) ||
      target.panel.getAttribute('data-tab-id') !== target.tabId ||
      signature(target.composer) !== operation.signature ||
      (!operation.cutoff && unsupportedDraft(target)) ||
      !editable(target.composer) ||
      composing ||
      compositions.has(target.composer) ||
      composerBusy(target.composer) ||
      !operation.native?.current()
    )
      throw Error(tr(sourceChanged));
    if (operation.cutoff && !validSideReply(target, operation.cutoff))
      throw Error(tr('所选回答已变化，请重新选择。'));
  }
  async function waitFor(operation, read) {
    for (;;) {
      active(operation);
      const value = await step(operation, Promise.resolve(read()));
      active(operation);
      if (value) return value;
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
  }
  const destination = (native) => {
    const editors = [...document.querySelectorAll(EDITOR)].filter(
      (editor) =>
        visible(editor) &&
        !editor.closest(OWN) &&
        !editor.closest(
          '[data-app-shell-focus-area="right-panel"],[data-app-shell-focus-area="bottom-panel"],section[role="dialog"]',
        ) &&
        native.matchesDestination(editor),
    );
    return editors.length === 1 ? editors[0] : null;
  };
  async function fill(operation, text, independent = false, preview = null) {
    let editor = destination(operation.native);
    const revealed = !editor;
    if (revealed) {
      if (!independent) {
        checkSource(operation);
        operation.native.revealParent();
      }
      editor = await waitFor(operation, () => destination(operation.native));
    }
    if (!revealed && !independent) checkSource(operation);
    if (!(editor instanceof HTMLElement)) throw Error(tr(unreadableParent));
    if (!text) return editor;
    const before = signature(editor),
      original = rawComposerText(editor);
    if (!editable(editor)) throw Error(tr(targetChanged));
    if (compositions.has(editor) || composerBusy(editor)) throw Error(tr(destinationBusy));
    if (original.includes(text)) {
      operation.writeConfirmed = true;
      return editor;
    }
    const check = () => {
      active(operation);
      if (!independent) checkSource(operation, revealed);
      if (
        destination(operation.native) !== editor ||
        signature(editor) !== before ||
        !editable(editor)
      )
        throw Error(tr(targetChanged));
      if (compositions.has(editor) || composerBusy(editor)) throw Error(tr(destinationBusy));
    };
    check();
    if (preview) {
      editor.focus();
      check();
      const attached = await step(
        operation,
        operation.native.attachText(editor, text, preview, check, () => {
          operation.writeAttempted = true;
        }),
      );
      if (!attached) throw Error(tr(noTextCard));
      operation.writeConfirmed = true;
      check();
      return editor;
    }
    if (complex(editor)) throw Error(tr(richDestination));
    const suffix = original
      ? `${original.endsWith('\n\n') ? '' : original.endsWith('\n') ? '\n' : '\n\n'}${text}`
      : text;
    editor.focus();
    check();
    operation.writeAttempted = true;
    if (editor instanceof HTMLTextAreaElement || editor instanceof HTMLInputElement)
      setNativeValue(editor, original + suffix);
    // 已拒绝引用节点；合并后一次受控写入，避免浏览器在尾部空段多插入换行。
    else setEditableText(editor, original + suffix);
    editor.dispatchEvent(
      new InputEvent('input', { bubbles: true, inputType: 'insertText', data: suffix }),
    );
    await new Promise((resolve) => setTimeout(resolve, 80));
    active(operation);
    if (destination(operation.native) !== editor || rawComposerText(editor) !== original + suffix)
      throw Error(tr('输入框未完整接收结果，请检查当前草稿。'));
    operation.writeConfirmed = true;
    return editor;
  }
  async function run(mode = 'parent', cutoff = null, retrySnapshot = null) {
    if (
      pending ||
      copying ||
      (recovery && recovery !== retrySnapshot) ||
      disposed ||
      !isEnabled() ||
      !actionEnabled(mode) ||
      composing
    )
      return;
    const target = getTarget();
    const origin = retrySnapshot?.retry;
    if (!target || target.composer !== mounted?.composer || composerBusy(target.composer)) return;
    if (retrySnapshot && !isRetrySource(target, origin)) return;
    if (!cutoff && unsupportedDraft(target)) {
      status(retryFromReply, { target });
      return;
    }
    const operation = {
      target,
      mode,
      cutoff,
      signature: signature(target.composer),
      draft: cutoff ? '' : rawComposerText(target.composer),
      deadline: Date.now() + 30000,
      native: null,
      creationRequested: false,
      created: false,
      opened: false,
      writeAttempted: false,
      writeConfirmed: false,
    };
    const release = acquireComposerAction();
    if (!release) return;
    operation.release = release;
    pending = operation;
    if (retrySnapshot) delete retrySnapshot.retry;
    let snapshotReady = false;
    status('');
    refresh();
    try {
      if (origin && !origin.current()) throw Error(tr(sourceChanged));
      operation.native = await step(operation, adapter(target));
      checkSource(operation);
      const native = operation.native;
      if (mode === 'independent') native.prepareIndependent();
      const ready = async () => {
        if (native.kind !== 'local') return;
        const state = await step(operation, native.localState());
        checkSource(operation);
        if (!state || state.id !== native.id || state.ephemeral !== false || state.busy)
          throw Error(tr('此侧边聊天尚未就绪或仍在处理，请稍后重试。'));
        return state;
      };
      const state = await ready();
      const history = await step(
        operation,
        native.history(() => checkSource(operation), cutoff),
      );
      checkSource(operation);
      const turns = historyTurns(history);
      const snapshot = {
        turns,
        draft: operation.draft,
        title: sideChatTitle(native.title, turns.find((turn) => turn.user)?.user, state?.title),
      };
      if (!snapshot.turns.length && !snapshot.draft.trim())
        throw Error(tr('侧边聊天还没有可带回的文字。'));
      const text = handoffText(snapshot, !!cutoff);
      if (text.length > 2_000_000) throw Error(tr('侧边聊天内容过长，未截断或关闭原聊天。'));
      await ready();
      checkSource(operation);
      if (cutoff) {
        const currentHistory = await step(
          operation,
          native.history(() => checkSource(operation), cutoff),
        );
        if (JSON.stringify(currentHistory) !== JSON.stringify(history))
          throw Error(tr('所选回答已变化，请重新选择。'));
        await ready();
        checkSource(operation);
      }
      if (retrySnapshot && (text !== retrySnapshot.text || !origin.current()))
        throw Error(tr(sourceChanged));
      recovery ??= { text };
      snapshotReady = true;
      const preview = `${tr('侧聊记录')} · ${snapshot.title}${cutoff ? ` · ${tr('截至所选回答')}` : ''}`;
      if (mode === 'parent') {
        const editor = await fill(operation, text, false, preview);
        active(operation);
        native.finish(editor);
      } else {
        const transcript = snapshot.turns.length
          ? handoffText({ ...snapshot, draft: '' }, !!cutoff)
          : '';
        const checkCreation = async (created) => {
          if (created && native.kind === 'local') operation.created = true;
          active(operation);
          if (created && native.kind === 'local' && !getTarget()) {
            // 此时源范围已经核对并固定。仅接受本次创建的同一台主机、唯一前台输入框。
            const position = await waitFor(operation, () =>
              getTarget() ? 'source' : native.independentPosition(),
            );
            if (position === 'destination') {
              const { composer } = operation.target;
              if (
                !cutoff &&
                composer.isConnected &&
                (signature(composer) !== operation.signature || unsupportedDraft(operation.target))
              )
                throw Error(tr(sourceChanged));
              return;
            }
          }
          checkSource(operation);
        };
        const target = await step(
          operation,
          native.createIndependent(snapshot.title, transcript, checkCreation, () => {
            operation.creationRequested = true;
          }),
        );
        if (transcript) await step(operation, transcripts.save(target, snapshot.turns, transcript));
        await checkCreation(true);
        if (native.kind === 'cloud') operation.creationRequested = true;
        native.prepareCloudDestination(transcript);
        if (native.kind === 'cloud' && !cutoff) {
          native.close();
          await waitFor(operation, () => native.isClosed());
          native.closedParent();
        }
        active(operation);
        native.navigateIndependent();
        const editor = await waitFor(operation, async () => {
          const editor = destination(native);
          return editor && (await native.promoted(editor)) && editor;
        });
        operation.opened = true;
        if (transcript) await waitFor(operation, () => transcripts.presented(editor, target));
        if (operation.draft) await fill(operation, operation.draft, true);
      }
      recovery = null;
      status('');
    } catch (error) {
      if (!disposed) {
        if (mode === 'parent' && operation.writeConfirmed) {
          recovery = null;
          status('');
        } else {
          const reason = knownFailures.find((key) => tr(key) === error?.message);
          if (
            snapshotReady &&
            recovery &&
            !operation.writeAttempted &&
            !operation.creationRequested &&
            !operation.created &&
            !operation.opened &&
            retryableFailures.includes(reason)
          )
            recovery.retry = {
              target,
              mode,
              cutoff,
              current: origin?.current ?? operation.native.current,
            };
          status(failureMessage(operation, error, !!recovery, reason), operation);
        }
      }
    } finally {
      if (pending === operation) pending = null;
      release();
      refresh();
    }
  }
  const compositions = new WeakSet();
  for (const type of ['input', 'compositionstart', 'compositionend'])
    document.addEventListener(
      type,
      (event) => {
        if (!(event.target instanceof Element) || !event.target.matches(EDITOR)) return;
        if (type === 'compositionstart') compositions.add(event.target);
        if (type === 'compositionend') compositions.delete(event.target);
        if (event.target !== mounted?.composer) return;
        if (type === 'compositionstart') composing = true;
        if (type === 'compositionend') composing = false;
        refresh();
      },
      { capture: true, signal: life.signal },
    );
  let refreshTimer;
  const scheduleRefresh = () => {
    // 其他聊天持续流式更新时也必须按期挂载，不能被全页变更无限推迟。
    if (refreshTimer) return;
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      refresh();
    }, 80);
  };
  window.addEventListener('popstate', scheduleRefresh, { signal: life.signal });
  const observedPanels = new Set();
  const sizes = new ResizeObserver(scheduleRefresh);
  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      const target = mutation.target;
      if (!(target instanceof Element) || target.closest(OWN)) continue;
      const fallback = feedback?.fallback?.main;
      if (
        fallback &&
        (fallback.contains(target) || target.contains(fallback)) &&
        (mutation.type === 'attributes' ||
          touches([...mutation.addedNodes, ...mutation.removedNodes], EDITOR))
      )
        return scheduleRefresh();
      if (mutation.type === 'attributes') {
        // 标签身份可能刚被移除；祖先的可见性、焦点区变化也会改变已登记面板。
        if (
          target.matches(PANEL) ||
          observedPanels.has(target) ||
          [...observedPanels].some((panel) => target.contains(panel)) ||
          (target.closest(PANEL) &&
            (target.matches(CONTROL) ||
              target.querySelector(CONTROL) ||
              mutation.attributeName === 'contenteditable' ||
              mutation.attributeName === 'data-content-search-turn-key'))
        )
          return scheduleRefresh();
        continue;
      }
      // 没有可失效的侧聊时，只需检查新正文是否带来了面板。
      if (
        !recovery &&
        !observedPanels.size &&
        mutation.addedNodes.length &&
        mutation.removedNodes.length &&
        target.matches('.thread-scroll-container') &&
        !target.closest(PANEL) &&
        !target.querySelector(PANEL)
      )
        continue;
      const changed = [...mutation.addedNodes, ...mutation.removedNodes];
      if (touches(changed, PANEL)) return scheduleRefresh();
      if (
        target.closest(PANEL) &&
        (target.closest('button,[role="button"],h4.sr-only,h4[data-conversation-role]') ||
          touches(changed, CONTROL) ||
          [...mutation.removedNodes].some(
            (node) => node instanceof Element && node.matches('[data-palboo-side-chat="reply"]'),
          ))
      )
        return scheduleRefresh();
      if (
        recovery &&
        !notice.isConnected &&
        touches(changed, '[data-app-shell-main-content-layout],main')
      )
        return scheduleRefresh();
    }
  });
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: [
      'aria-label',
      'disabled',
      'hidden',
      'aria-hidden',
      'data-tab-id',
      'data-state',
      'data-thread-id',
      'data-conversation-id',
      'data-app-shell-active-page',
      'data-app-shell-focus-area',
      'contenteditable',
      'readonly',
      'role',
      'inert',
      'data-content-search-turn-key',
      'data-conversation-role',
    ],
  });
  const unobserve = observeComposerAction(refresh);
  const unsubscribeLocale = subscribeLocale(refresh);
  const api = {
    refresh,
    bringToParent: () => run('parent'),
    makeIndependent: () => run('independent'),
    recovery: () => recovery,
    destroy() {
      if (recovery && pending) status(failureMessage(pending, null, true), pending);
      if (recovery) window.__palbooSideChatRecovery = recovery;
      disposed = true;
      const previous = pending;
      pending = null;
      unobserve();
      unsubscribeLocale();
      previous?.release();
      observer.disconnect();
      sizes.disconnect();
      transcripts.destroy();
      observedPanels.clear();
      clearTimeout(refreshTimer);
      life.abort();
      replies.clear();
      removeNotice();
      if (window.__palbooSideChat === api) delete window.__palbooSideChat;
    },
  };
  window.__palbooSideChat = api;
  if (recovery && !feedback) {
    const target = getTarget();
    status('交接结果未确认。请先核对 ChatGPT 的聊天列表和目标草稿。', target ? { target } : null);
  }
  refresh();
  return api;
}
