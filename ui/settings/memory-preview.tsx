// [INPUT]: 预览可见性与本地示例。
// [OUTPUT]: 展开示例原话，展示跨 Agent 查找结果。
// [POS]: 仅设置页使用，无历史读取和设置写入。
// [PROTOCOL]: 变更时核对 settings/AGENTS.md。
import { useRef, useState } from 'react';
import { tr } from '../shared/i18n.js';
import { usePreviewDemo } from './use-preview-demo';

export function MemoryPreview({ demo }: { demo: boolean }) {
  const root = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  usePreviewDemo(root, 'cross-agent-memory', demo);
  return (
    <div ref={root} className="preview-memory">
      <p>{tr('昨天在 Antigravity 里定的发布日是哪天？')}</p>
      <p>{tr('定在周五，周四先完成测试。')}</p>
      <button
        className="codex-plan-pill"
        type="button"
        data-memory-source
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {tr('Antigravity · 发布计划')}
        <span aria-hidden>{open ? '⌃' : '⌄'}</span>
      </button>
      {open && <blockquote>{tr('周四测完，周五发布。')}</blockquote>}
    </div>
  );
}
