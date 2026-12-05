/* Display order for settings navigation, switches and the public feature tour. */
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
