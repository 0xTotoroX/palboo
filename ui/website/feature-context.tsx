/* [INPUT]: Portfolio samples and the settings feature preview's optional example contract.
 * [OUTPUT]: Real chat features with synthetic context and persistent in-memory state.
 * [POS]: Website-only adaptation. No host, model or settings writes; drafts and task edits stay mounted.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。 */
import { useState } from 'react';
import type { FeaturePreviewExample } from '../settings/feature-preview';
import { FeatureChatPreview } from '../settings/feature-chat-preview';
import type { EditableSettings } from '../settings/api';
import { tr } from '../shared/i18n.js';
import { useLocale } from '../shared/use-locale';
import {
  createPortfolioTasks,
  portfolioBotAction,
  portfolioBots,
  portfolioProjection,
  portfolioQuestion,
  portfolioSections,
  portfolioTerms,
  readPortfolioReply,
} from './feature-examples';

export function FeatureContentExample({
  id,
  form,
  active,
  delegation = false,
}: {
  id: 'outline' | 'next' | 'prompts' | 'terms' | 'board' | 'bots' | 'task-progress';
  form: EditableSettings;
  active: boolean;
  delegation?: boolean;
}) {
  useLocale();
  const [taskRequest] = useState(() => (id === 'board' ? createPortfolioTasks() : undefined));
  const example: FeaturePreviewExample = {
    projection: portfolioProjection,
    taskRequest,
    ...(id === 'terms' ? { terms: portfolioTerms() } : {}),
    ...(id === 'bots'
      ? {
          bots: portfolioBots(delegation),
          readBotReply: readPortfolioReply,
          botAction: portfolioBotAction,
        }
      : {}),
  };
  return (
    <div className={`feature-example feature-${id}-example`}>
      <FeatureChatPreview
        id={id}
        form={form}
        view={null}
        tasks={null}
        mode="example"
        active={active}
        example={example}
        progress={
          id === 'task-progress'
            ? {
                revision: 1,
                runs: [
                  {
                    runId: 'portfolio',
                    threadId: 'website-demo',
                    goal: tr('作品集方案'),
                    summary: '',
                    completed: false,
                    archived: false,
                    modules: [
                      {
                        id: 'navigation',
                        title: tr('核对作品集导航'),
                        status: 'done',
                        owner: '',
                        step: '',
                        changes: [],
                      },
                      {
                        id: 'layout',
                        title: tr('比较项目卡片的布局'),
                        status: 'running',
                        owner: '',
                        step: tr('核对移动端卡片间距'),
                        changes: [],
                      },
                      {
                        id: 'review',
                        title: tr('检查移动端'),
                        status: 'blocked',
                        owner: '',
                        step: tr('等待窄屏截图'),
                        changes: [{ reason: tr('导航在窄屏换行'), step: tr('先检查导航换行位置') }],
                        next: { title: tr('整理移动端交互细节'), deferred: false, edited: false },
                      },
                    ],
                  },
                ],
              }
            : undefined
        }
        question={portfolioQuestion()}
        sections={id === 'terms' ? undefined : portfolioSections()}
      />
    </div>
  );
}
