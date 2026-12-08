import type { IpcClient } from '../../services/ipc';
import { brainLabel, tx } from './logic';
import { issueBadge, issueFor, issueHelp, useSavedCheck } from './providerCheck';
import '../../styles/settings-extra.css';

interface Props {
  ipc: IpcClient;
  /** A key-based brain: anthropic, gemini, openrouter, groq. */
  provider: string;
  /** Whether that brain's key is saved (without it the provider lists nothing). */
  hasKey: boolean;
  /** The model in use now: the one picked on this screen, else the saved one. */
  value: string;
  onChange: (model: string) => void;
}

/**
 * The model of a key-based brain. The list is what the provider offers on the saved key
 * (voice-beta:check-provider); when it cannot be read the saved model stays shown and the
 * line under it says what is missing.
 */
export function BrainModel({ ipc, provider, hasKey, value, onChange }: Props) {
  const { state, again } = useSavedCheck(ipc, provider, hasKey);
  const id = `nx-brain-model-${provider}`;
  const name = brainLabel(provider);
  const models = state.kind === 'done' && state.result.ok ? state.result.models : [];
  // The saved model stays in the list even when the provider no longer lists it.
  const rows = value && !models.some((m) => m.id === value) ? [{ id: value, label: value, note: '' }, ...models] : models;
  const issue = state.kind === 'done' && !state.result.ok ? issueFor(state.result.code) : null;

  let hint = '';
  if (!hasKey) hint = tx('brain.model.needKey', { name });
  else if (state.kind === 'checking') hint = tx('brain.model.loading');
  else if (issue) hint = `${issueBadge(issue)}. ${issueHelp(issue)}`;
  else if (state.kind === 'done' && !models.length) hint = tx('brain.model.none');

  return (
    <div className="nx-brain-model" data-brain-model={provider}>
      <label className="nx-set-label" htmlFor={id}>
        {tx('brain.model.label', { name })}
      </label>
      <select id={id} className="nx-input" value={value} onChange={(e) => onChange(e.target.value)} disabled={!models.length}>
        {!rows.length && <option value="">{tx('brain.model.unknown')}</option>}
        {rows.map((m) => (
          <option key={m.id} value={m.id}>
            {m.note ? `${m.label} · ${m.note}` : m.label}
          </option>
        ))}
      </select>
      {(hint || issue) && (
        <div className="nx-brain-model-note">
          <p className="nx-set-hint" role="status" aria-live="polite" data-kind={issue && issue !== 'offline' && issue !== 'locked' && issue !== 'unknown' ? 'error' : undefined}>
            {hint}
          </p>
          {issue && (
            <button type="button" className="nx-btn nx-btn-small" onClick={again}>
              {tx('brain.model.retry')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
