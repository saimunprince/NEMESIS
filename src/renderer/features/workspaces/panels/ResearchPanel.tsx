import { useEffect, useId, useRef, useState } from 'react';
import { t } from '../../../i18n';
import { Icon } from '../../../components/Icon';
import type { PanelDefinition, PanelProps } from '../registry';

/**
 * The `research` panel: the question this workspace is about, the user's notes and the sources
 * found so far, kept with the workspace. "Ask Jarvis" hands the question (and the notes) to the brain
 * as a cue; the brain answers in the conversation, the answer to this ask is also shown (and kept)
 * here, and the brain can draw the result in a visual panel.
 * Sources are plain text here: nothing is opened or fetched from this panel.
 */
export interface ResearchSource {
  url: string;
  note: string;
}
export interface ResearchPanelState {
  question: string;
  notes: string;
  sources: ResearchSource[];
  /** The brain's answer to the last "Ask" from this panel ('' = none yet). */
  answer: string;
}

export const MAX_NOTES = 20_000;
export const MAX_ANSWER = 12_000;
export const MAX_SOURCES = 40;

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');

export function restoreResearch(raw: unknown): ResearchPanelState {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const sources = (Array.isArray(r.sources) ? r.sources : [])
    .map((s) => (s && typeof s === 'object' ? { url: str((s as ResearchSource).url, 600).trim(), note: str((s as ResearchSource).note, 300) } : null))
    .filter((s): s is ResearchSource => Boolean(s && s.url))
    .slice(0, MAX_SOURCES);
  return { question: str(r.question, 500), notes: str(r.notes, MAX_NOTES), sources, answer: str(r.answer, MAX_ANSWER) };
}

/** The cue for the brain: the question, with the notes and sources as context. */
export function researchCue(s: ResearchPanelState): string {
  const parts = [`The user asks you to research this, from their research workspace: "${s.question.trim()}".`];
  if (s.notes.trim()) parts.push(`Their notes so far: "${s.notes.trim().slice(0, 2000)}".`);
  if (s.sources.length) parts.push(`Sources they listed: ${s.sources.map((x) => x.url).join(', ')}.`);
  parts.push('Answer plainly; if a picture helps, draw it with show_visual.');
  return parts.join(' ');
}

function ResearchPanel({ state, save, ctx }: PanelProps<ResearchPanelState>) {
  const [draft, setDraft] = useState(state);
  const [source, setSource] = useState('');
  const [note, setNote] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [asking, setAsking] = useState(false);
  const ids = useId();
  // The ask waiting for its reply: the messages that were there before it (the first new assistant message is the answer).
  const before = useRef<Set<string> | null>(null);
  const [live, setLive] = useState('');
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const messages = ctx.messages;
  useEffect(() => {
    const seen = before.current;
    if (!seen || !messages) return;
    const reply = messages.find((m) => m.role === 'assistant' && !seen.has(m.id) && m.text.trim());
    if (!reply) return;
    const text = reply.text.slice(0, MAX_ANSWER);
    if (reply.live) { setLive(text); return; }
    before.current = null;
    setLive('');
    const next = { ...draftRef.current, answer: text };
    setDraft(next);
    save(next);
  }, [messages, save]);

  const change = (next: ResearchPanelState) => {
    setDraft(next);
    save(next);
  };
  const addSource = (e: React.FormEvent) => {
    e.preventDefault();
    const url = source.trim();
    if (!url || draft.sources.some((s) => s.url === url) || draft.sources.length >= MAX_SOURCES) return;
    change({ ...draft, sources: [...draft.sources, { url: url.slice(0, 600), note: '' }] });
    setSource('');
  };
  const ask = async () => {
    if (!ctx.cue || !draft.question.trim() || asking) return;
    setAsking(true);
    setNote(null);
    before.current = new Set((ctx.messages ?? []).map((m) => m.id));
    setLive('');
    const taken = await ctx.cue(researchCue(draft)).catch(() => false);
    setAsking(false);
    if (!taken) before.current = null;
    setNote(taken ? { kind: 'ok', text: t('ws.research.sent') } : { kind: 'error', text: t('ws.research.notSent') });
  };

  return (
    <div className="nx-ws-research">
      <label className="nx-ws-field" htmlFor={`${ids}-q`}>
        <span className="nx-micro">{t('ws.research.question')}</span>
        <input id={`${ids}-q`} className="nx-input" value={draft.question} maxLength={500} placeholder={t('ws.research.questionHint')} onChange={(e) => change({ ...draft, question: e.target.value })} />
      </label>
      <div className="nx-ws-bar">
        <button type="button" className="nx-btn nx-btn-primary nx-btn-small" disabled={!ctx.cue || !draft.question.trim() || asking} title={ctx.cue ? undefined : t('ws.research.noBrain')} onClick={() => void ask()}>
          <Icon name="spark" size={13} /> {t('ws.research.ask')}
        </button>
        {note && (
          <span className="nx-set-hint" data-kind={note.kind === 'error' ? 'error' : undefined} role={note.kind === 'error' ? 'alert' : 'status'}>
            {note.text}
          </span>
        )}
      </div>
      {(live || draft.answer) && (
        <section className="nx-ws-answer" aria-label={t('ws.research.answer')} aria-busy={Boolean(live)}>
          <h3 className="nx-micro">{live ? t('ws.research.answering') : t('ws.research.answer')}</h3>
          <p className="nx-ws-answer-text">{live || draft.answer}</p>
        </section>
      )}
      <label className="nx-ws-field nx-ws-grow" htmlFor={`${ids}-n`}>
        <span className="nx-micro">{t('ws.research.notes')}</span>
        <textarea id={`${ids}-n`} className="nx-input nx-ws-notes" value={draft.notes} maxLength={MAX_NOTES} onChange={(e) => change({ ...draft, notes: e.target.value })} />
      </label>
      <section aria-label={t('ws.research.sources')}>
        <h3 className="nx-micro">{t('ws.research.sources')}</h3>
        {draft.sources.length === 0 && <p className="nx-ws-empty">{t('ws.research.noSources')}</p>}
        <ul className="nx-ws-list">
          {draft.sources.map((s) => (
            <li key={s.url} className="nx-ws-source">
              <span className="nx-ws-rowtitle" title={s.url}>{s.url}</span>
              <button type="button" className="nx-icon-btn nx-icon-btn-small" aria-label={t('ws.research.removeSource', { url: s.url })} onClick={() => change({ ...draft, sources: draft.sources.filter((x) => x.url !== s.url) })}>
                <Icon name="close" size={12} />
              </button>
            </li>
          ))}
        </ul>
        <form className="nx-ws-bar" onSubmit={addSource}>
          <label htmlFor={`${ids}-s`} className="nx-visually-hidden">
            {t('ws.research.addSource')}
          </label>
          <input id={`${ids}-s`} className="nx-input" value={source} maxLength={600} placeholder={t('ws.research.sourceHint')} onChange={(e) => setSource(e.target.value)} />
          <button type="submit" className="nx-btn nx-btn-small nx-btn-ghost" disabled={!source.trim()} title={!source.trim() ? t('why.typeFirst') : undefined}>
            <Icon name="plus" size={12} /> {t('ws.research.addSource')}
          </button>
        </form>
      </section>
    </div>
  );
}

export const researchPanel: PanelDefinition<ResearchPanelState> = {
  type: 'research',
  title: 'ws.panel.research',
  icon: 'search',
  component: ResearchPanel,
  serialize: (s) => ({ question: s.question, notes: s.notes, sources: s.sources.map((x) => ({ url: x.url, note: x.note })), answer: s.answer }),
  restore: restoreResearch,
};
