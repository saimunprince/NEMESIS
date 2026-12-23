import { useCallback, useEffect, useId, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import type { SkillInstallPreview } from '../../types/ipc';
import { Group, Toggle } from '../settings/ui';
import { Icon } from '../../components/Icon';
import { PERMISSIONS, displayDescription, slugOf } from './logic';
import { flagWords, installError, sx } from './installStrings';

type Status = { enabled: boolean; localOnly: boolean; known: string[] };
type Look = { token: string; preview: SkillInstallPreview };

/**
 * Plan R14: install a skill from a known name or a GitHub link. Off until the user turns it on.
 * The page only asks main to look (download + check) and then to install by token: the skill's text
 * never comes back from here, and main asks for the final yes in its own window.
 */
export function InstallFromWeb({ ipc, onInstalled }: { ipc: IpcClient; onInstalled: (name: string) => void }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [source, setSource] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [look, setLook] = useState<Look | null>(null);
  const [rename, setRename] = useState('');
  const ids = useId();

  const load = useCallback(async () => {
    const res = await ipc.invoke('skills-install-status');
    if (res && res.ok === true) setStatus({ enabled: res.enabled, localOnly: res.localOnly, known: res.known });
    else setStatus({ enabled: false, localOnly: false, known: [] });
  }, [ipc]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!status) return null;

  const setEnabled = async (on: boolean) => {
    setError('');
    const res = await ipc.invoke('skills-install-enable', { enabled: on });
    if (!(res && res.ok === true)) setError(installError(res && 'code' in res ? res.code : undefined));
    if (!on) setLook(null);
    await load();
  };

  const lookAt = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLook(null);
    if (!source.trim()) return setError(installError('empty'));
    setBusy(true);
    const res = await ipc.invoke('skills-install-preview', { source: source.trim() });
    setBusy(false);
    if (res && res.ok === true) {
      setLook({ token: res.token, preview: res.preview });
      setRename(res.preview.exists ? '' : res.preview.name);
    } else setError(installError(res && 'code' in res ? res.code : undefined));
  };

  const install = async () => {
    if (!look) return;
    setError('');
    const p = look.preview;
    const name = p.exists ? slugOf(rename) : p.name;
    if (p.exists && (!name || name === p.name)) return setError(installError('exists'));
    setBusy(true);
    const res = await ipc.invoke('skills-install', p.exists ? { token: look.token, name } : { token: look.token });
    setBusy(false);
    if (res && res.ok === true) {
      setLook(null);
      setSource('');
      onInstalled(res.skill?.name || name);
    } else setError(installError(res && 'code' in res ? res.code : undefined, p.refusals));
  };

  const p = look?.preview;
  return (
    <Group title={sx('sk.web.title')}>
      <Toggle label={sx('sk.web.switch')} checked={status.enabled} onChange={(on) => void setEnabled(on)} hint={sx('sk.web.switchHint')} />
      {status.enabled && status.localOnly && (
        <p className="nx-set-hint" data-kind="error" role="status">
          {sx('sk.web.localOnly')}
        </p>
      )}
      {status.enabled && !status.localOnly && (
        <form className="nx-skill-install" onSubmit={(e) => void lookAt(e)} noValidate>
          <label className="nx-set-label" htmlFor={`${ids}-source`}>
            {sx('sk.web.label')}
          </label>
          <div className="nx-skill-install-row">
            <input id={`${ids}-source`} className="nx-input" value={source} maxLength={2000} spellCheck={false} placeholder={sx('sk.web.placeholder')} onChange={(e) => setSource(e.target.value)} />
            <button type="submit" className="nx-btn nx-btn-small" disabled={busy}>
              {busy && !look ? sx('sk.web.looking') : sx('sk.web.look')}
            </button>
          </div>
          <p className="nx-set-hint">{status.known.length ? sx('sk.web.known', { names: status.known.join(', ') }) : sx('sk.web.noKnown')}</p>
        </form>
      )}
      {error && (
        <p className="nx-set-hint" data-kind="error" role="alert">
          {error}
        </p>
      )}
      {p && look && (
        <div className="nx-skill-preview" aria-label={p.name}>
          <h4 className="nx-skill-name">
            {p.name}
            {p.version ? ` · v${p.version}` : ''}
          </h4>
          <p>{displayDescription(p.description)}</p>
          {p.whenToUse && <p className="nx-set-hint">{sx('sk.web.when', { when: p.whenToUse })}</p>}
          <p className="nx-set-hint">{sx('sk.web.from', { source: p.source })}</p>
          <p className="nx-set-hint">{sx('sk.web.size', { bytes: p.bytes, chars: p.bodyChars })}</p>
          {p.permissions.length ? (
            <>
              <p className="nx-set-label">{sx('sk.web.asks')}</p>
              <ul className="nx-skill-asks">
                {p.permissions.map((id) => (
                  <li key={id}>{PERMISSIONS.find((x) => x.id === id)?.label ?? id}</li>
                ))}
              </ul>
            </>
          ) : (
            <p className="nx-set-hint">{sx('sk.web.asksNothing')}</p>
          )}
          {p.needsConfirmation && (
            <p className="nx-set-hint" data-kind="error">
              {sx('sk.web.powerful')}
            </p>
          )}
          {p.dropped.length > 0 && <p className="nx-set-hint">{sx('sk.web.dropped', { keys: p.dropped.join(', ') })}</p>}
          {p.flags.length > 0 && (
            <p className="nx-set-hint" data-kind="error" role="alert">
              {sx('sk.web.flagged', { what: flagWords(p.flags) })}
            </p>
          )}
          {p.problems.length > 0 && (
            <div className="nx-skill-notes" data-kind="warn">
              <h4 className="nx-micro">{sx('sk.web.problems')}</h4>
              <ul>
                {p.problems.map((x) => (
                  <li key={x}>{x}</li>
                ))}
              </ul>
            </div>
          )}
          {p.refusals.length > 0 && (
            <p className="nx-set-hint" data-kind="error" role="alert">
              {installError('refused', p.refusals)}
            </p>
          )}
          <details>
            <summary className="nx-micro">{sx('sk.web.instructions')}</summary>
            <pre className="nx-skill-preview-body">{p.bodyPreview}</pre>
          </details>
          {p.exists && (
            <div className="nx-field">
              <label className="nx-set-label" htmlFor={`${ids}-rename`}>
                {sx('sk.web.exists', { name: p.name })}
              </label>
              <input id={`${ids}-rename`} className="nx-input" value={rename} maxLength={80} spellCheck={false} placeholder={sx('sk.web.newName')} onChange={(e) => setRename(e.target.value)} />
            </div>
          )}
          <div className="nx-set-actions">
            <button type="button" className="nx-btn nx-btn-primary nx-btn-small" disabled={busy || p.refusals.length > 0} onClick={() => void install()}>
              <Icon name="plus" size={12} /> {sx('sk.web.install')}
            </button>
            <button type="button" className="nx-btn nx-btn-ghost nx-btn-small" disabled={busy} onClick={() => setLook(null)}>
              {sx('sk.web.discard')}
            </button>
          </div>
        </div>
      )}
    </Group>
  );
}
