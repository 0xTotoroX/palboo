import { tr } from '../../shared/i18n.js';
/* [INPUT]: Outline projection and guarded navigation callback.
 * [OUTPUT]: Borderless dotted outline rows and navigation; source availability updates controls in place without replacing cached rows.
 * [POS]: Content only; Codex parsing and scrolling stay in the adapter.
 * [PROTOCOL]: Keep features/outline/AGENTS.md in sync. */
import { escapeAttr, escapeHtml, normalizeText } from '../../shared/text.js';
import { OUTLINE_INDENT_STEP, FRIENDLY_BRIDGE_ERRORS } from '../../shared/constants.js';
import { iconSvg } from '../../shared/icons/index.js';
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
        width: Math.max(
          0,
          (prefix ? parseFloat(getComputedStyle(prefix).width) || 0 : 0) +
            (parseFloat(getComputedStyle(row).columnGap) || 0) -
            OUTLINE_INDENT_STEP,
        ),
      });
      return;
    }

    row.style.setProperty('--csw-outline-hanging-indent', ancestor ? `${ancestor.width}px` : '0px');
  });
}

export function outlineHtml(snapshot) {
  const source = snapshot.outlineHistorical
    ? `<div class="csw-outline-source"><button type="button" data-outline-latest>${tr('跟随最新回答')}</button></div>`
    : '';
  if (snapshot.outlineStatus === 'pending' && !snapshot.outlineItems.length) {
    return `${source}<div class="csw-progress" data-kind="outline" role="status" aria-label="${tr('回答完成后显示大纲')}">
        <span class="csw-progress-ring" aria-hidden="true">
          <svg class="csw-outline-progress-arc" viewBox="0 0 18 18" focusable="false">
            <path d="M3.343 3.343A8 8 0 0 1 14.657 3.343" fill="none" stroke="currentColor" stroke-width="2">
              <animateTransform attributeName="transform" type="rotate" from="0 9 9" to="360 9 9" dur="0.82s" repeatCount="indefinite"/>
            </path>
          </svg>
        </span>
        <span class="csw-progress-copy"><span class="csw-progress-title">${tr('回答完成后显示大纲')}</span></span>
      </div>`;
  }
  if (snapshot.outlineStatus === 'error') {
    return `${source}<div class="csw-empty" data-kind="outline">
        <div class="csw-empty-title">${escapeHtml(outlineErrorTitle(snapshot.outlineError))}</div>
      </div>`;
  }
  if (!snapshot.outlineItems.length) {
    return `${source}<div class="csw-empty" data-kind="outline">
        <div class="csw-empty-title">${tr(snapshot.outlineStatus === 'unavailable' ? '所选回复未显示，请滚动到原文。' : snapshot.outlineStatus === 'idle' ? '等待回答' : '暂无可导航章节')}</div>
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
          <span class="csw-outline-heading-marker" aria-hidden="true"></span>
          <span class="csw-outline-prefix" aria-hidden="true">${escapeHtml(numberPrefix)}</span>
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

function outlineErrorTitle(error = '') {
  const text = normalizeText(error);
  if (/找不到对应的小节/i.test(text)) return tr('找不到对应内容，刷新后再试');
  return (
    FRIENDLY_BRIDGE_ERRORS.find((item) => item.pattern.test(text))?.title ||
    tr('大纲暂不可用，稍后重试')
  );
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
  const unavailable = snapshot.outlineStatus === 'unavailable';
  root.querySelectorAll('[data-outline-id],[data-outline-anchor]').forEach((button) => {
    button.disabled = disabled || unavailable;
    button.title = unavailable ? tr('所选回复未显示，请滚动到原文。') : '';
  });
}
