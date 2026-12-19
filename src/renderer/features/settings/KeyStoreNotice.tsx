import { useEffect, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import type { KeyStoreStatus } from '../../types/ipc';
import { fileLabel, kst } from './keyStoreStrings';

/** The answer of `keys:store-status` when it is one; null otherwise (nothing is shown then). */
export function readKeyStoreStatus(raw: unknown): KeyStoreStatus | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<KeyStoreStatus>;
  if (r.ok !== true) return null;
  const names = (v: unknown) => (Array.isArray(v) ? v.filter((n): n is string => typeof n === 'string' && n.length > 0 && n.length <= 200) : []);
  return {
    ok: true,
    available: r.available === true,
    protected: r.protected === true,
    backend: typeof r.backend === 'string' ? r.backend : '',
    weakFiles: names(r.weakFiles),
    sessionOnlyFiles: names(r.sessionOnlyFiles),
  };
}

const list = (files: string[]) => [...new Set(files.map(fileLabel))].join(', ');

/**
 * Settings > AI keys: says when saved keys or sign-ins sit in files written without a keyring
 * (key-store.js `status().weakFiles`, remediation S01), and which keys live only until Jarvis
 * closes, with what to do. Shows nothing while there is nothing to say, or when the state cannot
 * be read (no guess is shown).
 */
export function KeyStoreNotice({ ipc, version }: { ipc: IpcClient; /** read again when this changes (a key was saved) */ version?: unknown }) {
  const [state, setState] = useState<KeyStoreStatus | null>(null);

  useEffect(() => {
    let live = true;
    ipc
      .invoke('keys:store-status')
      .then((raw) => {
        if (live) setState(readKeyStoreStatus(raw));
      })
      .catch(() => {
        if (live) setState(null);
      });
    return () => {
      live = false;
    };
  }, [ipc, version]);

  if (!state || (state.weakFiles.length === 0 && state.sessionOnlyFiles.length === 0)) return null;
  return (
    <div className="nx-set-group" data-key-store-notice="">
      {state.weakFiles.length > 0 && (
        <>
          <p className="nx-set-current">
            <span className="nx-micro">{kst('weakTitle')}</span>
          </p>
          <p className="nx-set-hint" data-kind="error" role="alert">
            {kst('weak', { files: list(state.weakFiles) })}
          </p>
        </>
      )}
      {state.sessionOnlyFiles.length > 0 && (
        <p className="nx-set-hint" data-kind="error">
          {kst('sessionOnly', { files: list(state.sessionOnlyFiles) })}
        </p>
      )}
      <p className="nx-set-hint">{kst('weakFix')}</p>
    </div>
  );
}
