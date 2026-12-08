import { useEffect, useId, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import { PageShell } from '../../components/PageShell';
import { Icon } from '../../components/Icon';
import { t } from '../../i18n';
import { Group, LoadError, Loading, SaveStatus, Segmented, useSaveState } from '../settings/ui';
import { BUILT_INS, MAX_NAME, MAX_PERSONALITY, characterIdFor, choiceFromId, customProblem, loadPrefs, resolveCharacter, savePrefs, type CharacterPrefs, type ChoiceId, type Gender } from '../../services/persona';

type Load = { kind: 'loading' } | { kind: 'error'; text: string } | { kind: 'ready'; savedId: string | null };

export function CharacterPage({ ipc, onClose, conversationLive, storage }: { ipc: IpcClient; onClose: () => void; conversationLive: boolean; storage?: Storage | null }) {
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [choice, setChoice] = useState<ChoiceId>('male_jarvis');
  const [prefs, setPrefs] = useState<CharacterPrefs>(() => loadPrefs(storage));
  const [savedPrefs, setSavedPrefs] = useState<CharacterPrefs>(prefs);
  const save = useSaveState();
  const ids = useId();

  const read = async () => {
    const config = await ipc.invoke('voice-beta:get-config');
    if (config && config.ok === true) {
      const id = config.characterId ?? null;
      setLoad({ kind: 'ready', savedId: id });
      setChoice(choiceFromId(id));
    } else setLoad({ kind: 'error', text: (config as { message?: string }).message || t('character.readError') });
  };

  useEffect(() => {
    void read();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ipc]);

  if (load.kind === 'loading')
    return (
      <PageShell id="nx-character" title={t('nav.character')} icon="person" onClose={onClose}>
        <div className="nx-page-pad">
          <Loading what={t('load.characters')} />
        </div>
      </PageShell>
    );
  if (load.kind === 'error')
    return (
      <PageShell id="nx-character" title={t('nav.character')} icon="person" onClose={onClose}>
        <div className="nx-page-pad">
          <LoadError text={load.text} onRetry={() => void read()} />
        </div>
      </PageShell>
    );

  const savedChoice = choiceFromId(load.savedId);
  const dirty = choice !== savedChoice || JSON.stringify(prefs) !== JSON.stringify(savedPrefs);
  const problem = choice === 'custom' ? customProblem(prefs) : '';
  const preview = resolveCharacter(characterIdFor(choice, prefs), prefs);

  const setCustom = (patch: Partial<CharacterPrefs['custom']>) => setPrefs((p) => ({ ...p, custom: { ...p.custom, ...patch } }));

  const submit = async () => {
    if (problem) return save.failed(problem);
    save.saving();
    if (!savePrefs(prefs, storage === undefined ? undefined : storage)) return save.failed(t('character.keepError'));
    const id = characterIdFor(choice, prefs);
    const res = await ipc.invoke('voice-beta:save-config', { characterId: id });
    if (res && res.ok === true) {
      setLoad({ kind: 'ready', savedId: res.characterId ?? id });
      setSavedPrefs(prefs);
      save.saved(t(conversationLive ? 'character.savedLive' : 'character.savedIdle', { name: preview.name || t('character.theNew') }));
    } else {
      // Not saved: put back what was kept before, so the next conversation does not use half a change.
      savePrefs(savedPrefs, storage === undefined ? undefined : storage);
      save.failed((res as { message?: string; code?: string }).message || t('common.notSavedCode', { code: (res as { code?: string }).code || 'unknown' }));
    }
  };

  return (
    <PageShell id="nx-character" title={t('nav.character')} icon="person" onClose={onClose}>
      <div className="nx-page-body nx-char">
        <div className="nx-char-main">
          <p className="nx-set-intro">{t('character.intro')}</p>
          <div className="nx-char-cards" role="radiogroup" aria-label={t('nav.character')}>
            {BUILT_INS.map((b) => (
              <CharacterCard key={b.id} id={b.id} title={b.id === 'female_soulmate' ? t('character.companion') : b.title} gender={b.gender} blurb={t(b.id === 'female_soulmate' ? 'character.companionBlurb' : 'character.jarvisBlurb')} checked={choice === b.id} saved={savedChoice === b.id} onPick={() => setChoice(b.id)} />
            ))}
            <CharacterCard
              id="custom"
              title={prefs.custom.name || t('character.yourOwn')}
              gender={prefs.custom.gender}
              blurb={t('character.customBlurb')}
              checked={choice === 'custom'}
              saved={savedChoice === 'custom'}
              onPick={() => setChoice('custom')}
            />
          </div>

          {choice === 'female_soulmate' && (
            <Group title={t('character.herName')} hint={t('character.herNameHint')}>
              <label className="nx-visually-hidden" htmlFor={`${ids}-cname`}>
                {t('character.name')}
              </label>
              <input id={`${ids}-cname`} className="nx-input nx-char-name" value={prefs.companionName} maxLength={MAX_NAME} onChange={(e) => setPrefs((p) => ({ ...p, companionName: e.target.value }))} placeholder={t('character.herChoice')} />
            </Group>
          )}

          {choice === 'custom' && (
            <Group title={t('character.yours')}>
              <div className="nx-field">
                <label className="nx-set-label" htmlFor={`${ids}-name`}>
                  {t('character.name')}
                </label>
                <input id={`${ids}-name`} className="nx-input nx-char-name" value={prefs.custom.name} maxLength={MAX_NAME} onChange={(e) => setCustom({ name: e.target.value })} placeholder={t('character.namePlaceholder')} />
              </div>
              <Segmented<Gender>
                label={t('character.voice')}
                value={prefs.custom.gender}
                choices={[
                  { value: 'male', label: t('character.maleVoice') },
                  { value: 'female', label: t('character.femaleVoice') },
                ]}
                onChange={(g) => setCustom({ gender: g })}
              />
              <div className="nx-field">
                <label className="nx-set-label" htmlFor={`${ids}-p`}>
                  {t('character.personality')}
                </label>
                <textarea
                  id={`${ids}-p`}
                  className="nx-input nx-textarea"
                  rows={6}
                  value={prefs.custom.personality}
                  maxLength={MAX_PERSONALITY}
                  onChange={(e) => setCustom({ personality: e.target.value })}
                  placeholder={t('character.personalityPlaceholder')}
                />
                <p className="nx-set-hint">
                  {prefs.custom.personality.length}/{MAX_PERSONALITY}
                </p>
              </div>
            </Group>
          )}

          <div className="nx-set-actions">
            <button type="button" className="nx-btn nx-btn-primary" onClick={() => void submit()} disabled={save.busy || !dirty}>
              {t('character.use')}
            </button>
            {dirty && (
              <button
                type="button"
                className="nx-btn nx-btn-ghost"
                onClick={() => {
                  setChoice(savedChoice);
                  setPrefs(savedPrefs);
                  save.reset();
                }}
              >
                {t('common.undoChanges')}
              </button>
            )}
          </div>
          {problem && <p className="nx-set-hint" data-kind="error">{problem}</p>}
          <SaveStatus state={save.state} />
        </div>

        <aside className="nx-char-side" aria-label={t('character.summary')}>
          <Group title={t('character.next')}>
            <dl className="nx-mem-facts">
              <div>
                <dt>{t('character.name')}</dt>
                <dd>{preview.name || t('character.chosenByHer')}</dd>
              </div>
              <div>
                <dt>{t('character.voice')}</dt>
                <dd>{preview.gender === 'female' ? t('character.female') : t('character.male')}</dd>
              </div>
              <div>
                <dt>{t('character.savedChoice')}</dt>
                <dd>{savedChoice === 'custom' ? savedPrefs.custom.name || t('character.yourOwn') : savedChoice === 'female_soulmate' ? t('character.companion') : BUILT_INS.find((b) => b.id === savedChoice)?.title}</dd>
              </div>
            </dl>
            <p className="nx-set-hint">{t('character.soundHint')}</p>
          </Group>
        </aside>
      </div>
    </PageShell>
  );
}

function CharacterCard({ id, title, gender, blurb, checked, saved, onPick }: { id: string; title: string; gender: Gender; blurb: string; checked: boolean; saved: boolean; onPick: () => void }) {
  return (
    <label className="nx-char-card" data-on={checked ? 'true' : undefined} data-char={id}>
      <input type="radio" name="nx-character" value={id} checked={checked} onChange={onPick} />
      <span className="nx-char-avatar" data-gender={gender} aria-hidden="true">
        <Icon name="person" size={22} />
      </span>
      <span className="nx-char-title">{title}</span>
      <span className="nx-char-blurb">{blurb}</span>
      <span className="nx-mem-meta">
        <span className="nx-badge" data-tone="plain">
          {gender === 'female' ? t('character.femaleVoice') : t('character.maleVoice')}
        </span>
        {saved && (
          <span className="nx-badge" data-tone="accent">
            {t('character.inUse')}
          </span>
        )}
      </span>
    </label>
  );
}
