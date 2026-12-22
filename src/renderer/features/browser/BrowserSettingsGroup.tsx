import { useCallback, useEffect, useId, useState } from 'react';
import { t, type MessageKey } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import type { BrowserDownload, BrowserSettings } from '../../types/ipc';
import { Select } from '../../components/Select';
import { Group, LoadError, Loading, SaveStatus, Toggle, useSaveState } from '../settings/ui';
import { browserError } from './strings';
import './browser.css';

const ENGINES: readonly BrowserSettings['searchEngine'][] = ['duckduckgo', 'google', 'bing'];
/** A download in one of these states can still be stopped (electron/services/browser/downloads.js). */
const STOPPABLE: ReadonlySet<BrowserDownload['state']> = new Set(['asking', 'progressing', 'paused']);

/**
 * Settings > Safety: the Jarvis Browser's own settings (electron/services/browser/settings.js),
 * QA-INV-05. Keeping a history list (on unless switched off), keeping logins between runs (off
 * unless switched on), and what the address bar searches with. Nothing changes until the person
 * flips a control; the defaults stay as main keeps them.
 */
export function BrowserSettingsGroup({ ipc }: { ipc: IpcClient }) {
  const [settings, setSettings] = useState<BrowserSettings | null>(null);
  const [error, setError] = useState(false);
  const save = useSaveState();
  const engineId = useId();

  const load = useCallback(async () => {
    setError(false);
    const r = await ipc.invoke('browser:settings-get').catch(() => null);
    if (r && r.ok) setSettings(r.settings);
    else setError(true);
  }, [ipc]);

  useEffect(() => {
    void load();
  }, [load]);

  const change = async (patch: Partial<BrowserSettings>) => {
    save.saving();
    const r = await ipc.invoke('browser:settings-set', patch).catch(() => null);
    if (r && r.ok) {
      setSettings(r.settings);
      save.saved();
    } else {
      save.failed(browserError(r && !r.ok ? r.code : undefined, t('br.set.notSaved')));
    }
  };

  return (
    <Group title={t('br.set.title')} hint={t('br.set.hint')}>
      {settings === null && !error && <Loading />}
      {error && <LoadError text={t('br.set.failed')} onRetry={() => void load()} />}
      {settings && (
        <>
          <Toggle label={t('br.set.history')} hint={t('br.set.historyHint')} checked={settings.recordHistory} disabled={save.busy} onChange={(on) => void change({ recordHistory: on })} />
          <Toggle label={t('br.set.keepLogins')} hint={t('br.set.keepLoginsHint')} checked={settings.persistProfile} disabled={save.busy} onChange={(on) => void change({ persistProfile: on })} />
          <div className="nx-set-row">
            <label className="nx-set-label" htmlFor={engineId}>
              {t('br.set.engine')}
            </label>
            <Select
              id={engineId}
              value={settings.searchEngine}
              disabled={save.busy}
              onChange={(v) => void change({ searchEngine: v as BrowserSettings['searchEngine'] })}
              options={ENGINES.map((e) => ({ value: e, label: t(`br.set.engine.${e}` as MessageKey) }))}
            />
          </div>
          <p className="nx-set-hint" data-testid="browser-downloads-folder">
            {settings.downloadsDir ? t('br.set.folder', { folder: settings.downloadsDir }) : t('br.set.folderDefault')}
          </p>
          <SaveStatus state={save.state} />
        </>
      )}
    </Group>
  );
}

/** Settings > Safety: the Jarvis Browser's downloads this run, newest first, with Cancel for one still going. */
export function BrowserDownloadsGroup({ ipc }: { ipc: IpcClient }) {
  const [list, setList] = useState<BrowserDownload[] | null>(null);
  const [error, setError] = useState(false);
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    setError(false);
    const r = await ipc.invoke('browser:downloads').catch(() => null);
    if (r && r.ok) setList(r.downloads);
    else setError(true);
  }, [ipc]);

  useEffect(() => {
    void load();
    return ipc.on('browser:event', (event) => {
      if (event?.type === 'download') void load();
    });
  }, [ipc, load]);

  const cancel = async (id: string) => {
    setNotice('');
    const r = await ipc.invoke('browser:download-cancel', { id }).catch(() => null);
    if (!r || !r.ok) setNotice(browserError(r && !r.ok ? r.code : undefined));
    void load();
  };

  return (
    <Group title={t('br.dl.title')}>
      {list === null && !error && <Loading />}
      {error && <LoadError text={t('br.dl.failed')} onRetry={() => void load()} />}
      {list !== null && list.length === 0 && <p className="nx-set-hint">{t('br.dl.none')}</p>}
      {list !== null && list.length > 0 && (
        <ul className="nx-site-perms" aria-label={t('br.dl.title')}>
          {list.map((d, i) => (
            <li key={d.id ?? `refused-${i}`}>
              <span className="nx-site-perm-site">{d.fileName || d.url}</span>
              <span className="nx-micro">{t(`br.dl.state.${d.state}` as MessageKey)}</span>
              {d.id && STOPPABLE.has(d.state) && (
                <button type="button" className="nx-btn nx-btn-small nx-btn-ghost" aria-label={t('br.dl.cancelNamed', { file: d.fileName || d.url })} onClick={() => void cancel(d.id as string)}>
                  {t('br.dl.cancel')}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {notice && (
        <p className="nx-set-status" data-kind="error" role="alert">
          {notice}
        </p>
      )}
    </Group>
  );
}
