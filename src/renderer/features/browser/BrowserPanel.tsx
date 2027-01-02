import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent as ReactKeyboardEvent } from 'react';
import { ipc as sharedIpc } from '../../services/ipc';
import type { IpcClient } from '../../services/ipc';
import { browserError, browserText, permissionWords } from './strings';
import { t as tr } from '../../i18n';
import { browserPanelMounted, useBrowserOverlay } from '../../services/browser/overlay';
import './browser.css';
import type { BrowserEvent, BrowserHistoryEntry, BrowserBookmark, BrowserPermissionAsk, BrowserTab } from '../../types/ipc';


/**
 * Jarvis Browser panel (docs/JARVIS_WORKSPACE_PLAN.md Phase D). The page itself is NOT in this
 * DOM: it is a WebContentsView the main process places over the `stage` rectangle this component
 * reports (browser:set-view). Anything drawn over the stage (the menu below) tells the main
 * process first (browser:overlay), because a native view covers the DOM.
 *
 * Registered in the hub by features/workspaces/panels/BrowserWorkspacePanel.tsx.
 */
export interface BrowserPanelProps {
  /** The workspace whose tabs this panel shows; null = tabs not tied to one. */
  workspaceId?: string | null;
  /** false while the panel is hidden (another workspace, minimised): the page is taken off screen. */
  visible?: boolean;
  /** The address the first tab opens with, when the workspace has no tabs. */
  initialUrl?: string;
  /** Tests pass a fake client. */
  ipc?: IpcClient;
}

const message = browserError;

