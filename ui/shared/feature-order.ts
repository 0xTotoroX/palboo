/* Shared feature page keys and display order for the public feature tour. */
export const featurePageOrder = [
  'outline',
  'next',
  'terminology',
  'prompts',
  'prompt-enhancement',
  'model-control',
  'board',
  'task-progress',
  'agent-delegation',
  'git-history',
  'sites',
  'bots',
  'chat-archive',
] as const;

export type FeaturePage = (typeof featurePageOrder)[number];
