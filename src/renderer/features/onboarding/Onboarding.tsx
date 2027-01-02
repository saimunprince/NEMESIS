import { useCallback, useEffect, useId, useReducer, useRef, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import type { VoiceConfig } from '../../types/ipc';
import { language, loadLanguage, setLanguage, t, uiLanguageFor, type MessageKey, type UiLanguage } from '../../i18n';
import { assistantName } from '../../i18n/name';
import { Icon } from '../../components/Icon';
import { keepTabInside, useFocusRescue } from '../../components/focusTrap';
import { MicCheck } from './MicCheck';
import { STEPS, brainState, canContinue, cleanName, finishOnboarding, flowReducer, initialState, saveSetupOutcome, skipOnboarding, MAX_NAME, type Answers, type LanguageMode, type Step } from './logic';

export interface OnboardingProps {
  ipc: IpcClient;
  /** true = opened again from Settings (Close leaves everything as it was). */
  rerun: boolean;
  onDone: () => void;
  /** Open a Settings section over the setup (AI keys / AI brain); setup waits behind it. */
  onOpenSettings: (section: 'keys' | 'brain') => void;
  /** Bumped when the user comes back from Settings, so the brain step reads the config again. */
  settingsRound?: number;
  storage?: Storage | null;
  /** Kept alive (answers and all) but out of sight while Settings is open over it. */
  hidden?: boolean;
  /** The signed-in account's own name (features/signin): fills the name step when the profile has none. */
  suggestedName?: string;
}

const STEP_TITLE: Record<Step, MessageKey> = {
  name: 'onb.nameTitle',
  language: 'onb.langTitle',
  character: 'onb.charTitle',
  memory: 'onb.memTitle',
  brain: 'onb.brainTitle',
  mic: 'onb.micTitle',
  done: 'onb.doneTitle',
};

const LANGS: readonly { id: LanguageMode; label: MessageKey; hint: MessageKey }[] = [
  { id: 'en', label: 'onb.langEn', hint: 'onb.langEnHint' },
  { id: 'bn', label: 'onb.langBn', hint: 'onb.langBnHint' },
  { id: 'auto', label: 'onb.langAuto', hint: 'onb.langAutoHint' },
];

const CHARACTERS: readonly { id: 'male_jarvis' | 'female_soulmate'; title: MessageKey; blurb: MessageKey }[] = [
  { id: 'male_jarvis', title: 'onb.charJarvis', blurb: 'character.jarvisBlurb' },
  { id: 'female_soulmate', title: 'character.companion', blurb: 'character.companionBlurb' },
];

const safeStorage = (): Storage | null => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};

