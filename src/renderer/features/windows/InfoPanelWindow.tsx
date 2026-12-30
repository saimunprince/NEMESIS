import { useEffect, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import type { InfoPanelData } from '../../types/ipc';
import { t, dateLocale } from '../../i18n';
import { Icon } from '../../components/Icon';
import { Markdown } from './markdown';
import '../../styles/polish-design-pages2.css';

type Load = { kind: 'loading' } | { kind: 'missing' } | { kind: 'ready'; data: InfoPanelData };

/** The pictures main fetched for this panel (url → data: URI, '' = failed); anything else is none. */
function pictures(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return Object.fromEntries(Object.entries(raw as Record<string, unknown>).filter(([, v]) => typeof v === 'string')) as Record<string, string>;
}

/**
 * The info panel window (main.js open-info-panel → `?mode=info&panelId=…`): a frameless window with
 * a title and Markdown text from the brain. The same panel id updates it in place.
 */
export function InfoPanelWindow({ ipc, panelId }: { ipc: IpcClient; panelId: string }) {
  const [load, setLoad] = useState<Load>({ kind: 'loading' });

  useEffect(() => {
    let live = true;
    void ipc.invoke('get-info-panel-data', panelId).then((data) => {
      if (!live) return;
      setLoad(data && typeof data === 'object' && (data as { ok?: boolean }).ok !== false ? { kind: 'ready', data: data as InfoPanelData } : { kind: 'missing' });
    });
    const off = ipc.on('info-panel-updated', (data) => {
      if (data.panelId === panelId) setLoad({ kind: 'ready', data });
    });
    return () => {
      live = false;
      off();
    };
  }, [ipc, panelId]);

  const title = load.kind === 'ready' && typeof load.data.title === 'string' && load.data.title.trim() ? load.data.title : t('info.untitled');
  useEffect(() => {
    document.title = `${title} · ${t('app.name')}`;
  }, [title]);

  const close = () => void ipc.invoke('close-info-panel', { panelId });
  const openLink = (url: string, text: string) => void ipc.invoke('open-external-link', { url, text });

  return (
    <div className="nx-win nx-info" data-theme={load.kind === 'ready' ? String(load.data.theme || 'cyan') : 'cyan'}>
      <header className="nx-win-bar">
        <Icon name="note" size={15} />
        <h1 className="nx-win-title">{title}</h1>
        <div className="nx-win-buttons">
          <button type="button" className="nx-icon-btn nx-icon-btn-small" onClick={() => void ipc.invoke('minimize-window')} aria-label={t('win.minimize')} title={t('win.minimize')}>
            <Icon name="minus" size={14} />
          </button>
          <button type="button" className="nx-icon-btn nx-icon-btn-small" onClick={close} aria-label={t('common.close')} title={t('common.close')}>
            <Icon name="close" size={14} />
          </button>
        </div>
      </header>
      <main className="nx-win-body">
        {load.kind === 'loading' && (
          <p className="nx-status-empty" role="status">
            <span className="nx-spinner" aria-hidden="true" /> {t('panel.loading')}
          </p>
        )}
        {load.kind === 'missing' && <p className="nx-status-empty">{t('info.missing')}</p>}
        {load.kind === 'ready' &&
          (typeof load.data.content === 'string' && load.data.content.trim() ? <Markdown source={load.data.content} onLink={openLink} media={pictures(load.data.media)} /> : <p className="nx-status-empty">{t('info.empty')}</p>)}
      </main>
      {load.kind === 'ready' && load.data.updatedAt ? (
        <footer className="nx-win-foot">{t('info.updated', { time: new Date(load.data.updatedAt).toLocaleTimeString(dateLocale(), { hour: 'numeric', minute: '2-digit' }) })}</footer>
      ) : null}
    </div>
  );
}
