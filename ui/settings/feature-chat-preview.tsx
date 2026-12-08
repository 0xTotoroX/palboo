/* [INPUT]: Real feature preview props and optional synthetic conversation sections.
 * [OUTPUT]: Chat-left/Palboo-right scene, local draft insertion and outline/term navigation.
 * [POS]: Shared settings/website adapter; current tasks, models and Bots retain their existing data boundary.
 * [PROTOCOL]: Keep settings/AGENTS.md and website/AGENTS.md in sync. */
import { useCallback, useRef, useState, type ComponentProps } from 'react';
import { FeaturePreviewContent } from './feature-preview';
import { PreviewChatContext, usePreviewChat } from './preview-composer';
import { PreviewConversation, type PreviewSection } from './preview-conversation';
import {
  previewHistoricalQuestion,
  previewHistoricalSections,
  previewQuestion,
  previewSections,
  previewTermSections,
} from '../shared/preview-conversation';
import { useLocale } from '../shared/use-locale';

export function FeatureChatPreview({
  question = previewQuestion(),
  sections,
  ...props
}: ComponentProps<typeof FeaturePreviewContent> & {
  question?: string;
  sections?: PreviewSection[];
}) {
  useLocale();
  const { insert, composer } = usePreviewChat();
  const [selected, setSelected] = useState('');
  const [outlineTurnId, setOutlineTurnId] = useState<'historical' | 'latest'>('latest');
  const answer = useRef<HTMLElement>(null);
  // Settings outline previews show historical reply actions; website example mode keeps the single-turn demo.
  const showReplyOutlines = props.id === 'outline' && props.mode === 'current';
  const latestSections =
    sections ?? (props.id === 'terms' ? previewTermSections() : previewSections());
  const historicalSections = previewHistoricalSections();
  const turns = showReplyOutlines
    ? [
        {
          id: 'historical',
          question: previewHistoricalQuestion(),
          sections: historicalSections,
        },
        {
          id: 'latest',
          question,
          sections: latestSections,
        },
      ]
    : undefined;
  const activeSections =
    showReplyOutlines && outlineTurnId === 'historical' ? historicalSections : latestSections;
  const jump = useCallback((id: string) => {
    setSelected(id);
    const root = answer.current;
    const section = [...(root?.querySelectorAll<HTMLElement>('[data-section]') ?? [])].find(
      (node) => node.dataset.section === id,
    );
    if (root && section) root.scrollTo({ top: section.offsetTop - 12, behavior: 'instant' });
  }, []);
  return (
    <PreviewConversation
      question={question}
      sections={latestSections}
      turns={turns}
      selected={selected}
      selectedOutlineTurnId={showReplyOutlines ? outlineTurnId : undefined}
      onOutlineReply={
        showReplyOutlines
          ? (turnId) => {
              setOutlineTurnId(turnId === 'historical' ? 'historical' : 'latest');
              setSelected('');
            }
          : undefined
      }
      answerRef={answer}
      composer={composer}
    >
      <PreviewChatContext.Provider value={{ insert, jump, answer }}>
        <FeaturePreviewContent
          {...props}
          outlineOverride={
            showReplyOutlines
              ? {
                  items: activeSections.map((section) => ({
                    id: section.id,
                    text: section.title,
                    labelText: section.title,
                    displayLevel:
                      'level' in section && typeof section.level === 'number' ? section.level : 0,
                    numberPrefix: '',
                  })),
                  historical: outlineTurnId === 'historical',
                  token: outlineTurnId,
                  onLatest: () => {
                    setOutlineTurnId('latest');
                    setSelected('');
                  },
                }
              : undefined
          }
        />
      </PreviewChatContext.Provider>
    </PreviewConversation>
  );
}
