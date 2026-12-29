import { useCallback, useEffect, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import type { AddonId, AddonState } from '../../types/ipc';
import { Group, Loading } from './ui';
import { addonError, adt, type AddonKey } from './addonStrings';
import { t } from '../../i18n';

export { ADDON_BN, ADDON_EN, adt, addonError } from './addonStrings';

const mb = (bytes: number) => Math.max(0, Math.round(bytes / (1024 * 1024)));

/** The add-on's state, kept fresh by the `addons:changed` event. null = not read yet; 'failed' = could not read. */
export function useAddon(ipc: IpcClient, id: AddonId): { state: AddonState | null | 'failed'; reload: () => void } {
  const [state, setState] = useState<AddonState | null | 'failed'>(null);
  const reload = useCallback(() => {
    void ipc.invoke('addons:list').then((r) => {
      if (r && r.ok === true) setState(r.addons.find((a) => a.id === id) ?? 'failed');
      else setState('failed');
    });
  }, [ipc, id]);
  useEffect(() => {
    reload();
    return ipc.on('addons:changed', (next) => {
      if (next && next.id === id) setState(next);
    });
  }, [ipc, id, reload]);
  return { state, reload };
}

/**
 * One add-on the installer does not carry: what it is, where it comes from, how big it is, its
 * licence terms, and Set up / Stop / Remove. Set up stays disabled until the terms are agreed to;
 * main refuses an install without that consent too (addons:install).
 */
export function AddonCard({ ipc, id }: { ipc: IpcClient; id: AddonId }) {
  const { state } = useAddon(ipc, id);
  const [agreed, setAgreed] = useState(false);
  const [note, setNote] = useState<{ kind: 'error' | 'done'; text: string } | null>(null);
  const [asking, setAsking] = useState(false);
  const title = adt(`${id}.title` as AddonKey);

  if (state === null) return <Group title={title}><Loading /></Group>;
  // Not an alarm: the rest of the page works, and the card comes back with the next change event.
  if (state === 'failed') return <Group title={title}><p className="nx-set-empty">{adt('failedLoad')}</p></Group>;

  const install = async () => {
    setNote(null);
    const r = await ipc.invoke('addons:install', { id, consent: agreed });
    if (r && r.ok === true) setNote({ kind: 'done', text: id === 'brain-cli' ? adt('ready') : adt('restart') });
    else setNote({ kind: 'error', text: addonError(r?.code, r?.message) });
  };
  const cancel = () => void ipc.invoke('addons:cancel', { id });
  const remove = async () => {
    setAsking(false);
    setNote(null);
    const r = await ipc.invoke('addons:remove', { id });
    if (!r || r.ok !== true) setNote({ kind: 'error', text: addonError(r?.code, r?.message) });
  };

  const p = state.progress;
  const progressText = !p
    ? ''
    : p.step === 'unpack' || (p.step === 'program' && p.total === 0)
      ? adt('unpacking')
      : p.total > 0
        ? adt('installing', { got: mb(p.got), total: mb(p.total) })
        : adt('installingNoTotal', { got: mb(p.got) });
  const showTerms = state.state === 'missing' || state.state === 'installing';
  const lastError = state.error && state.state === 'missing' && !note ? addonError(state.error.code, state.error.message) : '';

  return (
    <Group title={title} hint={adt(`${id}.what` as AddonKey)}>
      <div className="nx-addon" data-addon={id} data-state={state.state}>
        <p className="nx-set-status" data-kind={state.state === 'missing' ? 'error' : 'saved'} role="status" aria-live="polite">
          {state.state === 'ready' && adt('ready')}
          {state.state === 'present' && adt(`${id}.present` as AddonKey)}
          {state.state === 'missing' && adt(`${id}.missing` as AddonKey)}
          {state.state === 'unsupported' && adt('unsupported')}
          {state.state === 'installing' && (
            <>
              <span className="nx-spinner" aria-hidden="true" /> {progressText}
            </>
          )}
        </p>
        {state.state === 'installing' && p && p.total > 0 && <progress max={p.total} value={p.got} aria-label={progressText} />}

        {showTerms && (
          <>
            <p className="nx-set-hint">
              {adt('size', { mb: state.sizeMb })} · {adt('source', { source: state.source })}
              {state.version ? ` · ${adt('version', { version: state.version })}` : ''}
            </p>
            {state.requires && <p className="nx-set-hint">{adt('requires')}</p>}
            <details className="nx-addon-terms">
              <summary>{adt('terms')}</summary>
              <ul>
                {state.licences.map((l) => (
                  <li key={l.name}>
                    <strong>{l.name}</strong> ({l.spdx}): {l.terms}
                    {l.url && (
                      <>
                        {' '}
                        <button type="button" className="nx-btn nx-btn-small nx-btn-ghost" onClick={() => void ipc.invoke('open-external-link', l.url)}>
                          {adt('readTerms')}
                        </button>
                      </>
                    )}
                  </li>
                ))}
              </ul>
            </details>
          </>
        )}

        {state.state === 'missing' && (
          <>
            <label className="nx-set-check">
              <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} /> {adt('agree')}
            </label>
            <button type="button" className="nx-btn nx-btn-small nx-btn-primary" disabled={!agreed} title={agreed ? undefined : t('why.agreeFirst')} onClick={() => void install()}>
              {adt('install')}
            </button>
          </>
        )}
        {state.state === 'installing' && (
          <button type="button" className="nx-btn nx-btn-small" onClick={cancel}>
            {adt('cancel')}
          </button>
        )}
        {state.state === 'ready' && !asking && (
          <button type="button" className="nx-btn nx-btn-small nx-btn-ghost" onClick={() => setAsking(true)}>
            {adt('remove')}
          </button>
        )}
        {state.state === 'ready' && asking && (
          <div role="group">
            <p>{adt('removeAsk')}</p>
            <button type="button" className="nx-btn nx-btn-small nx-btn-danger" onClick={() => void remove()}>
              {adt('remove')}
            </button>{' '}
            <button type="button" className="nx-btn nx-btn-small nx-btn-ghost" onClick={() => setAsking(false)}>
              {adt('keep')}
            </button>
          </div>
        )}
        {(note || lastError) && (
          <p className="nx-set-status" data-kind={note?.kind === 'done' ? 'saved' : 'error'} role={note?.kind === 'done' ? 'status' : 'alert'}>
            {note ? note.text : lastError}
          </p>
        )}
      </div>
    </Group>
  );
}