/** The first-run setup, one short step at a time, over the whole window. */
export function Onboarding({ ipc, rerun, onDone, onOpenSettings, settingsRound = 0, storage, hidden, suggestedName = '' }: OnboardingProps) {
  const store = storage === undefined ? safeStorage() : storage;
  const [state, dispatch] = useReducer(flowReducer, undefined, () => initialState());
  const [savedLanguage, setSavedLanguage] = useState<LanguageMode>('auto');
  const [config, setConfig] = useState<VoiceConfig | { ok: false } | null>(null);
  const [memoryOff, setMemoryOff] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const startLanguage = useRef<UiLanguage>(language());
  const heading = useRef<HTMLHeadingElement>(null);
  const box = useRef<HTMLDivElement>(null);
  useFocusRescue(box);
  const ids = useId();
  const suggested = useRef(suggestedName);
  const { step, answers } = state;
  const index = STEPS.indexOf(step);

  // What is already set: the language, the profile name, the character, whether memory is on.
  useEffect(() => {
    let live = true;
    void (async () => {
      const [lang, profile, cfg, mem] = await Promise.all([ipc.invoke('language:get'), ipc.invoke('load-user-profile'), ipc.invoke('voice-beta:get-config'), ipc.invoke('memory:status')]);
      if (!live) return;
      const mode = lang && (lang.mode === 'en' || lang.mode === 'bn' || lang.mode === 'auto') ? (lang.mode as LanguageMode) : 'auto';
      setSavedLanguage(mode);
      const patch: Partial<Answers> = { language: mode };
      const name = profile && typeof profile === 'object' && typeof (profile as { name?: unknown }).name === 'string' ? cleanName((profile as { name: string }).name) : '';
      if (name) patch.name = name;
      else if (cleanName(suggested.current)) patch.name = cleanName(suggested.current);
      if (cfg && cfg.ok === true && (cfg.characterId === 'female_soulmate' || cfg.characterId === 'male_jarvis')) patch.character = cfg.characterId;
      // Another character is active (chosen on the Character page): keep it unless one is picked here.
      else if (cfg && cfg.ok === true && typeof cfg.characterId === 'string' && cfg.characterId) patch.keepCharacter = true;
      if (mem && mem.ok === true && 'enabled' in mem && mem.enabled === true) patch.memoryOn = !(mem as { paused?: boolean }).paused;
      else {
        setMemoryOff(true);
        patch.memoryUnknown = true;
      }
      dispatch({ type: 'set', patch });
      setConfig(cfg && cfg.ok === true ? cfg : { ok: false });
    })();
    return () => {
      live = false;
    };
  }, [ipc]);

  // Back from Settings: read the brain again.
  const readConfig = useCallback(async () => {
    const cfg = await ipc.invoke('voice-beta:get-config');
    setConfig(cfg && cfg.ok === true ? cfg : { ok: false });
  }, [ipc]);
  useEffect(() => {
    if (settingsRound > 0) void readConfig();
  }, [settingsRound, readConfig]);

  // Run again from Settings: when it ends, the focus goes back to what opened it (the first run has nothing behind it).
  // Settings hands the focus back to its own button as it closes, so that is read first; a box
  // inside may already have taken it, so what had it while drawing is the fallback.
  const [drawnWith] = useState(() => document.activeElement as HTMLElement | null);
  useEffect(() => {
    const own = box.current;
    const now = document.activeElement as HTMLElement | null;
    const opener = now && !own?.contains(now) ? now : drawnWith;
    return () => {
      const active = document.activeElement;
      const lost = !active || active === document.body || Boolean(own?.contains(active));
      if (lost && opener && opener !== document.body && opener.isConnected) opener.focus();
    };
  }, [drawnWith]);

  useEffect(() => {
    heading.current?.focus();
    setProblem('');
  }, [step]);

  /** Leave without saving: the interface goes back to the language it started in. */
  const leave = () => {
    setLanguage(startLanguage.current);
    if (!rerun) skipOnboarding(store);
    onDone();
  };

  const pickLanguage = (mode: LanguageMode) => {
    // Preview the setup itself in that language: its strings first (Bangla is a file of its own), then the switch.
    const ui = uiLanguageFor(mode);
    void loadLanguage(ui).catch(() => undefined).then(() => {
      setLanguage(ui);
      dispatch({ type: 'set', patch: { language: mode } });
    });
  };

  const finish = async () => {
    setBusy(true);
    setProblem('');
    const res = await finishOnboarding(ipc, answers, store, savedLanguage);
    setBusy(false);
    if (res.reloading) {
      // Main reloads the window with the new language: what failed, and the first-run tour, are for the page that comes next (App).
      let session: Storage | null = null;
      try {
        session = window.sessionStorage;
      } catch {
        /* blocked */
      }
      saveSetupOutcome(session, { failed: res.failed, first: !rerun });
      return;
    }
    if (!res.ok) {
      setProblem(t('onb.partFailed', { parts: res.failed.map((p) => t(`onb.part.${p}` as MessageKey)).join(', ') }));
      return;
    }
    onDone();
  };

  const next = () => {
    if (step === 'done') void finish();
    else dispatch({ type: 'next' });
  };

  const brain = brainState(config as VoiceConfig);

  return (
    <div
      className="nx-onb"
      hidden={hidden}
      role="dialog"
      aria-modal="true"
      aria-labelledby={`${ids}-title`}
      ref={box}
      tabIndex={-1}
      onKeyDown={(e) => {
        // Tab stays in the setup; Escape closes it when it was opened again from Settings (the first run is left with Skip).
        if (e.key === 'Escape' && rerun) {
          e.stopPropagation();
          leave();
          return;
        }
        keepTabInside(e, box.current);
      }}
    >
      <div className="nx-backdrop" aria-hidden="true" />
      {/* The same signs as the home screen: the ring of the orb and the state word under it. */}
      <div className="nx-onb-brand" aria-hidden="true">
        <span className="nx-onb-orb">
          <i />
          <i />
          <i />
        </span>
        <span className="nx-onb-word">{assistantName().toUpperCase()}</span>
        <span className="nx-micro nx-onb-count">
          {String(index + 1).padStart(2, '0')} / {String(STEPS.length).padStart(2, '0')}
        </span>
      </div>
      <div className="nx-onb-card">
        <header className="nx-onb-head">
          <span className="nx-micro nx-onb-kicker">{rerun ? t('onb.rerunKicker') : t('onb.kicker')}</span>
          <ol className="nx-onb-progress" aria-label={t('onb.progress', { n: index + 1, total: STEPS.length })}>
            {STEPS.map((s, i) => (
              <li key={s} data-state={i < index ? 'done' : i === index ? 'now' : undefined} />
            ))}
          </ol>
          <button type="button" className="nx-btn nx-btn-ghost nx-btn-small" onClick={leave}>
            {rerun ? t('common.close') : t('onb.skip')}
          </button>
        </header>

        <form
          className="nx-onb-body"
          onSubmit={(e) => {
            e.preventDefault();
            next();
          }}
        >
          <h1 id={`${ids}-title`} className="nx-onb-title" tabIndex={-1} ref={heading}>
            {step === 'done' ? t('onb.doneTitle', { name: cleanName(answers.name) }) : t(STEP_TITLE[step])}
          </h1>

          {step === 'name' && (
            <>
              <p className="nx-onb-text">{t('onb.nameText')}</p>
              <label className="nx-field" htmlFor={`${ids}-name`}>
                <span className="nx-set-label">{t('onb.nameLabel')}</span>
                <input
                  id={`${ids}-name`}
                  className="nx-input nx-onb-input"
                  value={answers.name}
                  maxLength={MAX_NAME}
                  autoComplete="given-name"
                  placeholder={t('onb.namePlaceholder')}
                  onChange={(e) => dispatch({ type: 'set', patch: { name: e.target.value } })}
                  autoFocus
                />
              </label>
            </>
          )}

          {step === 'language' && (
            <>
              <p className="nx-onb-text">{t('onb.langText')}</p>
              <div className="nx-onb-choices" role="radiogroup" aria-label={t('onb.langTitle')}>
                {LANGS.map((l) => (
                  <label key={l.id} className="nx-onb-choice" data-on={answers.language === l.id ? 'true' : undefined}>
                    <input type="radio" name={`${ids}-lang`} checked={answers.language === l.id} onChange={() => pickLanguage(l.id)} />
                    <span className="nx-onb-choice-title">{t(l.label)}</span>
                    <span className="nx-onb-choice-hint">{t(l.hint)}</span>
                  </label>
                ))}
              </div>
            </>
          )}

          {step === 'character' && (
            <>
              <p className="nx-onb-text">{t('onb.charText')}</p>
              <div className="nx-onb-choices" role="radiogroup" aria-label={t('onb.charTitle')}>
                {CHARACTERS.map((c) => (
                  <label key={c.id} className="nx-onb-choice" data-on={!answers.keepCharacter && answers.character === c.id ? 'true' : undefined}>
                    <input type="radio" name={`${ids}-char`} checked={!answers.keepCharacter && answers.character === c.id} onChange={() => dispatch({ type: 'set', patch: { character: c.id, keepCharacter: false } })} />
                    <span className="nx-onb-choice-title">{t(c.title)}</span>
                    <span className="nx-onb-choice-hint">{t(c.blurb)}</span>
                  </label>
                ))}
              </div>
              {answers.keepCharacter && <p className="nx-set-hint">{t('onb.charKept')}</p>}
              <p className="nx-set-hint">{t('onb.charMore')}</p>
            </>
          )}

          {step === 'memory' && (
            <>
              <p className="nx-onb-text">{t('onb.memText')}</p>
              {memoryOff ? (
                <p className="nx-set-hint">{t('onb.memUnavailable')}</p>
              ) : (
                <label className="nx-switch nx-onb-switch">
                  <input type="checkbox" checked={answers.memoryOn} onChange={(e) => dispatch({ type: 'set', patch: { memoryOn: e.target.checked } })} />
                  <span className="nx-switch-track" aria-hidden="true" />
                  <span>{answers.memoryOn ? t('onb.memOn') : t('onb.memOff')}</span>
                </label>
              )}
              <p className="nx-set-hint">{t('onb.memHint')}</p>
            </>
          )}

          {step === 'brain' && (
            <>
              <p className="nx-onb-text">{t('onb.brainText')}</p>
              <div className="nx-card nx-onb-brain" data-kind={brain.kind}>
                {config === null ? (
                  <p className="nx-card-body" role="status">
                    <span className="nx-spinner" aria-hidden="true" /> {t('panel.loading')}
                  </p>
                ) : brain.kind === 'ready' ? (
                  <p className="nx-card-body">
                    <Icon name="check" size={15} /> {brain.local ? t('onb.brainReadyLocal') : t('onb.brainReady', { provider: brain.provider })}
                  </p>
                ) : brain.kind === 'missing' ? (
                  <p className="nx-card-body">{t('onb.brainMissing', { missing: brain.missing.join(', ') || '—' })}</p>
                ) : (
                  <p className="nx-card-body">{t('onb.brainUnknown')}</p>
                )}
              </div>
              <div className="nx-onb-options">
                <button type="button" className="nx-btn" onClick={() => onOpenSettings('keys')}>
                  {t('onb.addKey')}
                </button>
                <button type="button" className="nx-btn" onClick={() => onOpenSettings('brain')}>
                  {t('onb.useOllama')}
                </button>
              </div>
              <p className="nx-set-hint">{t('onb.brainHint')}</p>
            </>
          )}

          {step === 'mic' && (
            <>
              <p className="nx-onb-text">{t('onb.micText')}</p>
              <MicCheck />
            </>
          )}

          {step === 'done' && (
            <>
              <p className="nx-onb-text">{t('onb.doneText')}</p>
              <dl className="nx-onb-summary">
                <div>
                  <dt className="nx-micro">{t('onb.sumName')}</dt>
                  <dd>{cleanName(answers.name)}</dd>
                </div>
                <div>
                  <dt className="nx-micro">{t('onb.sumLanguage')}</dt>
                  <dd>{t(LANGS.find((l) => l.id === answers.language)!.label)}</dd>
                </div>
                <div>
                  <dt className="nx-micro">{t('onb.sumCharacter')}</dt>
                  <dd>{answers.keepCharacter ? t('onb.charKeptShort') : t(CHARACTERS.find((c) => c.id === answers.character)!.title)}</dd>
                </div>
                <div>
                  <dt className="nx-micro">{t('onb.sumMemory')}</dt>
                  <dd>{memoryOff ? t('onb.memUnavailableShort') : answers.memoryOn ? t('status.on') : t('status.off')}</dd>
                </div>
              </dl>
              {answers.language !== savedLanguage && <p className="nx-set-hint">{t('onb.reloadNote')}</p>}
            </>
          )}

          {problem && (
            <p className="nx-set-status" data-kind="error" role="alert">
              {problem}
            </p>
          )}

          <footer className="nx-onb-foot">
            {index > 0 && (
              <button type="button" className="nx-btn nx-btn-ghost" onClick={() => dispatch({ type: 'back' })} disabled={busy}>
                <Icon name="back" size={14} />
                {t('onb.back')}
              </button>
            )}
            {step === 'done' && problem ? (
              <button type="button" className="nx-btn" onClick={onDone}>
                {t('onb.continueAnyway')}
              </button>
            ) : null}
            <button type="submit" className="nx-btn nx-btn-primary" disabled={busy || !canContinue(state)}>
              {step === 'done' ? (busy ? t('common.saving') : t('onb.finish')) : step === 'mic' || step === 'brain' ? t('onb.nextOrSkip') : t('onb.next')}
            </button>
          </footer>
        </form>
      </div>
    </div>
  );
}
