import { useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import { t } from '../../i18n';
import { Icon } from '../../components/Icon';
import '../../styles/polish-design-pages2.css';

/** A typed address → an https URL, or null. Bare names get https://; http is upgraded. */
export function cleanAddress(raw: string): string | null {
  const text = raw.trim();
  if (!text || /\s/.test(text)) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`;
  try {
    const u = new URL(withScheme);
    if (u.protocol === 'http:') u.protocol = 'https:';
    if (u.protocol !== 'https:' || !u.hostname.includes('.')) return null;
    return u.toString();
  } catch {
    return null;
  }
}

/**
 * The browser window (main.js open-neural-browser → `#mode=browser&url=…`). This window shows the
 * address and opens it in the user's own browser; it never loads the site itself.
 *
 * App windows still never load websites (no remote pages in a window with the preload, no
 * webview). Since Phase D (docs/DECISIONS.md 0006) the one exception is the Jarvis Browser panel
 * (features/browser/BrowserPanel.tsx): each tab is a WebContentsView with no preload, its own
 * session and the web agent's guards (electron/services/browser/), placed over the panel by main.
 */
export function BrowserWindowPage({ ipc, url }: { ipc: IpcClient; url: string }) {
  const first = cleanAddress(url) ?? '';
  const [address, setAddress] = useState(first);
  const [note, setNote] = useState('');

  const open = async (target: string) => {
    const clean = cleanAddress(target);
    if (!clean) return setNote(t('browser.bad'));
    const res = await ipc.invoke('open-external-link', clean);
    setNote(res && (res.success === true || res.ok === true) ? t('browser.opened') : t('browser.failed'));
  };

  return (
    <div className="nx-win nx-browser">
      <header className="nx-win-bar">
        <Icon name="globe" size={15} />
        <h1 className="nx-win-title">{t('browser.title')}</h1>
        <div className="nx-win-buttons">
          <button type="button" className="nx-icon-btn nx-icon-btn-small" onClick={() => void ipc.invoke('minimize-window')} aria-label={t('win.minimize')} title={t('win.minimize')}>
            <Icon name="minus" size={14} />
          </button>
          <button type="button" className="nx-icon-btn nx-icon-btn-small" onClick={() => void ipc.invoke('close-window')} aria-label={t('common.close')} title={t('common.close')}>
            <Icon name="close" size={14} />
          </button>
        </div>
      </header>
      <main className="nx-win-body nx-browser-body">
        <form
          className="nx-browser-bar"
          onSubmit={(e) => {
            e.preventDefault();
            void open(address);
          }}
        >
          <label className="nx-sr-only" htmlFor="nx-browser-address">
            {t('browser.address')}
          </label>
          <input id="nx-browser-address" className="nx-input" value={address} placeholder={t('browser.placeholder')} onChange={(e) => setAddress(e.target.value)} spellCheck={false} autoFocus />
          <button type="submit" className="nx-btn nx-btn-primary" disabled={!address.trim()}>
            {t('browser.open')}
          </button>
        </form>
        <p className="nx-browser-hint">{t('browser.hint')}</p>
        {first && (
          <div className="nx-card nx-browser-card">
            <span className="nx-micro">{t('browser.asked')}</span>
            <span className="nx-browser-url">{first}</span>
          </div>
        )}
        {note && (
          <p className="nx-set-status" role="status">
            {note}
          </p>
        )}
      </main>
    </div>
  );
}
