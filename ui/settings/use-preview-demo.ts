/* [INPUT]: One isolated preview surface, feature and visibility.
 * [OUTPUT]: One guided action, cancelled as soon as the visitor takes over.
 * [POS]: Shared by settings and the public feature tour. Never targets the settings form. */
import { useEffect, useRef, type RefObject } from 'react';
import type { SettingsPage } from './settings-outline';

const targets = {
  outline: '.csw-outline-row[data-outline-id]',
  next: '.csw-row[data-index="0"]',
  terms: '.term-brick,button[data-refresh="terms"]',
  prompts: '[data-quick-prompt="0"]',
  prompt: 'button',
  model: '[data-model][aria-pressed="false"],[data-chatgpt-model][aria-pressed="false"]',
  board: '.task-list-toggle[aria-checked="false"]',
  'agent-delegation': '.palboo-bot-select',
  'git-history': 'button[data-commit]',
  'cross-agent-memory': 'button[data-memory-source]',
  'codex-update-plan': '[data-codex-plan-step="2"]',
  sites: '.reader-sidebar button[data-note-id="reading-tool.md"],.sites-view li button',
  'chat-archive': '.feature-archive-example .archive-session-row[aria-expanded="false"]',
};
type Demo = keyof typeof targets;
export const settingsDemos: Partial<Record<SettingsPage, Demo>> = {
  outline: 'outline',
  next: 'next',
  terminology: 'terms',
  prompts: 'prompts',
  'prompt-enhancement': 'prompt',
  'model-control': 'model',
  board: 'board',
  'agent-delegation': 'agent-delegation',
  bots: 'agent-delegation',
  'git-history': 'git-history',
  'codex-update-plan': 'codex-update-plan',
  'cross-agent-memory': 'cross-agent-memory',
  sites: 'sites',
  'chat-archive': 'chat-archive',
};

function demoTarget(root: HTMLElement, id: Demo) {
  const scene = root.querySelector('.preview-scene[data-active="true"]') ?? root;
  const host = scene.querySelector(
    '[data-settings-feature],[data-real-feature],palboo-git-history,[data-palboo-prompt]',
  );
  const surface = host?.shadowRoot ?? scene;
  // In the live task preview, animate the disclosure icon without clicking or editing a title.
  const selector =
    id === 'board' && scene.querySelector('[data-preview-source="current"]')
      ? '.board-group-fold,.board-list-toggle,.task-section-fold'
      : targets[id];
  const buttons = [...surface.querySelectorAll<HTMLElement>(selector)].filter(
    (button) =>
      button.getClientRects().length && !button.matches(':disabled,[aria-disabled="true"]'),
  );
  if (id === 'outline') return buttons[1] ?? buttons[0];
  if (id === 'model')
    return (
      buttons.find((b) => b.dataset.reasoning === 'high' && b.dataset.model === 'example-b') ??
      buttons[0]
    );
  return buttons[0];
}

export function usePreviewDemo(
  ref: RefObject<HTMLElement | null>,
  id: Demo | undefined,
  active: boolean,
) {
  const visited = useRef(new Set<Demo>());
  useEffect(() => {
    const root = ref.current;
    if (!root || !id || !active || visited.current.has(id)) return;
    const motion = matchMedia('(prefers-reduced-motion: reduce)');
    let timer: number | undefined;
    let animation: Animation | undefined;
    let visible = false;
    const stop = () => {
      window.clearTimeout(timer);
      animation?.cancel();
    };
    const takeOver = () => {
      visited.current.add(id);
      stop();
    };
    const run = () => {
      const button = demoTarget(root, id);
      if (!button) return;
      animation = button.animate(
        [{ opacity: 1 }, { opacity: 0.48, scale: '.97' }, { opacity: 1 }],
        { duration: 260, easing: 'ease-in-out' },
      );
      animation.onfinish = () => {
        if (
          visited.current.has(id) ||
          !button.isConnected ||
          document.hidden ||
          motion.matches ||
          !visible
        )
          return;
        visited.current.add(id);
        // Live selections and disclosure state belong to the user. The target can be inside a shadow root.
        if (id === 'board' && root.querySelector('[data-preview-source="current"]')) return;
        if (id !== 'model' || !button.closest('[data-preview-source="current"]')) button.click();
      };
    };
    const schedule = () => {
      stop();
      if (visible && !motion.matches && !document.hidden && !visited.current.has(id))
        timer = window.setTimeout(run, 1000);
    };
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      schedule();
    });
    observer.observe(root);
    const events = ['pointerdown', 'focusin', 'keydown', 'input', 'dragstart', 'wheel'];
    events.forEach((event) => root.addEventListener(event, takeOver, true));
    document.addEventListener('visibilitychange', schedule);
    motion.addEventListener('change', schedule);
    return () => {
      visible = false;
      stop();
      observer.disconnect();
      events.forEach((event) => root.removeEventListener(event, takeOver, true));
      document.removeEventListener('visibilitychange', schedule);
      motion.removeEventListener('change', schedule);
    };
  }, [ref, id, active]);
}
