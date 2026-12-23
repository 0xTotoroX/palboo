import { useRef, useState } from 'react';
import { usePreviewDemo } from './use-preview-demo';
import { useLocale } from '../shared/use-locale';
import { tr } from '../shared/i18n.js';

/* [INPUT]: 示例步骤与减少动效偏好。
 * [OUTPUT]: 还原 ChatGPT 桌面端原生 update_plan 浮层卡片与底部步骤胶囊，点击仅切换本地演示状态。
 * [POS]: 设置页详情独立预览组件，不读写本机 Codex 配置或订阅外部状态。
 * [PROTOCOL]: 变更时更新此头部，并同步 settings/AGENTS.md。 */

const sampleSteps = ['整理目标与改动范围', '实现修改并补充测试', '验证结果并整理说明'] as const;

type StepStatus = 'completed' | 'in_progress' | 'pending';

function StepIcon({ status }: { status: StepStatus }) {
  if (status === 'completed') {
    return (
      <svg
        className="codex-plan-icon is-completed"
        viewBox="0 0 16 16"
        width="16"
        height="16"
        aria-hidden="true"
      >
        <circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" strokeWidth="1.4" />
        <path
          d="M5.25 8.15 7.1 10l3.7-3.85"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (status === 'in_progress') {
    return (
      <svg
        className="codex-plan-icon is-progress"
        viewBox="0 0 16 16"
        width="16"
        height="16"
        aria-hidden="true"
      >
        <circle
          cx="8"
          cy="8"
          r="6.25"
          fill="none"
          stroke="currentColor"
          strokeOpacity="0.24"
          strokeWidth="1.5"
        />
        <path
          d="M8 1.75a6.25 6.25 0 0 1 6.25 6.25"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  return (
    <svg
      className="codex-plan-icon is-pending"
      viewBox="0 0 16 16"
      width="16"
      height="16"
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  );
}

export function CodexUpdatePlanPreview({ demo = false }: { demo?: boolean }) {
  useLocale();
  const root = useRef<HTMLDivElement>(null);
  usePreviewDemo(root, 'codex-update-plan', demo);
  // activeStep === sampleSteps.length means all steps are completed.
  const [activeStep, setActiveStep] = useState(1);
  const [open, setOpen] = useState(true);
  const total = sampleSteps.length;
  const completedAll = activeStep >= total;

  function statusFor(index: number): StepStatus {
    if (completedAll || index < activeStep) return 'completed';
    if (index === activeStep) return 'in_progress';
    return 'pending';
  }

  function selectStep(index: number) {
    setActiveStep((current) => {
      if (index === total - 1 && current === total - 1) return total;
      return index;
    });
  }

  const pillLabel = completedAll
    ? tr('已完成 {{total}} / {{total}} 步', { total })
    : tr('第 {{current}} / {{total}} 步', { current: activeStep + 1, total });

  return (
    <div ref={root} className="preview-codex-plan" aria-label={tr('Codex 步骤清单演示')}>
      {open && (
        <ul className="codex-plan-card" data-codex-plan-card>
          {sampleSteps.map((label, index) => {
            const status = statusFor(index);
            return (
              <li key={label}>
                <button
                  type="button"
                  className="codex-plan-step"
                  data-codex-plan-step={index}
                  data-status={status}
                  aria-current={status === 'in_progress' ? 'step' : undefined}
                  onClick={() => selectStep(index)}
                >
                  <StepIcon status={status} />
                  <span>{tr(label)}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <button
        type="button"
        className="codex-plan-pill"
        data-codex-plan-pill
        aria-expanded={open}
        aria-label={`${tr('展开或收起步骤清单')} · ${pillLabel}`}
        onClick={() => setOpen((current) => !current)}
      >
        <StepIcon status={completedAll ? 'completed' : 'in_progress'} />
        <span>{pillLabel}</span>
      </button>
    </div>
  );
}
