import { createContext, useCallback, useContext, useId, useState } from 'react';
import type { ReactNode } from 'react';
import { t } from '../../i18n';
import { LearnMore } from '../../components/LearnMore';

const ADVANCED_KEY = 'jarvis-next:settings-advanced';

export function advancedShown(): boolean {
  try {
    return localStorage.getItem(ADVANCED_KEY) === '1';
  } catch {
    return false;
  }
}

export function setAdvancedShown(on: boolean): void {
  try {
    if (on) localStorage.setItem(ADVANCED_KEY, '1');
    else localStorage.removeItem(ADVANCED_KEY);
  } catch {
    /* not kept */
  }
}

export const AdvancedContext = createContext(true);

/** Settings most people never need: hidden until "Show advanced settings". Hiding changes no saved value. */
export function Advanced({ children }: { children: ReactNode }) {
  return useContext(AdvancedContext) ? <>{children}</> : null;
}

/** idle → saving → saved | error. `note` says what the save means (e.g. "next conversation"). */
export type SaveState = { kind: 'idle' } | { kind: 'saving' } | { kind: 'saved'; note: string } | { kind: 'error'; text: string };

export function useSaveState() {
  const [state, setState] = useState<SaveState>({ kind: 'idle' });
  const saving = useCallback(() => setState({ kind: 'saving' }), []);
  const saved = useCallback((note: string = t('common.saved')) => setState({ kind: 'saved', note }), []);
  const failed = useCallback((text: string) => setState({ kind: 'error', text }), []);
  const reset = useCallback(() => setState({ kind: 'idle' }), []);
  return { state, saving, saved, failed, reset, busy: state.kind === 'saving' };
}

export function SaveStatus({ state }: { state: SaveState }) {
  if (state.kind === 'idle') return <p className="nx-set-status" role="status" aria-live="polite" />;
  if (state.kind === 'saving')
    return (
      <p className="nx-set-status" role="status" aria-live="polite">
        <span className="nx-spinner" aria-hidden="true" /> {t('common.saving')}
      </p>
    );
  if (state.kind === 'saved')
    return (
      <p className="nx-set-status" data-kind="saved" role="status" aria-live="polite">
        {state.note}
      </p>
    );
  return (
    <p className="nx-set-status" data-kind="error" role="alert">
      {state.text}
    </p>
  );
}

export function Section({ id, title, intro, children }: { id: string; title: string; intro?: ReactNode; children: ReactNode }) {
  return (
    <section className="nx-set-section" aria-labelledby={`${id}-title`}>
      <header className="nx-set-section-head">
        <h3 id={`${id}-title`} className="nx-set-section-title">
          {title}
        </h3>
        {intro && <p className="nx-set-intro">{intro}</p>}
      </header>
      {children}
    </section>
  );
}

/** `fold`: a long text hint keeps its first sentence and opens the rest with "Learn more". */
export function Group({ title, children, hint, fold }: { title?: string; hint?: ReactNode; children: ReactNode; fold?: boolean }) {
  return (
    <div className="nx-set-group">
      {title && <h4 className="nx-micro nx-set-group-title">{title}</h4>}
      {children}
      {hint && (fold && typeof hint === 'string' ? <LearnMore text={hint} /> : <p className="nx-set-hint">{hint}</p>)}
    </div>
  );
}

export function Loading({ what }: { what?: string }) {
  return (
    <p className="nx-set-loading" role="status">
      <span className="nx-spinner" aria-hidden="true" /> {t('common.loadingWhat', { what: what ?? t('load.settings') })}
    </p>
  );
}

export function LoadError({ text, onRetry }: { text: string; onRetry: () => void }) {
  return (
    <div className="nx-set-loaderror" role="alert">
      <p>{text}</p>
      <button type="button" className="nx-btn nx-btn-small" onClick={onRetry}>
        {t('common.tryAgain')}
      </button>
    </div>
  );
}

export function Toggle({ label, checked, onChange, disabled, hint, fold }: { label: string; checked: boolean; onChange: (on: boolean) => void; disabled?: boolean; hint?: string; fold?: boolean }) {
  const hintId = useId();
  return (
    <div className="nx-set-row">
      <label className="nx-switch">
        <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} aria-describedby={hint ? hintId : undefined} />
        <span className="nx-switch-track" aria-hidden="true" />
        <span>{label}</span>
      </label>
      {hint &&
        (fold ? (
          <LearnMore id={hintId} text={hint} />
        ) : (
          <p id={hintId} className="nx-set-hint">
            {hint}
          </p>
        ))}
    </div>
  );
}

export interface Choice<T extends string> {
  value: T;
  label: string;
  hint?: string;
}

/** A row of radio buttons drawn as segments (arrow keys move between them, as radios do). */
export function Segmented<T extends string>({ label, value, choices, onChange, disabled }: { label: string; value: T | undefined; choices: readonly Choice<T>[]; onChange: (v: T) => void; disabled?: boolean }) {
  const name = useId();
  const picked = choices.find((c) => c.value === value);
  return (
    <fieldset className="nx-set-seg-wrap" disabled={disabled}>
      <legend className="nx-set-label">{label}</legend>
      <div className="nx-set-seg">
        {choices.map((c) => (
          <label key={c.value} className="nx-set-seg-item" data-on={c.value === value ? 'true' : undefined}>
            <input type="radio" name={name} value={c.value} checked={c.value === value} onChange={() => onChange(c.value)} />
            <span>{c.label}</span>
          </label>
        ))}
      </div>
      {picked?.hint && <p className="nx-set-hint">{picked.hint}</p>}
    </fieldset>
  );
}
