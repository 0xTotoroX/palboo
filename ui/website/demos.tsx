/* [INPUT]: Shared feature names, local drafts and visitor input.
 * [OUTPUT]: Website feature registration, brand eyes and an accessible local composer.
 * [POS]: Shared framing for the opening and combined scenes, no service requests.
 * [PROTOCOL]: Keep website/AGENTS.md in sync. */
import { titles } from '../shared/features';
import { PreviewComposer } from '../settings/preview-composer';
import { useLocale } from '../shared/use-locale';
import { tr } from '../shared/i18n.js';
export { ModelDemo } from './model-demo';
export const features = [
  {
    id: 'next',
    get label() {
      return titles.next;
    },
    icon: 'feature-next',
  },
  {
    id: 'prompts',
    get label() {
      return titles.prompts;
    },
    icon: 'feature-prompts',
  },
  {
    id: 'outline',
    get label() {
      return titles.outline;
    },
    icon: 'feature-outline',
  },
  {
    id: 'board',
    get label() {
      return titles.board;
    },
    icon: 'feature-board',
  },
  {
    id: 'model',
    get label() {
      return titles.model;
    },
    icon: 'feature-model',
  },
  {
    id: 'terms',
    get label() {
      return titles.terms;
    },
    icon: 'feature-terms',
  },
  { id: 'bots', label: 'Grok Bot', icon: 'feature-bots' },
] as const;
export function Eyes() {
  useLocale();
  return (
    <span className="demo-eyes" aria-hidden="true">
      <i />
      <i />
    </span>
  );
}

export function ComposerDemo({
  draft,
  onChange,
  label = tr('接着聊'),
}: {
  draft: string;
  onChange: (value: string) => void;
  label?: string;
}) {
  useLocale();
  return <PreviewComposer value={draft} onValueChange={onChange} label={label} />;
}
