import { ipc as sharedIpc, type IpcClient } from '../../services/ipc';
import { stopChrome, useChromeStatus } from '../../services/chromeControl';
import { cx } from './strings';

/**
 * Privacy strip: "Controlling Chrome: <site>" for exactly as long as Jarvis holds a tab of the user's own
 * Chrome (main chrome-control.js), with Stop beside it. Nothing is shown when no tab is handed over.
 */
export function ChromeFlag({ ipc = sharedIpc() }: { ipc?: IpcClient }) {
  const status = useChromeStatus(ipc);
  if (!status || !status.enabled || status.locked || status.tabs.length === 0) return null;
  const last = status.tabs[status.tabs.length - 1];
  const more = status.tabs.length - 1;
  const label = more > 0 ? cx('chrome.flagMore', { site: last.site, more }) : cx('chrome.flag', { site: last.site });
  return (
    <>
      <span className="nx-flag" data-on="true" data-tone="live" title={cx('chrome.flagHint')} data-testid="chrome-flag">
        <span className="nx-flag-dot" aria-hidden="true" />
        {label}
      </span>
      <button type="button" className="nx-flag-btn" onClick={() => void stopChrome(ipc)} title={cx('chrome.flagHint')}>
        <span>{cx('chrome.stop')}</span>
      </button>
    </>
  );
}
