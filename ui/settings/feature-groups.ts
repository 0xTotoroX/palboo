/* Settings directory and overview share their reading order. */
import { tr } from '../shared/i18n.js';
import { featureIcons } from '../shared/features';
import type { FeaturePage } from '../shared/feature-order';

export type SettingsFeaturePage =
  Exclude<FeaturePage, 'bots'> | 'codex-update-plan' | 'cross-agent-memory';

const sideChatSwitches = [
  {
    field: 'sideChatHandoffEnabled',
    id: 'settings-side-chat-handoff-enabled',
    icon: 'side-chat-handoff',
    get title() {
      return tr('带回原主聊天');
    },
  },
  {
    field: 'sideChatIndependentEnabled',
    id: 'settings-side-chat-independent-enabled',
    icon: 'side-chat-independent',
    get title() {
      return tr('创建独立聊天');
    },
  },
] as const;

export const settingsFeatureGroups = [
  {
    get title() {
      return tr('对话与模型');
    },
    pages: ['prompts', 'prompt-enhancement', 'next', 'model-control'],
    switches: sideChatSwitches,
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
    pages: ['board', 'agent-delegation', 'codex-update-plan', 'cross-agent-memory'],
  },
  {
    get title() {
      return tr('历史记录');
    },
    pages: ['git-history', 'chat-archive'],
  },
] satisfies {
  readonly title: string;
  pages: SettingsFeaturePage[];
  switches?: typeof sideChatSwitches;
}[];

/** Standing feature destinations in the sidebar / compact folder.
 * 1:1 with Feature switches: every feature detail page stays listed under the same group and order.
 * Switch-only rows (side-chat handoff / independent chat) do not invent pages. */
export const settingsFeatureSidebarPages = settingsFeatureGroups.flatMap((group) => group.pages);

export const overviewIcons = {
  prompts: featureIcons.prompts,
  'prompt-enhancement': 'prompt-improve',
  next: featureIcons.next,
  'model-control': featureIcons.model,
  outline: featureIcons.outline,
  terminology: featureIcons.terms,
  sites: featureIcons.sites,
  board: featureIcons.board,
  'agent-delegation': featureIcons.bots,
  'codex-update-plan': 'feature-progress',
  'cross-agent-memory': 'chats',
  'chat-archive': 'history',
  'git-history': featureIcons['git-history'],
} satisfies Record<SettingsFeaturePage, string>;
