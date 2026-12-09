import { useEffect, useState } from 'react';
import { language } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import { PageShell } from '../../components/PageShell';
import { Blank } from '../../components/Blank';
import { Icon, type IconName } from '../../components/Icon';
import { currentCharacter } from '../../services/persona';
import { markThought, readThoughts, THOUGHTS_EVENT, useAwarenessView, type Thought, type ThoughtKind } from '../../services/awareness';
import { dismissKind } from '../../services/proactive';
import { pt } from '../proactive/strings';
import { at, type AwareKey } from './strings';
import '../../styles/awareness.css';
import '../../styles/proactive.css';
import '../../styles/polish-design-pages2.css';

const KIND: Record<ThoughtKind, { label: AwareKey; icon: IconName }> = {
  said: { label: 'aware.kindSaid', icon: 'chat' },
  held: { label: 'aware.kindHeld', icon: 'minus' },
  quiet: { label: 'aware.kindQuiet', icon: 'pulse' },
  kept: { label: 'aware.kindKept', icon: 'memory' },
  sleep: { label: 'aware.kindSleep', icon: 'clock' },
};
const OUTCOME: Record<NonNullable<Thought['outcome']>, AwareKey> = { answered: 'aware.outAnswered', ignored: 'aware.outIgnored', dismissed: 'aware.outDismissed' };

const when = (ms: number) => new Intl.DateTimeFormat(language() === 'bn' ? 'bn-BD' : undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(ms));
/** "notes/work.md" → "work" */
const fileName = (file: string) => file.replace(/^.*[\\/]/, '').replace(/\.md$/i, '');

/**
 * What Jarvis thought on its own, newest first: when, what it noticed, whether it spoke, whether
 * it looked at the screen, and which memory notes it wrote. Every line is a stored thought; there
 * is nothing here when there are none.
 */
export function ThoughtsPage({ ipc, onClose, fallbackName }: { ipc: IpcClient; onClose: () => void; fallbackName: string }) {
  const view = useAwarenessView();
  const [who, setWho] = useState<{ id: string; name: string } | null>(null);
  const [list, setList] = useState<Thought[]>([]);
  // "Not helpful" answers, by thought time: what the user was told after pressing it.
  const [notes, setNotes] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState<number | null>(null);

  // A thing Jarvis said on its own, turned down: counts toward silencing that kind (nudge learning).
  const notHelpful = async (x: Thought) => {
    if (!who) return;
    setBusy(x.t);
    const res = await dismissKind(ipc, `awareness:${x.topic || 'other'}`);
    setBusy(null);
    if (!res.ok) {
      setNotes((n) => ({ ...n, [x.t]: res.code === 'locked' ? pt('pro.quiet.locked') : pt('pro.th.failed') }));
      return;
    }
    markThought(who.id, x.t, 'dismissed');
    setNotes((n) => ({ ...n, [x.t]: res.suppressed ? pt('pro.th.silenced') : pt('pro.th.noted') }));
  };

  useEffect(() => {
    let live = true;
    void currentCharacter(ipc).then((c) => live && setWho({ id: c.id, name: c.name || fallbackName }));
    return () => {
      live = false;
    };
  }, [ipc, fallbackName]);

  useEffect(() => {
    if (!who) return undefined;
    const read = () => setList(readThoughts(who.id));
    read();
    // This interface's thoughts, the classic interface's diary, and another window's writes.
    const events = [THOUGHTS_EVENT, 'jarvis-soul-diary-changed', 'storage'];
    events.forEach((name) => window.addEventListener(name, read));
    return () => events.forEach((name) => window.removeEventListener(name, read));
  }, [who]);

  const name = who?.name ?? fallbackName;
  return (
    <PageShell id="nx-thoughts" title={at('aware.page', { name })} icon="spark" onClose={onClose}>
      <div className="nx-page-body nx-thoughts">
        <p className="nx-set-hint">{at('aware.pageHint', { name })}</p>
        {who && list.length === 0 && <Blank icon="spark">{at(view.enabled ? 'aware.empty' : 'aware.emptyOff', { name })}</Blank>}
        {list.length > 0 && <p className="nx-thoughts-count">{at('aware.count', { n: list.length })}</p>}
        <ol className="nx-thoughts-list">
          {list.map((x) => (
            <li key={`${x.t}-${x.kind}`} className="nx-thought" data-kind={x.kind}>
              <header className="nx-thought-head">
                <span className="nx-thought-kind">
                  <Icon name={KIND[x.kind].icon} size={14} />
                  {at(KIND[x.kind].label)}
                </span>
                <span className="nx-thought-meta">
                  {x.outcome && <span className="nx-thought-tag">{at(OUTCOME[x.outcome])}</span>}
                  {x.looked && <span className="nx-thought-tag" data-tone="warn">{at('aware.looked')}</span>}
                  {x.camera && <span className="nx-thought-tag" data-tone="warn">{at('aware.lookedCamera')}</span>}
                  <time dateTime={new Date(x.t).toISOString()}>{when(x.t)}</time>
                </span>
              </header>
              {x.say && <p className="nx-thought-say">“{x.say}”</p>}
              {x.text && (
                <p className="nx-thought-text">
                  {x.say && <span className="nx-thought-why">{at('aware.why')} </span>}
                  {x.text}
                </p>
              )}
              {x.mood && <p className="nx-thought-mood">{at('aware.mood', { mood: x.mood })}</p>}
              {x.kind === 'said' && (!x.outcome || notes[x.t]) && (
                <div className="nx-thought-feedback">
                  {!x.outcome && (
                    <button type="button" className="nx-btn nx-btn-small" disabled={busy === x.t} onClick={() => void notHelpful(x)} title={pt('pro.th.notHelpfulHint')}>
                      {pt('pro.th.notHelpful')}
                    </button>
                  )}
                  {notes[x.t] && (
                    <span className="nx-thought-feedback-note" role="status">
                      {notes[x.t]}
                    </span>
                  )}
                </div>
              )}
              {x.learned && x.learned.length > 0 && (
                <div className="nx-thought-extra">
                  <span className="nx-thought-sub">{at('aware.learned')}</span>
                  <ul>
                    {x.learned.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                </div>
              )}
              {x.files && x.files.length > 0 && (
                <div className="nx-thought-extra nx-thought-files">
                  <span className="nx-thought-sub">
                    <Icon name="memory" size={13} />
                    {at('aware.keptIn')}
                  </span>
                  {x.files.map((f) => (
                    <span key={f.file} className="nx-thought-file" title={f.file}>
                      {fileName(f.file)}
                      <small>{at(f.action === 'created' ? 'aware.fileNew' : 'aware.fileUpdated')}</small>
                    </span>
                  ))}
                </div>
              )}
            </li>
          ))}
        </ol>
      </div>
    </PageShell>
  );
}
