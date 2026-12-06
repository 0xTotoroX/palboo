/* [INPUT]: Model snapshot or action feedback from the existing host and local service.
 * [OUTPUT]: Localized recovery guidance for the model panel and read-only refresh affordances.
 * [POS]: Presentation boundary. Host diagnostics and the model write protocol stay intact.
 * [PROTOCOL]: Keep model/AGENTS.md in sync. */
import { tr } from '../../shared/i18n.js';
import { FloatingFeedback } from '../../shared/floating-feedback';

export type ModelAction = 'apply' | 'refresh' | 'preferences';
type Recovery = 'refresh' | 'verify' | 'reload';
export type ModelNotice = { message: string; recovery?: Recovery };

const openChat: ModelNotice = { message: '请打开带有模型菜单的聊天。' };
const refresh: ModelNotice = { message: '请刷新列表后重新选择。', recovery: 'refresh' };
const verify: ModelNotice = { message: '模型设置可能未完全生效。', recovery: 'verify' };
const checkChat: ModelNotice = { message: '请在 ChatGPT 的模型菜单中核对模型和回答档位。' };

const reasons: ReadonlyArray<readonly [ModelNotice, readonly string[]]> = [
  [
    openChat,
    ['无法唯一确认聊天身份与输入框，请选择目标聊天', '尚未连接可操作的聊天', '目标不可用'],
  ],
  [
    { message: '无法连接 Codex。请在「设置 → 系统 → Codex 连接」查看状态。' },
    [
      '尚未连接 Codex',
      '尚未连接 Codex；请先在设置中连接宿主',
      '宿主模型连接暂不可用，请稍后刷新',
      '适配器已销毁',
    ],
  ],
  [
    refresh,
    [
      '聊天来源已过期，请刷新后重试',
      '目标聊天或 DOM 已变化',
      '目标身份或 DOM 已替换',
      '连接已变化，请重新核对当前聊天',
      '连接已变化，操作已停止',
      '连接已变化，旧操作结果不再适用于当前聊天',
      '暂未读取到模型，请刷新重试',
      '未收到官方模型列表，请稍后重新刷新',
      '官方 {{section}} 菜单不可用',
      '官方控件已失效',
      '官方模型选择已禁用',
      '官方模型能力已变化',
      '官方配置已变化，请刷新后重试',
      '目标或修订号已过期，请刷新后重试',
    ],
  ],
  [
    { message: '关闭 Codex 中打开的菜单，再选模型。' },
    ['另一个官方菜单仍然打开，请先关闭该菜单再选择模型'],
  ],
  [
    { message: '请先关闭其他独立的模型切换工具。' },
    [
      'Model Deck 正在运行',
      'Model Deck 正在运行，请显式关闭后重试',
      '独立的模型切换工具正在运行',
      '独立的模型切换工具正在运行，请关闭后重试',
    ],
  ],
  [
    { message: '该选项不可用，请换一个。' },
    [
      '完整配置不受官方能力支持，未做任何修改',
      '官方 {{section}} 选项不存在、重复、锁定或被禁用',
      '官方推理滑块不可用',
      '官方推理档位不可达',
      '官方超快选项不可用',
    ],
  ],
  [
    { message: '请在 Codex 的模型菜单里选择这个思考档位。' },
    ['官方简洁滑块不提供持续强度，请在官方菜单选择'],
  ],
  [
    verify,
    [
      '官方模型显示与选中状态不一致',
      '官方完整配置无法精确回读',
      '官方速度状态未知',
      '模型配置未能确认，请刷新后重试',
      '模型切换超时，请刷新后重试',
      '连接中断或操作超时，实际配置尚未确认，请刷新核对',
      '官方 {{section}} 切换未生效',
      '官方滑块同时改变了模型，请核对当前配置',
      '官方完整配置与请求不一致',
      '实际配置尚未确认',
      '请刷新核对实际配置',
    ],
  ],
  [checkChat, ['模型版本已切换，请核对回答档位']],
  [
    { message: '请在 Palboo 设置中开启模型切换。' },
    ['模型快切已停用', '模型切换已停用，请在设置页开启。', '请先在设置页开启模型快切'],
  ],
];

// Older hosts and the local service provide reasons as text. Match authored variants only.
const locales = ['zh-CN', 'en'];
const variants = (key: string) =>
  locales.flatMap((lng) => {
    const sections = key.includes('{{section}}')
      ? [tr('模型', { lng }), 'model', 'reasoning', 'speed']
      : [''];
    return sections.map((section) => tr(key, { section, lng }));
  });
const byReason = new Map(
  reasons.flatMap(([notice, keys]) =>
    keys.flatMap(variants).map((variant) => [variant, notice] as const),
  ),
);
const silent = new Set(
  [
    '操作已取消',
    '用户接管官方菜单',
    '已有功能操作正在进行',
    '已有模型操作正在进行，请稍后重试',
    '正在切换模型，请稍后重试',
  ].flatMap(variants),
);
const empty = variants('暂无可用模型');
// Without a host picker, refreshing the catalog cannot make this chat switchable.
const missingPicker = locales.map((lng) =>
  tr('官方 {{section}} 菜单不可用', { section: tr('模型', { lng }), lng }),
);
const partialPrefixes = locales.map((lng) =>
  tr('切换未完成，请核对当前模型：{{reason}}', { reason: '', lng }),
);

export function modelNotice(
  input: string | undefined,
  action?: ModelAction,
  status?: string,
  source?: string,
): ModelNotice | null {
  const reason = input?.trim().replace(/^Error:\s*/, '') ?? '';
  const chat = source === 'chatgpt';
  const partial =
    status === 'partial' || partialPrefixes.some((prefix) => reason.startsWith(prefix));
  const known = byReason.get(reason);
  // A cached read can repeat an earlier switch result. Only the action owns its warning.
  if (!action && (partial || known === verify || known === checkChat)) return null;
  if (partial) return chat ? checkChat : verify;
  if (silent.has(reason)) return null;
  if (action === 'preferences') return { message: '未能确认模型设置已保存。', recovery: 'reload' };
  if (empty.includes(reason)) return { message: '暂无可用模型' };
  if (!action && missingPicker.includes(reason)) return openChat;
  if (!reason && action !== 'apply') return null;
  const notice = known ?? (action === 'apply' ? verify : refresh);
  if (chat && notice.recovery === 'verify') return checkChat;
  if (chat && notice.recovery === 'refresh')
    return { message: '请在 ChatGPT 的模型菜单中重新选择。' };
  return notice;
}

export class ModelActionError extends Error {
  constructor(public notice: ModelNotice | null) {
    super(notice?.message ?? '');
  }
}

export function ModelFeedback({
  notice,
  alert = false,
  onRefresh,
}: {
  notice: ModelNotice;
  alert?: boolean;
  onRefresh?: (recovery: Recovery) => void;
}) {
  const content = (
    <div className="model-feedback">
      <span role={alert ? 'alert' : 'status'}>{tr(notice.message)}</span>
      {notice.recovery && onRefresh && (
        <button
          type="button"
          data-model-recovery={notice.recovery}
          onClick={() => onRefresh(notice.recovery!)}
        >
          {tr(
            { verify: '核对当前设置', refresh: '刷新模型列表', reload: '读取已保存设置' }[
              notice.recovery
            ],
          )}
        </button>
      )}
    </div>
  );
  if (!alert && notice.message === '暂无可用模型') return content;
  return <FloatingFeedback noticeKey={notice.message}>{content}</FloatingFeedback>;
}
