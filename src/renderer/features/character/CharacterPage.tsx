import { useEffect, useId, useRef, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import { PageShell } from '../../components/PageShell';
import { cancelOnEscape, useAskFocus } from '../../components/focusTrap';
import { Icon } from '../../components/Icon';
import { ViewSwitch } from '../../components/ViewSwitch';
import { formatNumber, t } from '../../i18n';
import { LoadError, Loading, SaveStatus, useSaveState } from '../settings/ui';
import { savedName } from '../profile/logic';
import {
  AGES,
  DEFAULT_ID,
  COMPANION_ID,
  MAX_CALLS_YOU,
  MAX_NAME,
  activate,
  activeCharacter,
  awarenessFor,
  composePrompt,
  deleteCustom,
  followConfig,
  kindOf,
  listCharacters,
  quickPicks,
  saveCustom,
  saveTouch,
  shownName,
  spokenName,
  touchFor,
  touchProblem,
  type CharacterEntry,
  type CustomInput,
  type Gender,
  type Store,
  type Touch,
} from '../../services/persona';
import { CharacterEditor } from './CharacterEditor';
import { switchCharacter } from '../../services/characterSwitch';
import { problemText, tc } from './strings';
import { nameExample, presetText, tagText, taglineText } from './presetStrings';
import '../../styles/character.css';
import '../../styles/polish-design-pages2.css';

type Load = { kind: 'loading' } | { kind: 'error'; text: string } | { kind: 'ready' };

const sameTouch = (a: Touch, b: Touch) => a.name.trim() === b.name.trim() && (a.age ?? 0) === (b.age ?? 0) && (a.callsYou ?? '').trim() === (b.callsYou ?? '').trim();

/**
 * Characters: who answers. Ready-made ones by voice, the user's own, and for the chosen one its
 * name, what it calls the user, its age (companions) and its personality text. Looking at a
 * character changes nothing; "Use" puts it in charge from the next conversation.
 */
export function CharacterPage({ ipc, onClose, conversationLive, storage }: { ipc: IpcClient; onClose: () => void; conversationLive: boolean; storage?: Store | null }) {
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [activeId, setActiveId] = useState(DEFAULT_ID);
  const [tab, setTab] = useState<Gender>('male');
  const [selectedId, setSelectedId] = useState(DEFAULT_ID);
  const [draft, setDraft] = useState<Touch>({ name: '' });
  const [kept, setKept] = useState<Touch>({ name: '' });
  const [editing, setEditing] = useState<CustomInput | null>(null);
  const [asking, setAsking] = useState(false);
  const askFocus = useAskFocus(asking);
  const [userName, setUserName] = useState('');
  const save = useSaveState();
  const ids = useId();
  // A name that cannot be kept is said under the Name field, which is marked (not by the buttons).
  const [nameError, setNameError] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);

  const all = listCharacters(storage);
  const selected = all.find((c) => c.id === selectedId) ?? all.find((c) => c.id === activeId) ?? all[0];
  const active = all.find((c) => c.id === activeId) ?? activeCharacter(storage);

  const select = (entry: CharacterEntry) => {
    const touch = touchFor(entry.id, storage);
    setSelectedId(entry.id);
    setTab(entry.gender);
    setDraft(touch);
    setKept(touch);
    setAsking(false);
    setNameError(false);
  };

  const read = async () => {
    const config = await ipc.invoke('voice-beta:get-config');
    if (!config || config.ok !== true) return setLoad({ kind: 'error', text: (config as { message?: string } | null)?.message || t('character.readError') });
    followConfig(config.characterId ?? null, storage);
    const now = activeCharacter(storage);
    setActiveId(now.id);
    select(now);
    setLoad({ kind: 'ready' });
  };

  useEffect(() => {
    void read();
    // The user's own name is the first quick pick for "what they call you".
    void ipc.invoke('load-user-profile').then(
      (profile) => setUserName(savedName(profile)),
      () => {},
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ipc]);

  if (load.kind !== 'ready')
    return (
      <PageShell id="nx-character" title={t('nav.character')} icon="person" onClose={onClose}>
        <div className="nx-page-pad">{load.kind === 'loading' ? <Loading what={t('load.characters')} /> : <LoadError text={load.text} onRetry={() => void read()} />}</div>
      </PageShell>
    );

  const failText = (res: { message?: string; code?: string; storage?: boolean }) => (res.storage ? t('character.keepError') : res.message || t('common.notSavedCode', { code: res.code || 'unknown' }));
  const savedText = (entry: CharacterEntry, touch: Touch) => t(conversationLive ? 'character.savedLive' : 'character.savedIdle', { name: spokenName(entry, touch) || shownName(entry, touch) });

  const dirty = !sameTouch(draft, kept);
  const isActive = selected.id === activeId;

  /** Keep the name, age and "what they call you", and put the character in use if it is not. */
  const use = async () => {
    if (touchProblem(draft)) {
      save.reset();
      setNameError(true);
      nameRef.current?.focus();
      return;
    }
    setNameError(false);
    save.saving();
    if (!saveTouch(selected, draft, storage)) return save.failed(t('character.keepError'));
    if (!isActive) {
      const res = await switchCharacter(ipc, selected, storage);
      if (!res.ok) {
        // Not in use: put the earlier words back, so nothing is half changed.
        saveTouch(selected, kept, storage);
        return save.failed(failText(res));
      }
      setActiveId(selected.id);
    }
    const now = touchFor(selected.id, storage);
    setDraft(now);
    setKept(now);
    save.saved(savedText(selected, now));
  };

  const saveOwn = async (input: CustomInput, andUse: boolean) => {
    save.saving();
    const res = saveCustom(input, storage);
    if (!res.ok) return save.failed(problemText(res.problem));
    setEditing(null);
    select(res.character);
    if (andUse && res.character.id !== activeId) {
      const on = await switchCharacter(ipc, res.character, storage);
      if (!on.ok) return save.failed(failText(on));
      setActiveId(res.character.id);
      return save.saved(savedText(res.character, touchFor(res.character.id, storage)));
    }
    save.saved(res.character.id === activeId ? savedText(res.character, touchFor(res.character.id, storage)) : tc('char.saved', { name: res.character.name }));
  };

  const remove = async () => {
    const gone = selected;
    const res = deleteCustom(gone.id, storage);
    setAsking(false);
    if (!res.ok) return save.failed(t('character.keepError'));
    const next = activeCharacter(storage);
    if (res.nowActive) {
      // It was in use: the main process is told who took over.
      const on = await activate(ipc, next, storage);
      setActiveId(next.id);
      select(next);
      return on.ok ? save.saved(tc('char.deletedActive', { name: next.name })) : save.failed(failText(on));
    }
    select(next);
    save.saved(tc('char.deleted'));
  };

  const voiceLabel = (g: Gender) => (g === 'female' ? t('character.femaleVoice') : t('character.maleVoice'));
  const taglineOf = (c: CharacterEntry) => (c.builtIn ? taglineText(c) : tc('char.custom'));
  const inTab = all.filter((c) => c.gender === tab);
  const prompt = composePrompt(selected, draft);
  const awareness = awarenessFor(selected);
  const companion = kindOf(selected) === 'companion';
  // A ready-made role other than Jarvis answers as "Jarvis" when no name is given: the field shows
  // sample names for its voice instead (the hint says what an empty field means).
  const answersAsJarvis = selected.builtIn && selected.id !== DEFAULT_ID && selected.id !== COMPANION_ID;
  const defaultName = selected.id === COMPANION_ID ? t('character.herChoice') : answersAsJarvis ? nameExample(selected.gender) : spokenName(selected, { name: '' });

  return (
    <PageShell id="nx-character" title={t('nav.character')} icon="person" onClose={onClose}>
      {editing ? (
        <div className="nx-page-body nx-chr nx-chr-single">
          <CharacterEditor initial={editing} storage={storage} busy={save.busy} onSave={(input, andUse) => void saveOwn(input, andUse)} onCancel={() => { setEditing(null); save.reset(); }} />
          <SaveStatus state={save.state} />
        </div>
      ) : (
        <div className="nx-page-body nx-chr">
          <div className="nx-chr-list">
            <p className="nx-set-intro">{t('character.intro')}</p>
            <p className="nx-chr-active">
              <span className="nx-micro">{tc('char.active')}</span> <strong>{shownName(active, touchFor(active.id, storage))}</strong>
            </p>
            <ViewSwitch<Gender>
              className="nx-chr-tabs"
              label={tc('char.voice')}
              value={tab}
              choices={(['female', 'male'] as const).map((g) => ({
                value: g,
                label: (
                  <>
                    {tc(g === 'female' ? 'char.tabFemale' : 'char.tabMale')} <span className="nx-vs-n">{formatNumber(all.filter((c) => c.gender === g).length)}</span>
                  </>
                ),
              }))}
              onChange={setTab}
            />
            <div className="nx-chr-cards">
              {inTab.map((c) => (
                <button key={c.id} type="button" className="nx-chr-card" data-char={c.id} data-on={c.id === selected.id ? 'true' : undefined} aria-pressed={c.id === selected.id} onClick={() => { select(c); save.reset(); }}>
                  <span className="nx-chr-avatar" aria-hidden="true">
                    <Icon name="person" size={20} />
                  </span>
                  <span className="nx-chr-card-text">
                    <span className="nx-chr-card-title">{shownName(c, touchFor(c.id, storage))}</span>
                    <span className="nx-chr-card-blurb">{taglineOf(c)}</span>
                  </span>
                  <span className="nx-chr-card-marks">
                    {c.id === DEFAULT_ID && <span className="nx-badge">{tc('char.default')}</span>}
                    {c.id === activeId && (
                      <span className="nx-badge" data-tone="accent">
                        {t('character.inUse')}
                      </span>
                    )}
                  </span>
                </button>
              ))}
              <button type="button" className="nx-chr-card nx-chr-card-new" onClick={() => { setEditing({ name: '', gender: tab, prompt: '', awareness: '' }); save.reset(); }}>
                <span className="nx-chr-avatar" aria-hidden="true">
                  <Icon name="plus" size={20} />
                </span>
                <span className="nx-chr-card-text">
                  <span className="nx-chr-card-title">{tc('char.create')}</span>
                  <span className="nx-chr-card-blurb">{tc('char.createHint')}</span>
                </span>
              </button>
            </div>
          </div>

          <section className="nx-chr-detail" aria-label={selected.name}>
            <header className="nx-chr-head">
              <h3 className="nx-chr-name">{shownName(selected, draft)}</h3>
              <p className="nx-chr-sub">
                {voiceLabel(selected.gender)} · {taglineOf(selected)}
              </p>
              {selected.tags.length > 0 && (
                <p className="nx-chr-tags">
                  {selected.tags.map((tag) => (
                    <span key={tag} className="nx-badge">
                      {tagText(selected, tag)}
                    </span>
                  ))}
                </p>
              )}
            </header>

            <div className="nx-field">
              <label className="nx-set-label" htmlFor={`${ids}-name`}>
                {t('character.name')}
              </label>
              <input
                id={`${ids}-name`}
                ref={nameRef}
                className="nx-input nx-chr-short"
                value={draft.name}
                maxLength={MAX_NAME}
                placeholder={defaultName}
                aria-invalid={nameError || undefined}
                aria-describedby={nameError ? `${ids}-name-err` : undefined}
                onChange={(e) => {
                  setDraft((d) => ({ ...d, name: e.target.value }));
                  setNameError(false);
                }}
              />
              {nameError && (
                <p id={`${ids}-name-err`} className="nx-set-hint" data-kind="error" role="alert">
                  {problemText('touchName')}
                </p>
              )}
              <p className="nx-set-hint">{selected.id === COMPANION_ID ? t('character.herNameHint') : answersAsJarvis ? `${presetText('char.nameEmptyJarvis')} ${tc('char.nameHint')}` : tc('char.nameHint')}</p>
            </div>

            <div className="nx-field">
              <label className="nx-set-label" htmlFor={`${ids}-calls`}>
                {tc('char.callsYou')}
              </label>
              <div className="nx-chr-line">
                <input id={`${ids}-calls`} className="nx-input nx-chr-short" value={draft.callsYou ?? ''} maxLength={MAX_CALLS_YOU} placeholder={tc('char.callsYouPlaceholder')} onChange={(e) => setDraft((d) => ({ ...d, callsYou: e.target.value }))} />
                <span className="nx-chr-picks">
                  {quickPicks(selected, userName).map((word) => (
                    <button key={word} type="button" className="nx-chr-pick" data-on={draft.callsYou === word ? 'true' : undefined} aria-pressed={draft.callsYou === word} onClick={() => setDraft((d) => ({ ...d, callsYou: d.callsYou === word ? '' : word }))}>
                      {word}
                    </button>
                  ))}
                </span>
              </div>
            </div>

            {companion && (
              <div className="nx-field" role="group" aria-label={tc('char.age')}>
                <span className="nx-set-label">{tc('char.age')}</span>
                <span className="nx-chr-picks">
                  {AGES[selected.gender].map((age) => (
                    <button key={age} type="button" className="nx-chr-pick" data-on={draft.age === age ? 'true' : undefined} aria-pressed={draft.age === age} onClick={() => setDraft((d) => ({ ...d, age: d.age === age ? undefined : age }))}>
                      {age}
                    </button>
                  ))}
                </span>
                <p className="nx-set-hint">{tc('char.ageHint')}</p>
              </div>
            )}

            <div className="nx-field">
              <span className="nx-set-label" id={`${ids}-prompt`}>
                {tc('char.prompt')} <span className="nx-chr-count">{formatNumber(prompt.length)}</span>
              </span>
              <pre className="nx-chr-prompt" tabIndex={0} aria-labelledby={`${ids}-prompt`}>
                {prompt}
              </pre>
              <p className="nx-set-hint">{tc('char.promptNote')}</p>
            </div>

            {awareness && (
              <details className="nx-chr-aware">
                <summary>{tc('char.awareness')}</summary>
                <pre className="nx-chr-prompt">{awareness}</pre>
                <p className="nx-set-hint">{tc('char.awarenessHint')}</p>
              </details>
            )}

            <div className="nx-set-actions">
              <button type="button" className="nx-btn nx-btn-primary" onClick={() => void use()} disabled={save.busy || (isActive && !dirty)}>
                {isActive ? tc('char.saveChanges') : tc('char.use', { name: shownName(selected, draft) })}
              </button>
              {selected.builtIn ? (
                <button type="button" className="nx-btn" disabled={save.busy} onClick={() => { setEditing({ name: '', gender: selected.gender, prompt: selected.prompt, awareness: selected.awareness ?? '', basedOn: selected.id === COMPANION_ID ? undefined : selected.id }); save.reset(); }}>
                  {tc('char.copy')}
                </button>
              ) : (
                <>
                  <button type="button" className="nx-btn" disabled={save.busy} onClick={() => { setEditing({ id: selected.id, name: selected.name, gender: selected.gender, prompt: selected.prompt, awareness: selected.awareness ?? '', basedOn: selected.basedOn, tools: selected.tools }); save.reset(); }}>
                    {tc('char.edit')}
                  </button>
                  {!asking && (
                    <button type="button" ref={askFocus.ask} className="nx-btn nx-btn-danger" disabled={save.busy} onClick={() => setAsking(true)}>
                      {t('common.delete')}
                    </button>
                  )}
                </>
              )}
              {dirty && (
                <button type="button" className="nx-btn nx-btn-ghost" onClick={() => { setDraft(kept); setNameError(false); save.reset(); }}>
                  {t('common.undoChanges')}
                </button>
              )}
            </div>
            {asking && (
              <p className="nx-chr-ask" role="alert" onKeyDown={cancelOnEscape(() => setAsking(false))}>
                <span>{tc('char.deleteAsk', { name: selected.name })}</span>
                <button type="button" ref={askFocus.yes} className="nx-btn nx-btn-danger" onClick={() => void remove()}>
                  {tc('char.deleteYes')}
                </button>
                <button type="button" className="nx-btn nx-btn-ghost" onClick={() => setAsking(false)}>
                  {t('common.cancel')}
                </button>
              </p>
            )}
            <SaveStatus state={save.state} />
            <p className="nx-set-hint">{tc('char.savedOnPc')}</p>
            <p className="nx-set-hint">{t('character.soundHint')}</p>
          </section>
        </div>
      )}
    </PageShell>
  );
}
