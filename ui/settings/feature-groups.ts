/* Settings directory and overview share their reading order. */
import { tr } from '../shared/i18n.js';
import type { FeaturePage } from '../shared/feature-order';

export const settingsFeatureGroups = [
  {
    get title() {
      return tr('对话与模型');
    },
    pages: ['prompts', 'prompt-enhancement', 'next', 'model-control'],
  },
  {
    get title() {
      return tr('阅读与理解');
    },
    pages: ['outline', 'terminology', 'sites'],
  },
  {
    get title() {
      return tr('任务与协作');
    },
    pages: ['board', 'task-progress', 'agent-delegation'],
  },
  {
    get title() {
      return tr('历史记录');
    },
    pages: ['chat-archive', 'git-history'],
  },
] satisfies { readonly title: string; pages: Exclude<FeaturePage, 'bots'>[] }[];
