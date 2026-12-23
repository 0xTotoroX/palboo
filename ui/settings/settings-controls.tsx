import { usePreviewDemo, settingsDemos } from './use-preview-demo';
import { useLocale } from '../shared/use-locale';
import { tr } from '../shared/i18n.js';
/* [INPUT]: 现有基础控件、动作反馈和设置保存队列。
 * [OUTPUT]: 页名旁的预览操作与按页开合的预览、设置行、功能开关、集中操作反馈及跨页无效字段定位；说明在编辑时出现，保存队列不变。
 * [POS]: 设置页组合组件，不持有业务数据或新增保存服务。
 * [PROTOCOL]: 变更时同步 settings/AGENTS.md。 */
import {
  createContext,
  useContext,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useEffect,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { revealSettingsField, type SettingsPage } from './settings-outline';
import { ConfirmationButton } from './settings-confirmation';
import { Button, IconButton } from './components/ui/button';
import { ActionIcon, type ActionState } from './components/ui/action-feedback';
import type { FeaturePage } from '../shared/feature-order';
import { overviewIcons, type SettingsFeaturePage } from './feature-groups';
import { Icon } from '../shared/icons/react';
import { Switch } from './components/ui/switch';
import { SegmentedGroup } from './components/ui/segmented-group';
import { request, type Settings } from './api';
import type { SettingsEditor } from './use-settings-form';
import { NearbyFeedback } from './settings-feedback';

type PreviewPreferences = {
  hidden?: readonly string[];
  notify: (message: string, failed: boolean) => void;
};

export const PreviewPreferencesContext = createContext<PreviewPreferences | null>(null);

export function usePreviewExpansion(page: SettingsPage, preferences?: PreviewPreferences) {
  const inherited = useContext(PreviewPreferencesContext);
  const store = preferences ?? inherited;
  const pending = useRef(Promise.resolve());
  const key = 'palboo.settings.preview.' + page;
  const saved = useMemo(() => {
    try {
      return localStorage.getItem(key) !== 'hidden';
    } catch {
      return true;
    }
  }, [key]);
  const [choices, setChoices] = useState<Partial<Record<SettingsPage, boolean>>>({});
  const expanded = choices[page] ?? (store?.hidden ? !store.hidden.includes(page) : saved);
  function toggle() {
    setChoices((current) => ({ ...current, [page]: !expanded }));
    try {
      localStorage.setItem(key, expanded ? 'hidden' : 'shown');
    } catch {
      // Older services and restricted browsers still retain this tab's choice.
    }
    if (store?.hidden) {
      pending.current = pending.current
        .then(() => request('settings/preview', { page, expanded: !expanded }))
        .then(() => undefined)
        .catch(() => store.notify(tr('保存失败，请重试'), true));
    }
  }
  return { expanded, toggle };
}

export function PreviewSection({
  demo,
  id,
  workspace = false,
  expanded,
  onToggle,
  children,
}: {
  id: string;
  demo?: SettingsPage;
  workspace?: boolean;
  expanded: boolean;
  onToggle?: () => void;
  children: ReactNode;
}) {
  // Feature previews can be nested in live editors. Keep one control beside the visible title.
  const section = useRef<HTMLElement>(null);
  usePreviewDemo(section, demo && settingsDemos[demo], expanded);
  const [slot, setSlot] = useState<HTMLElement | null>();
  const interactive = !!onToggle;
  useLayoutEffect(() => {
    const layout = section.current?.closest('.settings-layout');
    if (!interactive) return;
    if (!layout) {
      setSlot(null);
      return;
    }
    const compact = matchMedia('(max-width: 640px)');
    const place = () => {
      const heading = compact.matches ? '.settings-nav-heading' : '.settings-page-heading';
      setSlot(layout.querySelector<HTMLElement>(heading + ' > .settings-preview-slot'));
    };
    place();
    compact.addEventListener('change', place);
    return () => compact.removeEventListener('change', place);
  }, [interactive]);
  const action = workspace
    ? tr(expanded ? '收起工作台预览' : '显示工作台预览')
    : tr(expanded ? '收起联动预览' : '显示联动预览');
  const toggle = onToggle && (
    <IconButton
      className="settings-preview-title"
      aria-label={action}
      aria-expanded={expanded}
      aria-controls={id}
      title={action}
      onClick={onToggle}
    >
      <Icon name={expanded ? 'eye' : 'eye-off'} />
    </IconButton>
  );
  return (
    <section
      ref={section}
      className={workspace ? 'settings-overview-preview' : 'settings-feature-preview'}
      data-settings-search-ignore
    >
      {/* Reserve no inline space during mount, so restoring scroll position stays exact. */}
      {toggle && slot !== undefined && (slot ? createPortal(toggle, slot) : toggle)}
      <div
        id={id}
        className="settings-preview-shell"
        aria-hidden={!expanded || undefined}
        inert={!expanded || undefined}
        data-workspace-preview={workspace ? '' : undefined}
        data-settings-search-ignore
      >
        {children}
      </div>
    </section>
  );
}

export function Field({
  label,
  id,
  hint,
  children,
}: {
  label: string;
  id: string;
  hint?: string;
  children: ReactNode;
}) {
  useLocale();
  const [edited, setEdited] = useState(0);
  return (
    <div className="settings-field" onChangeCapture={() => setEdited((value) => value + 1)}>
      <label htmlFor={id}>{label}</label>
      <div className="min-w-0">
        {children}
        {hint && edited > 0 && <Feedback key={edited} text={hint} />}
      </div>
    </div>
  );
}
export function ChoiceField<T extends string>({
  id,
  label,
  value,
  options,
  onValueChange,
}: {
  id: string;
  label: string;
  value: T;
  options: readonly (readonly [T, string])[];
  onValueChange: (value: T, button: HTMLButtonElement) => void;
}) {
  return (
    <div className="settings-field settings-choice-field">
      <span aria-hidden="true">{label}</span>
      <SegmentedGroup
        id={id}
        value={value}
        className="settings-choice"
        role="group"
        aria-label={label}
        tabIndex={-1}
      >
        {options.map(([option, name]) => (
          <button
            key={option}
            type="button"
            aria-pressed={value === option}
            onClick={(event) => {
              if (value !== option) onValueChange(option, event.currentTarget);
            }}
          >
            {name}
          </button>
        ))}
      </SegmentedGroup>
    </div>
  );
}
export function Toggle({
  id,
  label,
  checked,
  onChange,
  disabled = false,
}: {
  id?: string;
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (value: boolean) => void;
}) {
  useLocale();
  return (
    <label className="settings-row">
      <span>{label}</span>
      <Switch
        id={id}
        aria-label={label}
        checked={checked}
        disabled={disabled}
        onCheckedChange={onChange}
      />
    </label>
  );
}
export const FeatureDetailsContext = createContext<((page: SettingsPage) => void) | null>(null);
export function FeatureSwitch({
  controlId,
  name,
  featurePage,
  icon,
  checked,
  disabled,
  onChange,
  actions,
  portalTarget,
}: {
  controlId?: string;
  name: string;
  featurePage?: SettingsFeaturePage | Extract<FeaturePage, 'bots'>;
  icon?: string;
  actions?: ReactNode;
  portalTarget?: HTMLElement | null;
  checked: boolean;
  disabled?: boolean;
  onChange: (value: boolean) => void;
}) {
  useLocale();
  const generatedId = useId();
  const id = controlId ?? generatedId;
  const openFeature = useContext(FeatureDetailsContext);
  const control = (
    <div className="settings-row settings-feature-switch">
      {featurePage && openFeature ? (
        <a
          className="settings-feature-link"
          data-settings-navigation
          href={`#settings-${featurePage}`}
          onClick={(event) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            openFeature(featurePage);
          }}
        >
          {featurePage !== 'bots' && (
            <Icon name={overviewIcons[featurePage]} className="feature-glyph" />
          )}
          <span>{name}</span>
        </a>
      ) : (
        <label className={icon ? 'settings-feature-label' : undefined} htmlFor={id}>
          {icon && <Icon name={icon} className="feature-glyph" />}
          <span>{name}</span>
        </label>
      )}
      <div className="flex shrink-0 items-center gap-4">
        {actions && (
          <div className="settings-feature-switch-actions" hidden={!checked}>
            {actions}
          </div>
        )}
        <Switch
          id={id}
          aria-label={tr('启用{{name}}', { name: name })}
          checked={checked}
          disabled={disabled}
          onCheckedChange={onChange}
        />
      </div>
    </div>
  );
  return portalTarget
    ? createPortal(control, portalTarget)
    : portalTarget === null
      ? null
      : control;
}
export function Feedback({
  text,
  failed = false,
  target,
}: {
  text?: string;
  failed?: boolean;
  target?: HTMLElement | null;
}) {
  useLocale();
  return text ? (
    <NearbyFeedback target={target}>
      <p
        className={failed ? 'settings-feedback settings-error' : 'settings-feedback'}
        data-failed={failed ? 'true' : 'false'}
        role={failed ? 'alert' : 'status'}
      >
        {tr(text)}
      </p>
    </NearbyFeedback>
  ) : null;
}
export function Notice({ children, failed = false }: { children: ReactNode; failed?: boolean }) {
  return (
    <NearbyFeedback>
      <p
        className={failed ? 'settings-feedback settings-error' : 'settings-feedback'}
        role={failed ? 'alert' : 'status'}
      >
        {children}
      </p>
    </NearbyFeedback>
  );
}
export function SettingsForm({
  editor,
  notify,
  children,
  active,
}: {
  editor: SettingsEditor;
  notify: (text: string, failed?: boolean) => void;
  children: ReactNode;
  active: boolean;
}) {
  useLocale();
  const { dirty, saving, remoteChanged, save, schedule, load } = editor;
  const formId = useId();
  const [manualState, setManualState] = useState<ActionState>('idle');
  const manualFlight = useRef(false);
  useEffect(() => {
    if (manualState !== 'success') return;
    const timer = setTimeout(() => setManualState('idle'), 1200);
    return () => clearTimeout(timer);
  }, [manualState]);
  const actionState =
    saving || manualState === 'pending'
      ? 'pending'
      : !dirty && !remoteChanged
        ? manualState
        : 'idle';
  async function saveManually() {
    if (manualFlight.current) return;
    manualFlight.current = true;
    setManualState('pending');
    try {
      const result = await save();
      setManualState(result && !result.presentationError ? 'success' : 'idle');
    } catch (error) {
      setManualState('idle');
      notify((error as Error).message, true);
    } finally {
      manualFlight.current = false;
    }
  }
  return (
    <form
      id={formId}
      onChangeCapture={(event) => editor.trackFeedback(event.target)}
      onInvalidCapture={(event) => {
        if ((event.target as HTMLElement).closest('[hidden],dialog:not([open])'))
          event.preventDefault();
        const first = event.currentTarget.querySelector(
          'input:invalid,select:invalid,textarea:invalid',
        );
        if (event.target === first) revealSettingsField(event.target as HTMLElement);
      }}
      onFocusCapture={(e) => {
        if (e.target instanceof Element && e.target.closest('dialog[open]')) {
          editor.cancelSchedule?.();
        }
      }}
      onBlurCapture={(e) => {
        // Action buttons and navigation can lose focus without leaving an edited field.
        // In particular, leaving Save must not queue its old snapshot a second time.
        if (
          !(e.target instanceof Element) ||
          !e.target.matches('input, textarea, select, [contenteditable="true"]') ||
          e.target.closest('[data-settings-navigation]')
        )
          return;
        if (
          e.relatedTarget instanceof Element &&
          e.relatedTarget.closest('button[type="submit"], [data-settings-navigation]')
        ) {
          editor.cancelSchedule?.();
          return;
        }
        schedule(e.currentTarget);
      }}
      onChange={(e) => {
        if (e.target instanceof HTMLSelectElement) schedule(e.currentTarget);
      }}
      onSubmit={(e) => {
        e.preventDefault();
        void saveManually();
      }}
    >
      {children}
      <NearbyFeedback>
        <div
          data-settings-form-feedback
          hidden={
            (!active && !editor.feedbackAt) ||
            !editor.form ||
            (!dirty && !editor.saveError && !remoteChanged && manualState === 'idle')
          }
        >
          {!remoteChanged && <Feedback text={editor.saveError} failed />}
          {remoteChanged && (
            <div className="settings-feedback settings-error" role="alert">
              {tr('设置已在其他窗口更新，当前编辑已保留。')}
              <ConfirmationButton
                type="button"
                variant="ghost"
                title={tr('放弃当前草稿并重新载入？')}
                description={tr(
                  '尚未保存的编辑和新输入密钥会被丢弃，重新读取其他窗口已保存的设置。',
                )}
                confirmLabel={tr('确认重新载入')}
                onConfirm={() => request<Settings>('settings').then(load)}
              >
                {tr('重新载入设置')}
              </ConfirmationButton>
            </div>
          )}
          <div
            className="settings-save"
            data-save-state={saving ? 'saving' : dirty ? 'dirty' : 'saved'}
            hidden={!dirty && manualState === 'idle'}
          >
            {(dirty || manualState !== 'idle') && (
              <Button
                type="submit"
                form={formId}
                variant="outline"
                aria-busy={actionState === 'pending'}
                disabled={saving || manualFlight.current || remoteChanged || !dirty}
              >
                <ActionIcon name="bookmark" state={actionState} />
                {tr('保存设置')}
              </Button>
            )}
          </div>
        </div>
      </NearbyFeedback>
    </form>
  );
}
