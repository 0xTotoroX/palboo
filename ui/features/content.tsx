import { useLocale } from '../shared/use-locale';
import { tr } from '../shared/i18n.js';
/* [INPUT]: Feature identity, business envelope, guarded transport, reading state and optional header slot.
 * [OUTPUT]: Shared feature views, delegation setup, guarded actions and scoped model and board recovery.
 * [POS]: Fixed feature composition; persistence and validation remain in existing services.
 * [PROTOCOL]: Keep AGENTS.md in this module in sync. */
import { useCallback, useRef } from 'react';
import { BotsView, type BotState } from './bots/view';
import { GitHistoryFeature, type GitProjection, type GitSession } from './git-history/feature';
import { SitesView } from './sites/view';
import type { SiteState } from '../shared/web-library';
import type { BotReply } from './bots/messages';
import { ProgressOutline } from './task-progress/view';
import type { ProgressState } from './task-progress/state';
import { Board } from './board/app';
import { TerminologyView, type TermData } from './terminology';
import type { TaskRequest, TaskState } from './board/api';
import { ModelView, type ModelState } from './model/view';
import { ModelActionError, modelNotice, type ModelAction } from './model/feedback';
import { ProjectedContent } from './projected';
import type { PanelSnapshot, PanelCommand, CommandResult } from '../shared/contracts';
import type { FeatureId, Reading } from '../shared/features';
import { quickPromptToken } from '../shared/quick-prompts.js';
export type FeatureData = { snapshot?: unknown; [key: string]: unknown };
export type FeatureCall = <T>(
  op: string,
  data?: Record<string, unknown>,
  signal?: AbortSignal,
) => Promise<T>;
export type FeatureOperation = <T>(fn: () => Promise<T>, propagate?: boolean) => Promise<T | null>;

export async function requestModelAction(
  call: FeatureCall,
  update: (state: FeatureData) => void,
  source: string | undefined,
  data: unknown,
  action: ModelAction,
) {
  let response: ModelState & { result?: { status: string; message: string } };
  try {
    response = await call('action', { data, action });
  } catch (error) {
    throw new ModelActionError(modelNotice(String(error), action, undefined, source));
  }
  update(response);
  const result = response.result;
  if (result && result.status !== 'success')
    throw new ModelActionError(modelNotice(result.message, action, result.status, source));
  if (action === 'refresh' && ['unavailable', 'conflict'].includes(response.snapshot.status))
    throw new ModelActionError(modelNotice(response.snapshot.message, action, undefined, source));
  return response;
}