export function BrowserPanel({ workspaceId = null, visible = true, initialUrl = '', ipc: client }: BrowserPanelProps) {
  const api = client ?? sharedIpc();
  const ws = workspaceId ?? undefined;
  const [tabs, setTabs] = useState<BrowserTab[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [address, setAddress] = useState('');
  const [editing, setEditing] = useState(false);
  const [notice, setNotice] = useState('');
  const [findOpen, setFindOpen] = useState(false);
  const [findText, setFindText] = useState('');
  const [findResult, setFindResult] = useState<{ active: number; matches: number } | null>(null);
  const [menu, setMenu] = useState<null | 'bookmarks' | 'history'>(null);
  const [bookmarks, setBookmarks] = useState<BrowserBookmark[]>([]);
  const [history, setHistory] = useState<BrowserHistoryEntry[]>([]);
  const [downloading, setDownloading] = useState(0);
  // A site's permission questions (camera, microphone, location, notifications, clipboard): asked here, one at a time.
  const [asks, setAsks] = useState<BrowserPermissionAsk[]>([]);
  // The page steps aside while a question is up, so it cannot cover or crowd the banner.
  useBrowserOverlay(asks.length > 0, 'browser-permission');
  const stage = useRef<HTMLDivElement | null>(null);
  const started = useRef(false);

  const active = tabs.find((t) => t.id === activeId) || null;
  // The active tab is brought into view when it changes (a new tab opens at the end of the strip).
  const tabsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    tabsRef.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [activeId, tabs.length]);

  const refresh = useCallback(async () => {
    const r = await api.invoke('browser:list', ws ? { workspaceId: ws } : undefined);
    if (r.ok) { setTabs(r.tabs); setActiveId(r.activeId); }
  }, [api, ws]);

  // First load: the workspace's saved tabs, or one new tab.
  useEffect(() => {
    let gone = false;
    (async () => {
      const r = ws ? await api.invoke('browser:restore', { workspaceId: ws }) : await api.invoke('browser:list', undefined);
      if (gone) return;
      if (r.ok && r.tabs.length) { setTabs(r.tabs); setActiveId(r.activeId); return; }
      if (!started.current) {
        started.current = true;
        const made = await api.invoke('browser:new-tab', { ...(ws ? { workspaceId: ws } : {}), ...(initialUrl ? { url: initialUrl } : {}), activate: true });
        if (!made.ok) setNotice(message(made.code, made.message));
        if (!gone) await refresh();
      }
    })();
    return () => { gone = true; };
  }, [api, ws, initialUrl, refresh]);

  // Events from the main process.
  useEffect(() => api.on('browser:event', (e: BrowserEvent) => {
    if (e.workspaceId !== undefined && (e.workspaceId || null) !== (workspaceId || null) && e.type !== 'download') return;
    switch (e.type) {
      case 'tab-created': case 'tab-updated':
        if (e.tab && (e.tab.workspaceId || null) === (workspaceId || null)) {
          const tab = e.tab;
          setTabs((list) => (list.some((t) => t.id === tab.id) ? list.map((t) => (t.id === tab.id ? tab : t)) : [...list, tab]));
          if (e.type === 'tab-created' && e.activeId) setActiveId(e.activeId);
        }
        break;
      case 'tab-closed':
        setTabs((list) => list.filter((t) => t.id !== e.tabId));
        if (e.activeId !== undefined) setActiveId(e.activeId ?? null);
        if (e.reason === 'private_address') setNotice(tr('br.privateClosed'));
        break;
      case 'active-changed':
        setActiveId(e.activeId ?? null);
        break;
      case 'blocked': case 'popup-refused':
        setNotice(message(e.code || e.reason, e.message));
        break;
      case 'takeover': case 'automation': case 'restored':
        void refresh();
        break;
      case 'permission':
        if (e.ask) { const ask = e.ask; setAsks((list) => (list.some((q) => q.id === ask.id) ? list : [...list, { ...ask, tabId: e.tabId }])); }
        break;
      case 'permission-done':
        setAsks((list) => list.filter((q) => q.id !== e.id));
        break;
      case 'find':
        setFindResult({ active: e.activeMatch ?? 0, matches: e.matches ?? 0 });
        break;
      case 'download':
        if (e.download) setDownloading((n) => Math.max(0, n + (e.download!.state === 'asking' && e.download!.id ? 1 : ['completed', 'cancelled', 'failed'].includes(e.download!.state) ? -1 : 0)));
        break;
      default:
        break;
    }
  }), [api, workspaceId, refresh]);

  // Questions asked before this panel was shown.
  useEffect(() => {
    let gone = false;
    void api.invoke('browser:permission-pending', ws ? { workspaceId: ws } : undefined).then((r) => { if (!gone && r && r.ok) setAsks(r.asks); }).catch(() => undefined);
    return () => { gone = true; };
  }, [api, ws]);
  const answerAsk = async (ask: BrowserPermissionAsk, allow: boolean) => {
    setAsks((list) => list.filter((q) => q.id !== ask.id));
    const r = await api.invoke('browser:permission-answer', { id: ask.id, allow });
    if (r && !r.ok && r.code !== 'not_found') setNotice(message(r.code, r.message));
  };

  useEffect(() => { if (!editing) setAddress(active?.url || ''); }, [active?.url, editing]);

  // Placement: report the stage rectangle; hide when not visible, on unmount, or while the menu is open.
  const report = useCallback(() => {
    const el = stage.current;
    if (!el || !visible) {
      void api.invoke('browser:set-view', { ...(ws ? { workspaceId: ws } : {}), rect: null, visible: false });
      return;
    }
    const r = el.getBoundingClientRect();
    void api.invoke('browser:set-view', { ...(ws ? { workspaceId: ws } : {}), rect: { x: r.left, y: r.top, width: r.width, height: r.height }, visible: true });
  }, [api, ws, visible]);

  useLayoutEffect(() => {
    report();
    const el = stage.current;
    const RO = typeof ResizeObserver !== 'undefined' ? ResizeObserver : null;
    const observer = RO && el ? new RO(() => report()) : null;
    if (observer && el) observer.observe(el);
    window.addEventListener('resize', report);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', report);
      void api.invoke('browser:set-view', { ...(ws ? { workspaceId: ws } : {}), rect: null, visible: false });
    };
  }, [api, ws, report, activeId]);

  useEffect(() => {
    void api.invoke('browser:overlay', { open: menu !== null, id: 'browser-menu' });
    if (menu === 'bookmarks') void api.invoke('browser:bookmarks', undefined).then((r) => { if (r.ok) setBookmarks(r.bookmarks); });
    if (menu === 'history') void api.invoke('browser:history', { limit: 50 }).then((r) => { if (r.ok) setHistory(r.entries); });
  }, [api, menu]);
  useEffect(() => () => { void api.invoke('browser:overlay', { open: false, id: 'browser-menu' }); }, [api]);
  // App overlays (menus, dialogs, the approval banner) reach the main process only while a browser panel is mounted.
  useEffect(() => browserPanelMounted(api), [api]);

  const go = async (event: FormEvent) => {
    event.preventDefault();
    setEditing(false);
    const input = address.trim();
    if (!input) return;
    setNotice('');
    const r = active
      ? await api.invoke('browser:navigate', { tabId: active.id, input })
      : await api.invoke('browser:new-tab', { ...(ws ? { workspaceId: ws } : {}), url: input, activate: true });
    if (!r.ok) setNotice(message(r.code, r.message));
  };
  const openUrl = async (url: string) => {
    setMenu(null);
    // With no tab open a bookmark or history entry opens in a new one (as the address bar does).
    const r = active
      ? await api.invoke('browser:navigate', { tabId: active.id, input: url })
      : await api.invoke('browser:new-tab', { ...(ws ? { workspaceId: ws } : {}), url, activate: true });
    if (!r.ok) setNotice(message(r.code, r.message));
  };
  const tabCmd = (channel: 'browser:back' | 'browser:forward' | 'browser:reload' | 'browser:stop' | 'browser:release') => {
    if (active) void api.invoke(channel, { tabId: active.id });
  };
  const newTab = async () => {
    const r = await api.invoke('browser:new-tab', { ...(ws ? { workspaceId: ws } : {}), activate: true });
    if (!r.ok) setNotice(message(r.code, r.message));
  };
  const find = (next: boolean, forward = true) => {
    if (active) void api.invoke('browser:find', { tabId: active.id, text: findText, findNext: next, forward });
  };
  const closeFind = () => {
    setFindOpen(false);
    setFindResult(null);
    if (active) void api.invoke('browser:find-stop', { tabId: active.id });
  };
  const onKey = (e: ReactKeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') { e.preventDefault(); setFindOpen(true); }
    // Escape closes the bookmarks / history list and hands the focus back to the button that opened it.
    if (e.key === 'Escape' && menu) {
      e.preventDefault();
      e.stopPropagation();
      e.currentTarget.querySelector<HTMLButtonElement>('button[aria-expanded="true"]')?.focus();
      setMenu(null);
    }
  };

  return (
    <div className="browser-panel" data-testid="browser-panel" onKeyDown={onKey} style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <div className="browser-tabbar" style={{ display: 'flex', gap: 4, alignItems: 'center', minWidth: 0 }}>
      <div className="browser-tabs" role="tablist" aria-label={tr('br.tabs')} ref={tabsRef} style={{ display: 'flex', gap: 4, overflowX: 'auto', flex: 1, minWidth: 0 }}>
        {tabs.map((t) => (
          <div key={t.id} role="tab" aria-selected={t.id === activeId} className={t.id === activeId ? 'browser-tab active' : 'browser-tab'} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <button type="button" onClick={() => void api.invoke('browser:switch-tab', { tabId: t.id })} title={t.url}>
              {t.loading ? '… ' : ''}{t.userControl ? '✋ ' : ''}{t.title || t.url || tr('br.newTab')}
            </button>
            <button type="button" aria-label={tr('br.closeTab', { title: t.title || tr('br.tabFallback') })} onClick={() => void api.invoke('browser:close-tab', { tabId: t.id })}>×</button>
          </div>
        ))}
      </div>
        {/* Outside the scrolling list, so a new tab can be opened however many are open. */}
        <button type="button" aria-label={tr('br.newTab')} onClick={() => void newTab()}>+</button>
      </div>

      <div className="browser-toolbar" style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
        <button type="button" aria-label={tr('br.back')} disabled={!active?.canGoBack} title={active?.canGoBack ? undefined : tr(active ? 'why.noBack' : 'why.noTab')} onClick={() => tabCmd('browser:back')}>←</button>
        <button type="button" aria-label={tr('br.forward')} disabled={!active?.canGoForward} title={active?.canGoForward ? undefined : tr(active ? 'why.noForward' : 'why.noTab')} onClick={() => tabCmd('browser:forward')}>→</button>
        {active?.loading
          ? <button type="button" aria-label={tr('br.stop')} onClick={() => tabCmd('browser:stop')}>✕</button>
          : <button type="button" aria-label={tr('br.reload')} disabled={!active} title={active ? undefined : tr('why.noTab')} onClick={() => tabCmd('browser:reload')}>↻</button>}
        <form onSubmit={(e) => void go(e)} style={{ flex: 1, display: 'flex' }}>
          <input
            aria-label={tr('br.address')}
            value={address}
            onFocus={() => setEditing(true)}
            onBlur={() => setEditing(false)}
            onChange={(e) => setAddress(e.target.value)}
            placeholder={tr('br.addressPlaceholder')}
            spellCheck={false}
            style={{ flex: 1 }}
          />
        </form>
        <button type="button" aria-label={tr('br.zoomOut')} disabled={!active?.live} title={active?.live ? undefined : tr(active ? 'why.noPage' : 'why.noTab')} onClick={() => active && void api.invoke('browser:zoom', { tabId: active.id, delta: -0.1 })}>−</button>
        <span aria-label={tr('br.zoomLevel')}>{Math.round((active?.zoom ?? 1) * 100)}%</span>
        <button type="button" aria-label={tr('br.zoomIn')} disabled={!active?.live} title={active?.live ? undefined : tr(active ? 'why.noPage' : 'why.noTab')} onClick={() => active && void api.invoke('browser:zoom', { tabId: active.id, delta: 0.1 })}>+</button>
        <button type="button" aria-label={tr('br.bookmarkThis')} disabled={!active?.url} title={active?.url ? undefined : tr(active ? 'why.noPage' : 'why.noTab')} onClick={() => active && void api.invoke('browser:bookmark-add', { url: active.url, title: active.title, ...(ws ? { workspaceId: ws } : {}) }).then((r) => setNotice(r.ok ? (r.existed ? tr('br.alreadyBookmarked') : tr('br.bookmarked')) : message(r.code, r.message)))}>☆</button>
        <button type="button" aria-label={tr('br.bookmarks')} aria-expanded={menu === 'bookmarks'} onClick={() => setMenu(menu === 'bookmarks' ? null : 'bookmarks')}>{tr('br.bookmarks')}</button>
        <button type="button" aria-label={tr('br.history')} aria-expanded={menu === 'history'} onClick={() => setMenu(menu === 'history' ? null : 'history')}>{tr('br.history')}</button>
        {downloading > 0 && <span aria-label={tr('br.downloading')}>↓ {downloading}</span>}
      </div>

      {active?.userControl && (
        <div role="status" className="browser-takeover">
          {browserText('takeover')}
          <button type="button" onClick={() => tabCmd('browser:release')}>{browserText('release')}</button>
        </div>
      )}
      {active?.automating && !active.userControl && <div role="status" className="browser-automating">{browserText('automating')}</div>}
      {asks[0] && (
        <div role="alertdialog" aria-label={tr('br.perm.title')} className="browser-permission">
          <span>{tr('br.perm.ask', { site: asks[0].origin, what: permissionWords(asks[0].permissions) })}</span>
          <button type="button" onClick={() => void answerAsk(asks[0], true)}>{tr('br.perm.allow')}</button>
          <button type="button" autoFocus onClick={() => void answerAsk(asks[0], false)}>{tr('br.perm.block')}</button>
          <small>{tr('br.perm.remembered')}</small>
        </div>
      )}
      {findOpen && (
        <div className="browser-find" role="search">
          <input aria-label={tr('br.find')} value={findText} autoFocus onChange={(e) => setFindText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') find(Boolean(findResult), !e.shiftKey); if (e.key === 'Escape') closeFind(); }} />
          <span>{findResult ? `${findResult.active}/${findResult.matches}` : ''}</span>
          <button type="button" aria-label={tr('br.closeFind')} onClick={closeFind}>×</button>
        </div>
      )}
      {notice && <div role="alert" className="browser-notice">{notice} <button type="button" aria-label={tr('br.dismiss')} onClick={() => setNotice('')}>×</button></div>}
      {active?.error && !active.loading && <div role="alert" className="browser-error">{active.error}</div>}
      {active?.crashed && <div role="alert" className="browser-error">{tr('br.crashed')} <button type="button" onClick={() => tabCmd('browser:reload')}>{tr('br.reload')}</button></div>}

      {menu && (
        <div className="browser-menu" role="dialog" aria-label={menu === 'bookmarks' ? tr('br.bookmarks') : tr('br.history')}>
          <button type="button" className="browser-menu-close" aria-label={tr('br.close')} onClick={() => setMenu(null)}>×</button>
          {menu === 'bookmarks' && (bookmarks.length
            ? <ul>{bookmarks.map((b) => (
              <li key={b.id}>
                <button type="button" onClick={() => void openUrl(b.url)} title={b.url}>{b.title || b.url}</button>
                <button type="button" aria-label={tr('br.remove', { title: b.title || b.url })} onClick={() => void api.invoke('browser:bookmark-remove', { id: b.id }).then((r) => { if (r.ok) setBookmarks((l) => l.filter((x) => x.id !== b.id)); else setNotice(message(r.code, r.message)); })}>×</button>
              </li>
            ))}</ul>
            : <p>{tr('br.noBookmarks')}</p>)}
          {menu === 'history' && (
            <>
              <button type="button" onClick={() => void api.invoke('browser:history-clear', undefined).then((r) => { if (r.ok) setHistory([]); else setNotice(message(r.code, r.message)); })}>{tr('br.clearHistory')}</button>
              <button type="button" onClick={() => void api.invoke('browser:clear-data', { history: false }).then((r) => setNotice(r.ok ? tr('br.dataCleared') : message(r.code, r.message)))}>{tr('br.clearData')}</button>
              {history.length
                ? <ul>{history.map((h) => <li key={h.id}><button type="button" onClick={() => void openUrl(h.url)} title={h.url}>{h.title || h.url}</button></li>)}</ul>
                : <p>{tr('br.noHistory')}</p>}
            </>
          )}
        </div>
      )}

      {/* The page goes here (a native view placed by the main process). */}
      <div ref={stage} className="browser-stage" data-testid="browser-stage" style={{ flex: 1, minHeight: 0, display: menu ? 'none' : 'block' }}>
        {!active && <p className="browser-empty">{tr('br.noTab')}</p>}
      </div>
    </div>
  );
}

export default BrowserPanel;
