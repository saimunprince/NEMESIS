import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { IpcClient } from '../../services/ipc';
import { copyText } from '../../services/copyText';
import {
  addChromeSite, chromeStatus, onChromeEvent, openExtensionFolder, pairChrome, removeChromeSite,
  setChromeEnabled, stopChrome, unpairChrome, type ChromeFail, type ChromeStatus,
} from '../../services/chromeControl';
import { Group, Loading, Toggle } from '../settings/ui';
import { chromeError, cx, type ChromeKey } from './strings';
import '../../styles/chrome-control.css';

/**
 * Settings → Safety → Chrome control (B9): off by default. The switch, the user's allowlist of sites,
 * the one-time extension set-up with pairing, and the tabs Jarvis holds now (each with Stop).
 */
export function ChromeGroup({ ipc }: { ipc: IpcClient }) {
  const [status, setStatus] = useState<ChromeStatus | null>(null);
  const [failed, setFailed] = useState<ChromeFail | null>(null);
  const [busy, setBusy] = useState(false);
  const [site, setSite] = useState('');
  const [note, setNote] = useState('');
  const [code, setCode] = useState('');

  const load = useCallback(async () => {
    const r = await chromeStatus(ipc);
    if (r.ok) { setStatus(r); setFailed(null); } else setFailed(r);
  }, [ipc]);

  useEffect(() => {
    void load();
    return onChromeEvent(ipc, (e) => setStatus(e.status));
  }, [ipc, load]);

  const act = async (fn: () => Promise<ChromeStatus | ChromeFail>, after?: () => void) => {
    setBusy(true);
    setNote('');
    const r = await fn();
    setBusy(false);
    if (r.ok) { setStatus(r); after?.(); } else setNote(chromeError(r));
  };

  if (failed?.code === 'locked' || status?.locked) {
    return <Group title={cx('chrome.title')}><p className="nx-set-hint">{cx('chrome.locked')}</p></Group>;
  }
  if (!status) {
    return (
      <Group title={cx('chrome.title')}>
        {failed ? <p className="nx-set-hint" data-kind="error">{chromeError(failed)}</p> : <Loading />}
      </Group>
    );
  }

  const add = (e: FormEvent) => {
    e.preventDefault();
    if (!site.trim()) return;
    void act(() => addChromeSite(ipc, site.trim()), () => setSite(''));
  };
  const pair = async () => {
    setBusy(true);
    setNote('');
    const r = await pairChrome(ipc);
    setBusy(false);
    if (r.ok) { setStatus(r.status); setCode(r.code); } else setNote(chromeError(r));
  };
  const state: string = !status.enabled ? cx('chrome.state.off')
    : !status.paired ? cx('chrome.state.notPaired')
    : status.connected ? cx('chrome.state.connected', { version: status.extensionVersion || '?' })
    : cx('chrome.state.waiting');

  return (
    <Group title={cx('chrome.title')}>
      <p className="nx-set-hint">{cx('chrome.intro')}</p>
      <Toggle
        label={cx('chrome.enable')}
        checked={status.enabled}
        onChange={(on) => void act(() => setChromeEnabled(ipc, on), () => setCode(''))}
        disabled={busy}
        hint={cx('chrome.enableHint')}
      />
      <p className="nx-chrome-state" data-on={status.connected ? 'true' : undefined} role="status">{state}</p>
      {status.problem && <p className="nx-set-hint" data-kind="warn">{cx(`chrome.problem.${status.problem}` as ChromeKey)}</p>}

      {status.enabled && (
        <>
          <h5 className="nx-chrome-sub">{cx('chrome.sites')}</h5>
          <p className="nx-set-hint">{cx('chrome.sitesHint')}</p>
          {status.sites.length === 0 ? (
            <p className="nx-set-hint">{cx('chrome.noSites')}</p>
          ) : (
            <ul className="nx-chrome-list">
              {status.sites.map((s) => (
                <li key={s} className="nx-chrome-row">
                  <span className="nx-chrome-site">{s}</span>
                  <button type="button" className="nx-btn nx-btn-small nx-btn-ghost" disabled={busy} title={cx('chrome.removeHint')} onClick={() => void act(() => removeChromeSite(ipc, s))}>
                    {cx('chrome.remove')}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <form className="nx-chrome-add" onSubmit={add}>
            <input
              className="nx-input"
              type="text"
              value={site}
              placeholder={cx('chrome.addPlaceholder')}
              aria-label={cx('chrome.sites')}
              onChange={(e) => setSite(e.target.value)}
              disabled={busy || status.sites.length >= status.limits.sites}
              spellCheck={false}
              autoComplete="off"
            />
            <button type="submit" className="nx-btn nx-btn-small" disabled={busy || !site.trim()}>{cx('chrome.add')}</button>
          </form>
          <p className="nx-set-hint">{cx('chrome.maxSites', { max: status.limits.sites })}</p>

          <h5 className="nx-chrome-sub">{cx('chrome.tabs')}</h5>
          {status.tabs.length === 0 ? (
            <p className="nx-set-hint">{cx('chrome.noTabs')}</p>
          ) : (
            <ul className="nx-chrome-list">
              {status.tabs.map((tab) => (
                <li key={tab.id} className="nx-chrome-row" data-live="true">
                  <span className="nx-chrome-site">{tab.site}</span>
                </li>
              ))}
              <li className="nx-chrome-row">
                <button type="button" className="nx-btn nx-btn-small nx-chrome-stop" onClick={() => void act(() => stopChrome(ipc))}>{cx('chrome.stopAll')}</button>
              </li>
            </ul>
          )}

          <h5 className="nx-chrome-sub">{cx('chrome.setup')}</h5>
          <ol className="nx-chrome-steps">
            <li>{cx('chrome.step1')}</li>
            <li>{cx('chrome.step2')}</li>
            <li>{cx('chrome.step3')}</li>
            <li>{cx('chrome.step4')}</li>
          </ol>
          <div className="nx-chrome-actions">
            <button type="button" className="nx-btn nx-btn-small nx-btn-ghost" disabled={busy} onClick={async () => {
              const r = await openExtensionFolder(ipc);
              if (!r.ok) setNote(chromeError(r));
            }}>
              {cx('chrome.openFolder')}
            </button>
            <button type="button" className="nx-btn nx-btn-small" disabled={busy} onClick={() => void pair()}>
              {status.paired ? cx('chrome.repair') : cx('chrome.pair')}
            </button>
            {status.paired && (
              <button type="button" className="nx-btn nx-btn-small nx-btn-ghost" disabled={busy} onClick={() => void act(() => unpairChrome(ipc), () => setCode(''))}>
                {cx('chrome.unpair')}
              </button>
            )}
          </div>
          <p className="nx-set-hint">{cx('chrome.pairHint')}</p>
          {code && (
            <div className="nx-chrome-code">
              <code data-testid="chrome-code">{cx('chrome.code', { code })}</code>
              <button type="button" className="nx-btn nx-btn-small" onClick={async () => setNote((await copyText(ipc, code)) ? cx('chrome.copied') : cx('chrome.err.failed'))}>
                {cx('chrome.copy')}
              </button>
            </div>
          )}
        </>
      )}
      {note && <p className="nx-set-hint" role="alert">{note}</p>}
    </Group>
  );
}
