import { tr } from '../../shared/i18n.js';
/* [INPUT]: Outline projection and guarded navigation callback.
 * [OUTPUT]: Outline rows, navigation and a resume action for pinned replies. Availability updates keep cached rows.
 * [POS]: Content only; Codex parsing and scrolling stay in the adapter.
 * [PROTOCOL]: Keep features/outline/AGENTS.md in sync. */
import { escapeAttr, escapeHtml } from '../../shared/text.js';
import { OUTLINE_INDENT_STEP } from '../../shared/constants.js';
import { iconSvg } from '../../shared/icons/index.js';
import { createFloatingFeedback } from '../../shared/floating-feedback-dom.js';

const feedbackByRoot = new WeakMap();
export function alignOutlineNestedText(root) {
  const rows = Array.from(root?.querySelectorAll?.('.csw-outline-row[data-outline-id]') || []);
  const numberedAncestors = [];
  rows.forEach((row) => {
    const level = Math.max(0, Number(row.dataset.level) || 0);
    while (numberedAncestors.length && numberedAncestors.at(-1).level >= level)
      numberedAncestors.pop();

    const ancestor = numberedAncestors.at(-1);
    if (row.dataset.numbered === 'true') {
      row.style.removeProperty('--csw-outline-hanging-indent');
      const prefix = row.querySelector('.csw-outline-prefix');
      numberedAncestors.push({
        level,
        width: parseFloat(getComputedStyle(prefix).width) || 0,
      });
      return;
    }

    // 编号与圆点共用首列，子项只需补齐两者的宽度差。
    if (ancestor)
      row.style.setProperty(
        '--csw-outline-hanging-indent',
        `calc(${ancestor.width - OUTLINE_INDENT_STEP}px - var(--csw-outline-marker-width))`,
      );
    else row.style.removeProperty('--csw-outline-hanging-indent');
  });
}

export function outlineHtml(snapshot) {
  const manual = snapshot.outlinePinnedTurnKey ?? snapshot.outlineHistorical;
  const source = manual
    ? `<div class="csw-outline-source"><button type="button" data-outline-latest>${tr('恢复自动跟随')}</button></div>`
    : '';
  if (snapshot.outlineStatus === 'pending' && !snapshot.outlineItems.length) {
    return `${source}<div class="csw-progress" data-kind="outline" role="status" aria-label="${tr('正在刷新大纲…')}">
        <span class="csw-progress-ring" aria-hidden="true">
          <svg class="csw-outline-progress-arc" viewBox="0 0 18 18" focusable="false">
            <path d="M3.343 3.343A8 8 0 0 1 14.657 3.343" fill="none" stroke="currentColor" stroke-width="2">
              <animateTransform attributeName="transform" type="rotate" from="0 9 9" to="360 9 9" dur="0.82s" repeatCount="indefinite"/>
            </path>
          </svg>
        </span>
      </div>`;
  }
  if (!snapshot.outlineItems.length) {
    const notice = outlineNotice(snapshot);
    if (notice || snapshot.outlineStatus === 'idle') return source;
    return `${source}<div class="csw-empty" data-kind="outline" role="status">
        <div class="csw-empty-title">${tr('这条回答没有可导航的章节。')}</div>
      </div>`;
  }
  return `<div class="csw-outline-view">${source}
      <div class="csw-outline-list" role="list">${snapshot.outlineItems
        .map((item) => {
          const displayLevel = item.displayLevel ?? 0;
          const numberPrefix = item.numberPrefix || '';
          const labelText = item.labelText || item.text;
          return `
        <div role="listitem"><button class="csw-outline-row" type="button" data-outline-id="${escapeAttr(item.id)}" data-level="${displayLevel}" data-numbered="${numberPrefix ? 'true' : 'false'}" aria-label="${escapeAttr(item.text)}" style="--csw-outline-indent:${Math.min(3, Math.max(0, displayLevel)) * OUTLINE_INDENT_STEP}px">
          ${
            numberPrefix
              ? `<span class="csw-outline-prefix" aria-hidden="true">${escapeHtml(numberPrefix)}</span>`
              : '<span class="csw-outline-heading-marker" aria-hidden="true"></span>'
          }
          <span class="csw-outline-label">${escapeHtml(labelText)}</span>
        </button></div>
      `;
        })
        .join('')}
      </div>
      <div class="csw-outline-toolbar" role="toolbar" aria-label="${tr('本轮导航')}">
        <button class="csw-outline-nav-button" type="button" data-outline-anchor="start" aria-label="${tr('定位到本轮开头')}">${iconSvg('turn-start')}</button>
        <button class="csw-outline-nav-button" type="button" data-outline-anchor="end" aria-label="${tr('定位到本轮结尾')}">${iconSvg('turn-end')}</button>
      </div>
    </div>`;
}

function outlineNotice(snapshot) {
  if (snapshot.association?.available === false) return tr('关联聊天暂不可用，请回到关联聊天。');
  if (snapshot.outlineStatus === 'unavailable') return tr('所选回复未显示，请滚动到原文。');
  if (snapshot.outlineStatus === 'error') return tr('大纲暂不可用，点击刷新大纲重试。');
  return '';
}

export function destroyOutlineFeedback(root) {
  feedbackByRoot.get(root)?.view.destroy();
  feedbackByRoot.delete(root);
}

function syncOutlineFeedback(root, snapshot, message) {
  let feedback = feedbackByRoot.get(root);
  if (!message) {
    if (feedback?.key) {
      feedback.view.hide();
      feedback.key = '';
    }
    return;
  }
  if (!root.isConnected) return;
  if (!feedback) {
    if (
      root.matches('.csw-workbench-pane') &&
      !root.closest('dialog[open], [data-feedback-host], .feature-view')
    ) {
      if (getComputedStyle(root).position === 'static') root.style.position = 'relative';
      root.setAttribute('data-feedback-host', '');
    }
    const view = createFloatingFeedback(root);
    const text = root.ownerDocument.createElement('p');
    text.setAttribute('role', 'status');
    view.content.append(text);
    feedback = { view, text, key: '' };
    feedbackByRoot.set(root, feedback);
  }
  const context = snapshot.outlineContext || snapshot.context;
  const key = JSON.stringify([
    snapshot.viewToken,
    context?.assistantMessageId,
    snapshot.outlineError,
    message,
  ]);
  if (key === feedback.key) return;
  feedback.key = key;
  feedback.text.textContent = message;
  feedback.view.show();
}

export function attachOutlineEvents(root, command) {
  root
    .querySelector('[data-outline-latest]')
    ?.addEventListener('click', () => command('outline-latest', {}));
  root.querySelectorAll('[data-outline-id]').forEach((button) => {
    button.addEventListener('click', () =>
      command('outline-jump', { id: button.dataset.outlineId }),
    );
  });
  root.querySelectorAll('[data-outline-anchor]').forEach((button) => {
    button.addEventListener('click', () =>
      command('outline-anchor', { anchor: button.dataset.outlineAnchor }),
    );
  });
}

export function syncOutlineAvailability(root, snapshot, disabled = false) {
  const notice = outlineNotice(snapshot);
  const pending = snapshot.outlineStatus === 'pending';
  const list = root.querySelector('.csw-outline-list');
  if (pending) list?.setAttribute('aria-busy', 'true');
  else list?.removeAttribute('aria-busy');
  syncOutlineFeedback(root, snapshot, notice);
  root.querySelectorAll('[data-outline-id],[data-outline-anchor]').forEach((button) => {
    button.disabled = disabled || !!notice || pending || snapshot.outlineSourceAvailable === false;
  });
}