export function contentToken(id: FeatureId, value: FeatureData) {
  if (!['outline', 'next'].includes(id) || !value.snapshot) return null;
  const snapshot = value.snapshot as PanelSnapshot;
  return `${snapshot.viewToken}:${id === 'outline' ? snapshot.outlineToken : snapshot.promptToken}`;
}
export function FeatureContent({
  id,
  reading,
  value,
  locked,
  connected,
  call,
  operation,
  isModelSnapshotCurrent,
  update,
  headerActions,
  refreshIdentity,
  lastBoardRead,
  gitSession,
  inlinePluginSetup,
  hasNotice = false,
}: {
  hasNotice?: boolean;
  inlinePluginSetup?: boolean;
  headerActions?: HTMLElement;
  refreshIdentity?: () => Promise<void>;
  lastBoardRead?: number;
  gitSession?: GitSession;
  id: FeatureId;
  reading: Reading;
  value: FeatureData | null;
  locked: boolean;
  connected: boolean;
  call: FeatureCall;
  operation: FeatureOperation;
  isModelSnapshotCurrent: () => boolean;
  update: (value: FeatureData) => void;
}) {
  useLocale();
  const latestValue = useRef(value);
  latestValue.current = value;
  const execute = useRef(operation);
  execute.current = operation;
  const taskRequest: TaskRequest = useCallback(
    async <T,>(path: string, data?: unknown): Promise<T> => {
      // 看板只在命令收尾通过此处回读修订；和写入一样挡住迟到的被动投影。
      const result = await execute.current(
        () => (path === 'tasks/state' ? call<T>('read') : call<T>('action', { data })),
        true,
      );
      if (result === null) throw Error(tr('功能正在交接，请稍后重试'));
      return result;
    },
    [call],
  );
  if (!value && !connected && id !== 'git-history' && id !== 'board') return null;
  if (id === 'git-history')
    return (
      <GitHistoryFeature
        state={value as GitProjection | null}
        connected={connected}
        locked={locked}
        call={call}
        refreshIdentity={refreshIdentity}
        session={gitSession}
        reading={reading}
        headerActions={headerActions}
      />
    );
  if (id === 'bots')
    return (
      <BotsView
        inlineSetup={inlinePluginSetup}
        setupPlugin={(setup) => operation(() => call('setup-plugin', { setup }))}
        reading={reading}
        readReply={async (identity) => {
          const result = await call<{ reply: BotReply }>('action', {
            data: { action: 'latest-reply', ...identity },
          });
          return result.reply;
        }}
        headerActions={headerActions}
        state={(value as unknown as BotState) ?? { snapshot: null }}
        disabled={locked || !connected}
        openDisabled={locked}
        openApp={() => {
          void operation(() => call('action', { data: { action: 'open-app' } }));
        }}
        action={(data) => {
          void operation(async () => {
            const result = await call<FeatureData>('action', { data });
            update(result);
            return result;
          });
        }}
      />
    );
  if (id === 'sites')
    return (
      <SitesView
        state={value as SiteState | null}
        hasNotice={hasNotice}
        disabled={locked || !connected}
        reading={reading}
        open={async (id) => {
          const result = await operation(() => call('action', { data: { id } }), true);
          if (!result) throw Error(tr('功能正在交接，请稍后重试'));
        }}
      />
    );
  if (id === 'terms')
    return value ? (
      <TerminologyView
        headerActions={headerActions}
        state={value as unknown as TermData}
        reading={reading}
        locked={locked || !connected}
        action={(data) =>
          operation(
            async () => {
              const result = await call<FeatureData>('action', { data });
              update(result);
              return result;
            },
            ['favorite', 'unfavorite', 'master', 'restore'].includes(String(data.action)),
          )
        }
      />
    ) : (
      <p className="feature-placeholder">{tr('正在读取术语…')}</p>
    );
  if (id === 'task-progress')
    return (
      <ProgressOutline
        state={value as ProgressState | null}
        reading={reading.progress ?? (reading.progress = [])}
        disclosure={(reading.progressDisclosure ??= {})}
        locked={locked || !connected}
        guide={(data) =>
          operation(async () => {
            const scope = value?.scope;
            if (!scope) return null;
            await call<ProgressState>('action', { data: { ...data, scope } });
            // Apply only a fresh host-validated read. An action can finish after switching chats.
            return true;
          }, true)
        }
      />
    );
  if (id === 'board')
    return (
      <Board
        headerActions={headerActions}
        locked={locked}
        suppliedState={value as TaskState | null}
        lastReadAt={lastBoardRead}
        refreshSource={refreshIdentity}
        connectionError={
          connected ? undefined : tr('服务暂时没有响应，请检查 Palboo 是否正在运行。')
        }
        request={taskRequest}
        embedded
        view={reading.board ?? (reading.board = { search: '', stage: 'todo', tab: 'board' })}
      />
    );
  if (id === 'model')
    return value ? (
      <ModelView
        headerActions={headerActions}
        hasNotice={hasNotice}
        state={value as unknown as ModelState}
        reading={reading}
        busy={locked || !connected}
        isSnapshotCurrent={isModelSnapshotCurrent}
        action={(data, action) =>
          operation(() =>
            requestModelAction(
              call,
              update,
              (value as unknown as ModelState).snapshot.source,
              data,
              action,
            ),
          )
        }
      />
    ) : (
      <p className="feature-placeholder" role="status">
        {tr('正在读取模型…')}
      </p>
    );
  const snapshot = value?.snapshot as PanelSnapshot | undefined;
  if (!snapshot && hasNotice) return null;
  if (!snapshot)
    return (
      <p className="feature-placeholder" role="status">
        {tr('等待 Codex 连接…')}
      </p>
    );
  const enabled =
    id === 'outline'
      ? snapshot.settings.answerOutlineEnabled
      : id === 'prompts'
        ? snapshot.settings.quickPromptsEnabled
        : snapshot.settings.enabled;
  async function command(kind: PanelCommand['kind'], extra: Partial<PanelCommand> = {}) {
    if (!connected || !snapshot) return;
    const data = {
      kind,
      instanceId: snapshot.instanceId,
      viewToken: snapshot.viewToken,
      context: snapshot.context,
      promptToken: snapshot.promptToken,
      quickPromptToken: snapshot.quickPromptToken,
      outlineToken: snapshot.outlineToken,
      ...extra,
    };
    await operation(async () => {
      const result = await call<CommandResult>('action', { data });
      if (!result.ok) throw Error(result.message || tr('操作未完成'));
    });
  }
  return (
    <>
      {!enabled && connected && <p role="status">{tr('功能已停用，可在设置中重新开启。')}</p>}
      <ProjectedContent
        headerActions={headerActions}
        id={id}
        snapshot={snapshot}
        reading={reading}
        disabled={
          locked ||
          !connected ||
          !enabled ||
          (id !== 'prompts' &&
            !(id === 'outline' && snapshot.outlineHistorical) &&
            snapshot.scanBusy) ||
          snapshot.association?.available === false
        }
        command={command}
        saveQuickPrompts={
          id === 'prompts'
            ? async (quickPrompts, expectedRevision) => {
                const result = await operation(
                  () =>
                    call<PanelSnapshot['settings']>('action', {
                      action: 'quick-prompts',
                      data: { quickPrompts, expectedRevision },
                    }),
                  true,
                );
                if (!result) throw Error(tr('功能正在交接，请稍后重试'));
                const current = latestValue.current;
                const projected = current?.snapshot as PanelSnapshot | undefined;
                if (
                  projected &&
                  projected.settings.configurationRevision <= result.configurationRevision
                )
                  update({
                    ...current,
                    snapshot: {
                      ...projected,
                      settings: result,
                      quickPromptToken: quickPromptToken(result),
                    },
                  });
                return result;
              }
            : undefined
        }
      />
    </>
  );
}
