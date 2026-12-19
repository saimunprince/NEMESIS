import { useCallback, useEffect, useId, useState } from 'react';
import type { FormEvent } from 'react';
import { language } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import {
  addConnector,
  listConnectors,
  onConnectorEvent,
  previewConnector,
  removeConnector,
  setConnector,
  splitArgs,
  testConnector,
  type Connector,
  type ConnectorDraft,
  type ConnectorFail,
  type ConnectorList,
  type ConnectorPolicy,
  type ConnectorPreview,
  type ConnectorTool,
} from '../../services/connectors';
import { Group, Loading, SaveStatus, Section, Segmented, Toggle, useSaveState, type Choice } from '../settings/ui';
import { connError, cx } from './strings';
import '../../styles/connectors.css';

const when = (at: number) => new Date(at).toLocaleString(language() === 'bn' ? 'bn-BD' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' });

const policyChoices = (): readonly Choice<ConnectorPolicy>[] => [
  { value: 'ask', label: cx('conn.policy.ask'), hint: cx('conn.policy.askHint') },
  { value: 'reads', label: cx('conn.policy.reads'), hint: cx('conn.policy.readsHint') },
  { value: 'all', label: cx('conn.policy.all'), hint: cx('conn.policy.allHint') },
];

/**
 * Settings → Connectors (B1): the MCP servers the user added, each with its permission, status, Test
 * and Remove, and the form to add one. A local program is shown as the exact command line that will
 * run and is added only after the user confirms that line.
 */
export function ConnectorsSection({ ipc }: { ipc: IpcClient }) {
  const [data, setData] = useState<ConnectorList | null>(null);
  const [failed, setFailed] = useState<ConnectorFail | null>(null);

  const load = useCallback(async () => {
    const res = await listConnectors(ipc);
    if (res.ok) {
      setData(res);
      setFailed(null);
    } else {
      setFailed(res);
      if (res.code === 'locked') setData(null);
    }
  }, [ipc]);

  useEffect(() => {
    void load();
    return onConnectorEvent(ipc, (e) => {
      if (e.type === 'changed') void load();
    });
  }, [ipc, load]);

  return (
    <Section id="nx-conn" title={cx('conn.title')} intro={cx('conn.intro')}>
      <p className="nx-conn-note" role="note">
        {cx('conn.brainNote')}
      </p>
      {!data ? (
        failed?.code === 'locked' ? (
          <p className="nx-set-hint">{cx('conn.locked')}</p>
        ) : failed ? (
          <p className="nx-set-hint" data-kind="error">
            {connError(failed)}
          </p>
        ) : (
          <Loading what={cx('conn.title')} />
        )
      ) : (
        <>
          {(data.leftoverTokens ?? 0) > 0 && (
            <p className="nx-set-hint" data-kind="error" role="status">
              {cx('conn.leftover', { n: data.leftoverTokens ?? 0 })}
            </p>
          )}
          <Group title={cx('conn.title')}>
            {data.connectors.length === 0 ? (
              <p className="nx-set-hint">{cx('conn.none')}</p>
            ) : (
              <ul className="nx-conn-list">
                {data.connectors.map((c) => (
                  <ConnectorRow key={c.id} ipc={ipc} connector={c} onChanged={load} />
                ))}
              </ul>
            )}
          </Group>
          {data.connectors.length < data.max ? <AddConnector ipc={ipc} secureStorage={data.secureStorage} onAdded={load} /> : <p className="nx-set-hint">{cx('conn.max', { max: data.max })}</p>}
        </>
      )}
    </Section>
  );
}

function statusText(c: Connector): string {
  const s = c.status;
  if (s.state === 'connected') return s.toolCount === 1 ? cx('conn.status.connectedOne') : cx('conn.status.connected', { n: s.toolCount });
  if (s.state === 'error') return cx('conn.status.error', { error: s.error });
  return cx('conn.status.untested');
}

function where(c: Connector): string {
  if (c.kind === 'local') return cx('conn.local');
  return c.remote ? cx('conn.remoteBadge', { host: c.host ?? '' }) : cx('conn.loopback', { host: c.host ?? '' });
}

function ConnectorRow({ ipc, connector: c, onChanged }: { ipc: IpcClient; connector: Connector; onChanged: () => void }) {
  const save = useSaveState();
  const [testing, setTesting] = useState(false);
  const [tools, setTools] = useState<ConnectorTool[]>(c.tools);
  const [removing, setRemoving] = useState(false);
  const toolsId = useId();

  useEffect(() => setTools(c.tools), [c.tools]);

  const patch = async (p: { enabled?: boolean; policy?: ConnectorPolicy }) => {
    save.saving();
    const res = await setConnector(ipc, c.id, p);
    if (!res.ok) {
      save.failed(connError(res));
      return;
    }
    save.saved();
    onChanged();
  };

  const test = async () => {
    setTesting(true);
    save.reset();
    const res = await testConnector(ipc, c.id);
    setTesting(false);
    if (res.ok) setTools(res.tools);
    else if (res.code !== 'test_failed') save.failed(connError(res));
    onChanged();
  };

  const remove = async () => {
    save.saving();
    const res = await removeConnector(ipc, c.id);
    setRemoving(false);
    if (!res.ok) {
      save.failed(connError(res));
      return;
    }
    save.reset();
    onChanged();
  };

  return (
    <li className="nx-conn-item" data-state={c.status.state} data-enabled={c.enabled ? 'true' : 'false'} aria-label={c.name}>
      <div className="nx-conn-head">
        <span className="nx-conn-name">{c.name}</span>
        <span className="nx-conn-badge" data-remote={c.remote ? 'true' : undefined}>
          {where(c)}
        </span>
      </div>
      <p className="nx-conn-target" title={c.kind === 'local' ? c.commandLine : c.url}>
        <code>{c.kind === 'local' ? c.commandLine : c.url}</code>
        {c.kind === 'remote' && c.hasToken && <span className="nx-conn-meta"> · {cx('conn.tokenSaved')}</span>}
      </p>
      {c.kind === 'local' && (c.env?.length ?? 0) > 0 && (
        <p className="nx-conn-meta">
          {c.env!.map((e) => (e.secret ? `${e.name} (${cx('conn.secretValue')})` : `${e.name}=${e.value}`)).join(' · ')}
        </p>
      )}
      <p className="nx-conn-status" data-state={c.status.state} role="status">
        {statusText(c)}
        {c.status.state !== 'untested' && <span className="nx-conn-meta"> · {cx('conn.status.at', { when: when(c.status.at) })}</span>}
      </p>
      <Toggle label={cx('conn.enabled')} checked={c.enabled} onChange={(on) => void patch({ enabled: on })} disabled={save.busy} hint={cx('conn.enabledHint')} />
      <Segmented label={cx('conn.policy')} value={c.policy} choices={policyChoices()} onChange={(p) => void patch({ policy: p })} disabled={save.busy} />
      <div className="nx-set-actions nx-conn-actions">
        <button type="button" className="nx-btn nx-btn-small" onClick={() => void test()} disabled={testing || save.busy} title={cx('conn.testHint')}>
          {testing ? cx('conn.testing') : cx('conn.test')}
        </button>
        {removing ? (
          <span className="nx-conn-confirm" role="group" aria-label={cx('conn.removeConfirm', { name: c.name })}>
            <span>{cx('conn.removeConfirm', { name: c.name })}</span>
            <button type="button" className="nx-btn nx-btn-small nx-btn-danger" onClick={() => void remove()} disabled={save.busy}>
              {cx('conn.removeYes')}
            </button>
            <button type="button" className="nx-btn nx-btn-small" onClick={() => setRemoving(false)}>
              {cx('conn.cancel')}
            </button>
          </span>
        ) : (
          <button type="button" className="nx-btn nx-btn-small" onClick={() => setRemoving(true)} disabled={save.busy}>
            {cx('conn.remove')}
          </button>
        )}
      </div>
      <details className="nx-conn-tools">
        <summary id={toolsId}>
          {cx('conn.tools')} ({tools.length})
        </summary>
        {tools.length === 0 ? (
          <p className="nx-set-hint">{cx('conn.toolsNone')}</p>
        ) : (
          <ul aria-labelledby={toolsId}>
            {tools.map((tool) => (
              <li key={tool.name}>
                <code>{tool.name}</code> <span className="nx-conn-tag" data-read={tool.readOnly ? 'true' : undefined}>{tool.readOnly ? cx('conn.toolRead') : cx('conn.toolWrite')}</span>
                {tool.description && <span className="nx-conn-desc">{tool.description}</span>}
              </li>
            ))}
          </ul>
        )}
      </details>
      <SaveStatus state={save.state} />
    </li>
  );
}

interface EnvRow {
  name: string;
  value: string;
  secret: boolean;
}

function AddConnector({ ipc, secureStorage, onAdded }: { ipc: IpcClient; secureStorage: boolean; onAdded: () => void }) {
  const save = useSaveState();
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<'local' | 'remote'>('local');
  const [name, setName] = useState('');
  const [command, setCommand] = useState('');
  const [args, setArgs] = useState('');
  const [env, setEnv] = useState<EnvRow[]>([]);
  const [url, setUrl] = useState('');
  const [token, setToken] = useState('');
  const [tokenHeader, setTokenHeader] = useState('');
  const [policy, setPolicy] = useState<ConnectorPolicy>('ask');
  const [preview, setPreview] = useState<ConnectorPreview | null>(null);
  const ids = { name: useId(), command: useId(), args: useId(), url: useId(), token: useId(), header: useId() };

  const draft = (): ConnectorDraft =>
    kind === 'local'
      ? { kind, name, command, args: splitArgs(args), env: env.filter((e) => e.name || e.value), policy }
      : { kind, name, url, token, tokenHeader, policy };

  const reset = () => {
    setName('');
    setCommand('');
    setArgs('');
    setEnv([]);
    setUrl('');
    setToken('');
    setTokenHeader('');
    setPolicy('ask');
    setPreview(null);
  };

  // Any change after "Check" goes back to the form: only the line the user saw can be confirmed.
  const edit = <T,>(set: (v: T) => void) => (v: T) => {
    setPreview(null);
    set(v);
  };

  const check = async (e: FormEvent) => {
    e.preventDefault();
    save.saving();
    const res = await previewConnector(ipc, draft());
    if (!res.ok) {
      save.failed(connError(res));
      return;
    }
    save.reset();
    setPreview(res);
  };

  const confirm = async () => {
    if (!preview) return;
    save.saving();
    const res = await addConnector(ipc, draft(), preview.kind === 'local' ? preview.commandLine : undefined);
    if (!res.ok) {
      save.failed(connError(res));
      return;
    }
    const result = res.test.ok
      ? res.test.status.state === 'connected' && res.test.tools.length === 1
        ? cx('conn.status.connectedOne')
        : cx('conn.status.connected', { n: res.test.tools.length })
      : cx('conn.status.error', { error: connError(res.test) });
    reset();
    setOpen(false);
    save.saved(cx('conn.added', { result }));
    onAdded();
  };

  if (!open) {
    return (
      <Group>
        <div className="nx-set-actions">
          <button type="button" className="nx-btn nx-btn-small" onClick={() => setOpen(true)}>
            {cx('conn.add')}
          </button>
        </div>
        <SaveStatus state={save.state} />
      </Group>
    );
  }

  const needsSecret = (kind === 'remote' && token.trim() !== '') || (kind === 'local' && env.some((e) => e.secret && e.value));
  return (
    <Group title={cx('conn.add')}>
      <form className="nx-set-form nx-conn-form" onSubmit={check} noValidate>
        <Segmented
          label={cx('conn.kind')}
          value={kind}
          choices={[
            { value: 'local', label: cx('conn.kindLocal'), hint: cx('conn.kindLocalHint') },
            { value: 'remote', label: cx('conn.kindRemote'), hint: cx('conn.kindRemoteHint') },
          ]}
          onChange={edit(setKind)}
        />
        <label className="nx-set-label" htmlFor={ids.name}>
          {cx('conn.name')}
        </label>
        <input id={ids.name} className="nx-input" value={name} maxLength={40} onChange={(e) => edit(setName)(e.target.value)} />
        {kind === 'local' ? (
          <>
            <label className="nx-set-label" htmlFor={ids.command}>
              {cx('conn.command')}
            </label>
            <input id={ids.command} className="nx-input nx-conn-mono" value={command} spellCheck={false} onChange={(e) => edit(setCommand)(e.target.value)} aria-describedby={`${ids.command}-h`} />
            <p id={`${ids.command}-h`} className="nx-set-hint">
              {cx('conn.commandHint')}
            </p>
            <label className="nx-set-label" htmlFor={ids.args}>
              {cx('conn.args')}
            </label>
            <input id={ids.args} className="nx-input nx-conn-mono" value={args} spellCheck={false} onChange={(e) => edit(setArgs)(e.target.value)} aria-describedby={`${ids.args}-h`} />
            <p id={`${ids.args}-h`} className="nx-set-hint">
              {cx('conn.argsHint')}
            </p>
            <fieldset className="nx-conn-env">
              <legend className="nx-set-label">{cx('conn.env')}</legend>
              {env.map((row, i) => (
                <div className="nx-conn-env-row" key={i}>
                  <input className="nx-input nx-conn-mono" aria-label={cx('conn.envName')} placeholder={cx('conn.envName')} value={row.name} onChange={(e) => edit(setEnv)(env.map((r, j) => (j === i ? { ...r, name: e.target.value } : r)))} />
                  <input
                    className="nx-input nx-conn-mono"
                    aria-label={cx('conn.envValue')}
                    placeholder={cx('conn.envValue')}
                    type={row.secret ? 'password' : 'text'}
                    autoComplete="off"
                    value={row.value}
                    onChange={(e) => edit(setEnv)(env.map((r, j) => (j === i ? { ...r, value: e.target.value } : r)))}
                  />
                  <label className="nx-conn-secret">
                    <input type="checkbox" checked={row.secret} onChange={(e) => edit(setEnv)(env.map((r, j) => (j === i ? { ...r, secret: e.target.checked } : r)))} />
                    {cx('conn.envSecret')}
                  </label>
                  <button type="button" className="nx-btn nx-btn-small" aria-label={cx('conn.envRemove')} onClick={() => edit(setEnv)(env.filter((_, j) => j !== i))}>
                    ×
                  </button>
                </div>
              ))}
              <button type="button" className="nx-btn nx-btn-small" onClick={() => edit(setEnv)([...env, { name: '', value: '', secret: true }])} disabled={env.length >= 30}>
                {cx('conn.envAdd')}
              </button>
              <p className="nx-set-hint">{cx('conn.envHint')}</p>
            </fieldset>
          </>
        ) : (
          <>
            <label className="nx-set-label" htmlFor={ids.url}>
              {cx('conn.url')}
            </label>
            <input id={ids.url} className="nx-input nx-conn-mono" type="url" value={url} spellCheck={false} placeholder="https://" onChange={(e) => edit(setUrl)(e.target.value)} aria-describedby={`${ids.url}-h`} />
            <p id={`${ids.url}-h`} className="nx-set-hint">
              {cx('conn.urlHint')}
            </p>
            <label className="nx-set-label" htmlFor={ids.token}>
              {cx('conn.token')}
            </label>
            <input id={ids.token} className="nx-input nx-conn-mono" type="password" autoComplete="off" value={token} onChange={(e) => edit(setToken)(e.target.value)} aria-describedby={`${ids.token}-h`} />
            <p id={`${ids.token}-h`} className="nx-set-hint">
              {cx('conn.tokenHint')}
            </p>
            <label className="nx-set-label" htmlFor={ids.header}>
              {cx('conn.tokenHeader')}
            </label>
            <input id={ids.header} className="nx-input nx-conn-mono" value={tokenHeader} spellCheck={false} placeholder="Authorization" onChange={(e) => edit(setTokenHeader)(e.target.value)} aria-describedby={`${ids.header}-h`} />
            <p id={`${ids.header}-h`} className="nx-set-hint">
              {cx('conn.tokenHeaderHint')}
            </p>
          </>
        )}
        <Segmented label={cx('conn.policy')} value={policy} choices={policyChoices()} onChange={edit(setPolicy)} />
        {needsSecret && !secureStorage && (
          <p className="nx-conn-warn" role="alert">
            {cx('conn.noSecure')}
          </p>
        )}
        {!preview && (
          <div className="nx-set-actions">
            <button type="submit" className="nx-btn nx-btn-primary" disabled={save.busy}>
              {cx('conn.check')}
            </button>
            <button
              type="button"
              className="nx-btn"
              onClick={() => {
                reset();
                save.reset();
                setOpen(false);
              }}
            >
              {cx('conn.cancel')}
            </button>
          </div>
        )}
      </form>
      {preview && <ConfirmPanel preview={preview} busy={save.busy} onConfirm={() => void confirm()} onCancel={() => setPreview(null)} />}
      <SaveStatus state={save.state} />
    </Group>
  );
}

function ConfirmPanel({ preview, busy, onConfirm, onCancel }: { preview: ConnectorPreview; busy: boolean; onConfirm: () => void; onCancel: () => void }) {
  const titleId = useId();
  return (
    <div className="nx-conn-confirm-panel" role="region" aria-labelledby={titleId}>
      {preview.kind === 'local' ? (
        <>
          <h5 id={titleId} className="nx-conn-confirm-title">
            {cx('conn.confirmLocalTitle')}
          </h5>
          <pre className="nx-conn-line" data-testid="conn-command-line">
            {preview.commandLine}
          </pre>
          <p className="nx-set-hint">{preview.found ? cx('conn.confirmLocalFound', { path: preview.resolved }) : cx('conn.confirmLocalMissing')}</p>
          {preview.launcher === 'cmd' && <p className="nx-set-hint">{cx('conn.confirmLocalCmd')}</p>}
          {preview.envNames.length > 0 && <p className="nx-set-hint">{cx('conn.confirmLocalEnv', { names: preview.envNames.join(', ') })}</p>}
          <p className="nx-conn-warn" role="note">
            {cx('conn.confirmLocalWarn')}
          </p>
        </>
      ) : (
        <>
          <h5 id={titleId} className="nx-conn-confirm-title">
            {cx('conn.confirmRemoteTitle', { host: preview.host })}
          </h5>
          <pre className="nx-conn-line">{preview.url}</pre>
          <p className={preview.remote ? 'nx-conn-warn' : 'nx-set-hint'} role="note">
            {preview.remote ? cx('conn.confirmRemoteWarn', { host: preview.host }) : cx('conn.confirmRemoteLocal')}
          </p>
        </>
      )}
      <div className="nx-set-actions">
        <button type="button" className="nx-btn nx-btn-primary" onClick={onConfirm} disabled={busy}>
          {busy ? cx('conn.adding') : cx('conn.confirmAdd')}
        </button>
        <button type="button" className="nx-btn" onClick={onCancel} disabled={busy}>
          {cx('conn.cancel')}
        </button>
      </div>
    </div>
  );
}
