/* [INPUT]: Synthetic chat sections, selected outline location and real feature content.
 * [OUTPUT]: Consistent chat-left/Palboo-right preview shared by settings and the website.
 * [POS]: Pure presentation; reading and drafts remain local to each mounted preview.
 * [PROTOCOL]: Keep settings/AGENTS.md and shared/preview-frame.css in sync. */
import type { ReactNode, Ref } from 'react';
import { tr } from '../shared/i18n.js';
import { Icon } from '../shared/icons/react';
import { PreviewComposer } from './preview-composer';

export type PreviewSection = {
  id: string;
  level?: number;
  title: string;
  text: string;
  items?: string[];
};
export type PreviewTurn = {
  id: string;
  question: string;
  sections: PreviewSection[];
};
export function PreviewConversation({
  question,
  sections,
  turns,
  selected,
  selectedOutlineTurnId,
  onOutlineReply,
  answerRef,
  draft,
  onDraftChange,
  children,
}: {
  question: string;
  sections: PreviewSection[];
  turns?: PreviewTurn[];
  selected?: string;
  selectedOutlineTurnId?: string;
  onOutlineReply?: (turnId: string) => void;
  answerRef?: Ref<HTMLElement>;
  draft: string;
  onDraftChange: (value: string) => void;
  children: ReactNode;
}) {
  const renderedTurns = turns ?? [{ id: 'latest', question, sections }];
  return (
    <div className="preview-conversation">
      <div className="preview-chat">
        <article
          ref={answerRef}
          className="preview-chat-answer feature-answer"
          tabIndex={0}
          aria-label={tr('作品集方案')}
        >
          {renderedTurns.map((turn) => (
            <div key={turn.id} className="preview-chat-turn" data-preview-turn={turn.id}>
              <p className="preview-chat-question">{turn.question}</p>
              {turn.sections.map((section) => (
                <section
                  key={section.id}
                  data-section={section.id}
                  data-selected={selected === section.id}
                >
                  {section.level ? <h4>{section.title}</h4> : <h3>{section.title}</h3>}
                  <p>{section.text}</p>
                  {section.items?.length ? (
                    <ol>
                      {section.items.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ol>
                  ) : null}
                </section>
              ))}
              {onOutlineReply ? (
                <div className="preview-reply-actions" role="toolbar" aria-label={tr('回答操作')}>
                  <button type="button" className="preview-reply-action" tabIndex={-1}>
                    {tr('复制')}
                  </button>
                  <button type="button" className="preview-reply-action" tabIndex={-1}>
                    {tr('朗读')}
                  </button>
                  <button
                    type="button"
                    className="preview-reply-action preview-reply-outline"
                    data-preview-outline-reply={turn.id}
                    aria-label={tr('查看此回复的大纲')}
                    title={tr('查看此回复的大纲')}
                    aria-pressed={selectedOutlineTurnId === turn.id}
                    onClick={() => onOutlineReply(turn.id)}
                  >
                    <Icon name="feature-outline" />
                  </button>
                </div>
              ) : null}
            </div>
          ))}
        </article>
        <PreviewComposer value={draft} onValueChange={onDraftChange} />
      </div>
      <aside className="preview-palboo" aria-label="Palboo">
        {children}
      </aside>
    </div>
  );
}
