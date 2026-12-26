import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { t, type MessageKey } from '../../i18n';
import { Icon } from '../../components/Icon';
import type { IpcClient } from '../../services/ipc';
import { ipc as sharedIpc } from '../../services/ipc';
import type { VisualHub } from '../../services/visual/hub';
import { extractHtml } from '../../services/visual/html';
import type { SystemMetrics, Workspace, WorkspacePanel, WorkspaceTemplate } from '../../types/ipc';
import type { MadeFile } from '../../services/docFiles';
import { workspaceStoreFor, type WorkspaceStore } from '../../services/workspaces/store';
import { VisualHubView, useVisualHub } from '../visual/VisualHub';
import { layoutJson, layoutReducer, panelIds, parseLayout, reconcile, type Layout } from './layout';
import { PanelLayout } from './PanelLayout';
import { TabStrip } from './TabStrip';
import { TEMPLATES, templateDef, templateLayout } from './templates';
import { PANEL_SIDE, SHORTCUTS, matchShortcut, shifted } from './shortcuts';
import { panelDefinition, panelTypes, registryVersion, restoreState, subscribeRegistry, type ChatLine, type PanelContext } from './registry';
import { registerBuiltInPanels } from './panels';
import { UnknownPanel } from './panels/UnknownPanel';
import { onPanelRequest } from './panelRequests';
import { restoreVisual, serializeVisual, withPage } from './panels/VisualPanel';
import { VisualRouter, pickVisualPanel } from './visualRouter';
import '../../styles/workspaces.css';
import { useBrowserOverlay } from '../../services/browser/overlay';

registerBuiltInPanels();

/** A panel's changes are saved this long after the last one (typing in a research note). */
export const PANEL_SAVE_MS = 400;

const ERROR_TEXT: Record<string, MessageKey> = {
  limit: 'ws.err.limit',
  locked: 'ws.err.locked',
  signed_out: 'ws.err.signedOut',
  not_ready: 'ws.err.notReady',
  unavailable: 'ws.err.unavailable',
  too_new: 'ws.err.tooNew',
  not_found: 'ws.err.notFound',
  not_open: 'ws.err.notFound',
  bad_request: 'ws.err.bad',
};
const errorText = (code: string) => t(ERROR_TEXT[code] ?? 'ws.err.failed');

/** Panel types a workspace holds at most one of (the controller's SINGLE_PANEL_TYPES). */
const SINGLE_PANEL_TYPES = new Set(['browser']);

/**
 * Where a panel can go: the other open workspaces. For a type kept once per workspace (browser),
 * a workspace that already has one is shown but cannot be chosen (the controller refuses it too).
 * The browser page steps aside while the menu is open (browser:overlay).
 */
function MoveMenu({ panel, workspaces, activeId, store, onMove, onClose }: { panel: WorkspacePanel; workspaces: Workspace[]; activeId: string | null; store: WorkspaceStore; onMove: (workspaceId: string) => void; onClose: () => void }) {
  useBrowserOverlay(true, 'ws-move');
  const others = workspaces.filter((w) => w.id !== activeId);
  const single = SINGLE_PANEL_TYPES.has(panel.type);
  const [taken, setTaken] = useState<Set<string> | null>(single ? null : new Set());
  useEffect(() => {
    if (!single) return;
    let gone = false;
    void (async () => {
      const found = new Set<string>();
      for (const w of others) {
        const full = await store.get(w.id);
        if (full?.panels?.some((x) => x.type === panel.type)) found.add(w.id);
      }
      if (!gone) setTaken(found);
    })();
    return () => {
      gone = true;
    };
    // The list of others is read once per opening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [single, panel.type, store]);
  return (
    <div
      className="nx-ws-menu"
      role="menu"
      aria-label={t('ws.moveTo')}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.stopPropagation();
        onClose();
      }}
    >
      {others.length === 0 && <p className="nx-set-hint">{t('ws.moveNone')}</p>}
      {others.map((w, i) => {
        const blocked = taken === null || taken.has(w.id);
        return (
          <button key={w.id} type="button" role="menuitem" autoFocus={i === 0} disabled={blocked} onClick={() => onMove(w.id)}>
            {w.title}
            {taken?.has(w.id) && <span className="nx-ws-soon">{t('ws.moveHasBrowser')}</span>}
          </button>
        );
      })}
    </div>
  );
}

export interface WorkspaceHubProps {
  hub: VisualHub;
  ipc?: IpcClient;
  onClose?: () => void;
  onExplain?: (cue: string) => Promise<boolean>;
  metrics?: SystemMetrics | null;
  metricsError?: string;
  madeFiles?: MadeFile[];
  /** The conversation's messages (the Research panel shows the answer to its own question). */
  messages?: readonly ChatLine[];
  /** Tests: their own store. */
  store?: WorkspaceStore;
  /** Tests: their own router. */
  router?: VisualRouter;
}

const routers = new WeakMap<VisualHub, VisualRouter>();
const routerFor = (hub: VisualHub) => {
  let r = routers.get(hub);
  if (!r) {
    r = new VisualRouter();
    routers.set(hub, r);
  }
  return r;
};

/**
 * The Visual Hub with workspaces (docs/JARVIS_WORKSPACE_PLAN.md Phase C): a tab strip of
 * workspaces over the active one's panels. The Workspace Controller (main process) holds the truth;
 * this view reads it, sends commands and follows `workspaces:event`.
 *
 * The old entry points keep working: a drawing asked by the brain (show_visual), the prompt box or a
 * gesture lands in a `visual` panel of the active workspace (one is opened when there is none). If
 * the workspaces cannot be read at all, the plain Visual Hub is shown instead, with a note.
 */
export function WorkspaceHub({ hub, ipc, onClose, onExplain, metrics = null, metricsError = '', madeFiles = [], messages, store: givenStore, router: givenRouter }: WorkspaceHubProps) {
  const client = ipc ?? sharedIpc();
  const store = useMemo(() => givenStore ?? workspaceStoreFor(client), [givenStore, client]);
  const router = useMemo(() => givenRouter ?? routerFor(hub), [givenRouter, hub]);
  const ws = useSyncExternalStore(store.subscribe, store.getState, store.getState);
  const hubState = useVisualHub(hub);
  useSyncExternalStore(subscribeRegistry, registryVersion, registryVersion);
  const [, setTick] = useState(0);
  const [focused, setFocused] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [keysOpen, setKeysOpen] = useState(false);
  useBrowserOverlay(addOpen || keysOpen, 'ws-menu');
  const [renameRequest, setRenameRequest] = useState<{ id: string; n: number } | null>(null);
  const [newRequest, setNewRequest] = useState(0);
  const [recoveredSeen, setRecoveredSeen] = useState(false);
  const [movedNote, setMovedNote] = useState('');
  const root = useRef<HTMLElement>(null);
  const ids = useId();

  useEffect(() => {
    void store.start();
  }, [store]);

  // Focus goes back to what had it when the hub opened (as the plain hub does).
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const own = root.current;
    return () => {
      const active = document.activeElement;
      const lost = !active || active === document.body || Boolean(own?.contains(active));
      if (lost && opener && opener !== document.body && opener.isConnected) opener.focus();
    };
  }, []);

  const active = ws.active;
  const panels = useMemo(() => active?.panels ?? [], [active]);
  const panelMap = useMemo(() => new Map(panels.map((x) => [x.id, x])), [panels]);
  const layout: Layout = useMemo(() => reconcile(parseLayout(active?.layout), panels.map((x) => x.id)), [active?.layout, panels]);
  const order = useMemo(() => panelIds(layout.root), [layout]);
  const focusedId = focused && panelMap.has(focused) ? focused : active?.activePanelId && panelMap.has(active.activePanelId) ? active.activePanelId : order[0] ?? null;

  // ── saving ──────────────────────────────────────────────────────────────

  const saveLayout = useCallback(
    (next: Layout) => {
      if (active) void store.save(active.id, { layout: layoutJson(next) });
    },
    [active, store],
  );

  // Panel states, debounced per panel; flushed when the hub closes.
  const pending = useRef(new Map<string, { workspaceId: string; state: Record<string, unknown>; timer: ReturnType<typeof setTimeout> }>());
  const flush = useCallback(
    (panelId: string) => {
      const p = pending.current.get(panelId);
      if (!p) return;
      clearTimeout(p.timer);
      pending.current.delete(panelId);
      void store.save(p.workspaceId, { panels: [{ id: panelId, state: p.state }] });
    },
    [store],
  );
  useEffect(
    () => () => {
      for (const id of [...pending.current.keys()]) flush(id);
    },
    [flush],
  );
  const savePanel = useCallback(
    (panel: WorkspacePanel, state: Record<string, unknown>) => {
      const old = pending.current.get(panel.id);
      if (old) clearTimeout(old.timer);
      pending.current.set(panel.id, { workspaceId: panel.workspaceId, state, timer: setTimeout(() => flush(panel.id), PANEL_SAVE_MS) });
    },
    [flush],
  );

  const focusPanel = useCallback(
    (id: string) => {
      setFocused(id);
      if (active && active.activePanelId !== id && panelMap.has(id)) void store.save(active.id, { activePanelId: id });
    },
    [active, panelMap, store],
  );

  // ── workspaces ──────────────────────────────────────────────────────────

  // A template is applied once at a time per workspace, and never opens a second panel of a type the
  // workspace already has (a double press used to start the hub with two Map panels).
  const applying = useRef(new Set<string>());
  const applyTemplate = useCallback(
    async (workspaceId: string, template: WorkspaceTemplate) => {
      if (applying.current.has(workspaceId)) return;
      applying.current.add(workspaceId);
      try {
        const def = templateDef(template);
        const have = new Set(((await store.get(workspaceId))?.panels ?? []).map((p) => p.type));
        const opened: string[] = [];
        for (const type of def.panels) {
          if (have.has(type)) continue;
          const res = await store.openPanel(workspaceId, type);
          if (res) { opened.push(res.panel.id); have.add(type); }
        }
        if (opened.length) await store.save(workspaceId, { layout: layoutJson(templateLayout(def, opened)), activePanelId: opened[0] });
      } finally {
        applying.current.delete(workspaceId);
      }
    },
    [store],
  );

  const create = useCallback(
    async (template: WorkspaceTemplate) => {
      const def = templateDef(template);
      const res = await store.create({ title: t(def.title), template });
      if (res) await applyTemplate(res.workspace.id, template);
    },
    [store, applyTemplate],
  );

  const addPanel = useCallback(
    async (type: string) => {
      setAddOpen(false);
      if (!active) return;
      const res = await store.openPanel(active.id, type);
      if (!res) return;
      // A type kept once per workspace (browser) answers the panel it already has: focus that one.
      if (res.existed) {
        setFocused(res.panel.id);
        await store.save(active.id, { activePanelId: res.panel.id });
        return;
      }
      // Beside the focused panel, or to the right of everything.
      const next = layoutReducer(layout, { type: 'add', id: res.panel.id, target: focusedId, side: 'right' });
      setFocused(res.panel.id);
      await store.save(active.id, { layout: layoutJson(next), activePanelId: res.panel.id });
    },
    [active, layout, focusedId, store],
  );

  // The launcher's "Open … panel" (panelRequests.ts): the one this workspace has gets the focus, else one is added.
  const requested = useRef<(type: string) => void>(() => undefined);
  // A request for a type being added right now waits for that one (asking twice opens one panel).
  const adding = useRef<string | null>(null);
  requested.current = (type: string) => {
    const have = panels.find((x) => x.type === type);
    if (have && active) {
      setFocused(have.id);
      void store.save(active.id, { activePanelId: have.id });
      return;
    }
    if (adding.current === type) return;
    adding.current = type;
    void addPanel(type).finally(() => { if (adding.current === type) adding.current = null; });
  };
  const activeId = active?.id;
  useEffect(() => (activeId ? onPanelRequest((type) => requested.current(type)) : undefined), [activeId]);

  const closePanel = useCallback(
    async (id: string) => {
      if (!active) return;
      flush(id);
      const res = await store.closePanel(id);
      // The controller leaves the layout alone (decision 0011); the read-side reconcile already
      // tolerates the missing id, and the tidy tree is saved here.
      if (res) await store.save(active.id, { layout: layoutJson(layoutReducer(layout, { type: 'remove', id })) });
    },
    [active, layout, store, flush],
  );

  /** A panel to another workspace: the controller moves it (and a browser's tabs); this layout drops it. */
  const movePanelTo = useCallback(
    async (panel: WorkspacePanel, workspaceId: string, title: string) => {
      if (!active) return;
      flush(panel.id);
      const res = await store.movePanel(panel.id, workspaceId);
      if (!res) return;
      setMovedNote(t('ws.moved', { title, workspace: ws.workspaces.find((w) => w.id === workspaceId)?.title ?? '' }));
      await store.save(active.id, { layout: layoutJson(layoutReducer(layout, { type: 'remove', id: panel.id })) });
    },
    [active, layout, store, flush, ws.workspaces],
  );

  // ── the old entry points: a new drawing goes to a visual panel ──────────

  const binding = useRef(new Set<string>());
  const newest = hubState.items[0];
  useEffect(() => {
    if (ws.status !== 'ready' || !active || !newest) return;
    if (router.bound(newest.id) || binding.current.has(newest.id)) return;
    const target = pickVisualPanel(panels, order, active.activePanelId, router.preferredPanel());
    if (target) {
      router.bind(newest.id, target, active.id);
      // A maximised other panel steps aside so the drawing is seen.
      if (layout.maximized && layout.maximized !== target) saveLayout(layoutReducer(layout, { type: 'restore' }));
      setTick((n) => n + 1);
      return;
    }
    binding.current.add(newest.id);
    void (async () => {
      const res = await store.openPanel(active.id, 'visual');
      binding.current.delete(newest.id);
      if (!res) return;
      router.bind(newest.id, res.panel.id, active.id);
      router.prefer(res.panel.id);
      const next = layoutReducer(layout, { type: 'add', id: res.panel.id, target: null, side: 'right' });
      await store.save(active.id, { layout: layoutJson(next.maximized ? { ...next, maximized: null } : next), activePanelId: res.panel.id });
      setTick((n) => n + 1);
    })();
  }, [ws.status, active, newest, panels, order, layout, router, store, saveLayout]);

  // A finished drawing is saved in its panel, so it is still there after a restart.
  useEffect(() => {
    for (const item of hubState.items) {
      if (item.status !== 'done') continue;
      const b = router.bound(item.id);
      if (!b || !router.markSaved(item.id)) continue;
      void (async () => {
        const w = await store.get(b.workspaceId);
        const panel = w?.panels?.find((x) => x.id === b.panelId);
        if (!panel) return;
        const next = withPage(restoreVisual(panel.state), { id: item.id, title: item.title, brief: item.brief, html: extractHtml(item.raw), savedAt: item.endedAt ?? Date.now() });
        await store.save(b.workspaceId, { panels: [{ id: panel.id, state: serializeVisual(next) }] });
      })();
    }
  }, [hubState.items, router, store]);

  // ── keys ────────────────────────────────────────────────────────────────

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      if (addOpen || keysOpen) {
        e.stopPropagation();
        setAddOpen(false);
        setKeysOpen(false);
        return;
      }
      if (!onClose) return;
      e.stopPropagation();
      onClose();
      return;
    }
    const hit = matchShortcut(e.nativeEvent);
    if (!hit || ws.status !== 'ready') return;
    const list = ws.workspaces.map((w) => w.id);
    const at = active ? list.indexOf(active.id) : -1;
    switch (hit.id) {
      case 'new':
        setNewRequest((n) => n + 1);
        break;
      case 'close':
        if (active) void store.close(active.id);
        break;
      case 'next':
      case 'prev':
        if (list.length > 1) void store.switchTo(list[(at + (hit.id === 'next' ? 1 : -1) + list.length) % list.length]);
        break;
      case 'goto':
        if (hit.n && list[hit.n - 1]) void store.switchTo(list[hit.n - 1]);
        break;
      case 'maximize':
        if (focusedId) saveLayout(layoutReducer(layout, { type: 'maximize', id: focusedId }));
        break;
      case 'closePanel':
        if (focusedId) void closePanel(focusedId);
        break;
      case 'addPanel':
        setAddOpen(true);
        break;
      case 'panelLeft':
      case 'panelRight':
      case 'panelUp':
      case 'panelDown':
        if (focusedId) saveLayout(layoutReducer(layout, { type: 'edge', id: focusedId, side: PANEL_SIDE[hit.id] }));
        break;
      case 'moveTabLeft':
      case 'moveTabRight':
        if (active) {
          const next = shifted(list, active.id, hit.id === 'moveTabLeft' ? -1 : 1);
          if (next !== list) void store.reorder(next);
        }
        break;
    }
    e.preventDefault();
    e.stopPropagation();
  };

  // ── drawing ─────────────────────────────────────────────────────────────

  if (ws.status === 'error') {
    // The workspaces cannot be read: the plain hub, exactly as before, with a note on top.
    return (
      <section className="nx-ws" data-state="error" data-testid="workspace-hub" ref={root}>
        <p className="nx-ws-note" data-kind="error" role="alert">
          <Icon name="alert" size={13} /> {errorText(ws.error)}
          {ws.error !== 'locked' && ws.error !== 'signed_out' && (
            <button type="button" className="nx-btn nx-btn-small nx-btn-ghost" onClick={() => void store.retry()}>
              {t('ws.retry')}
            </button>
          )}
        </p>
        <VisualHubView hub={hub} onClose={onClose} ipc={client} onExplain={onExplain} />
      </section>
    );
  }

  const ctx: PanelContext | null = active ? { ipc: client, workspaceId: active.id, hub, hubState, router, cue: onExplain, metrics, metricsError, madeFiles, panels: active.panels ?? [], messages } : null;
  const titleOf = (panel: WorkspacePanel) => panel.title || (panelDefinition(panel.type) ? t(panelDefinition(panel.type)!.title) : panel.type);
  const iconOf = (panel: WorkspacePanel) => panelDefinition(panel.type)?.icon ?? 'info';
  const renderBody = (panel: WorkspacePanel) => {
    const def = panelDefinition(panel.type);
    if (!def || !ctx) return <UnknownPanel type={panel.type} />;
    const Body = def.component;
    return <Body key={panel.id} panel={panel} state={restoreState(def, panel.state)} save={(next) => savePanel(panel, def.serialize(next))} active={focusedId === panel.id} ctx={ctx} />;
  };

  return (
    <section className="nx-ws" data-state={ws.status} data-testid="workspace-hub" aria-labelledby={`${ids}-title`} ref={root} onKeyDown={onKeyDown}>
      <header className="nx-ws-head">
        <h2 id={`${ids}-title`} className="nx-ws-title">
          <Icon name="visual" size={15} />
          <span className="nx-micro">{t('visual.hub')}</span>
        </h2>
        {ws.status === 'ready' && (
          <TabStrip
            workspaces={ws.workspaces}
            activeId={ws.activeId}
            closed={ws.closed}
            onSwitch={(id) => void store.switchTo(id)}
            onCreate={(tpl) => void create(tpl)}
            onRename={(id, title) => void store.rename(id, title)}
            onClose={(id) => void store.close(id)}
            onDuplicate={(id) => void store.duplicate(id)}
            onPin={(id, pinned) => void store.pin(id, pinned)}
            onReorder={(list) => void store.reorder(list)}
            onReopen={() => void store.reopen()}
            renameRequest={renameRequest}
            newRequest={newRequest}
          />
        )}
        <div className="nx-ws-headactions">
          {active && (
            <div className="nx-ws-add">
              <button type="button" className="nx-btn nx-btn-small nx-btn-ghost" aria-haspopup="menu" aria-expanded={addOpen} title="Ctrl+Alt+P" onClick={() => setAddOpen(!addOpen)}>
                <Icon name="plus" size={12} /> {t('ws.addPanel')}
              </button>
              {addOpen && (
                <div className="nx-ws-menu" role="menu" aria-label={t('ws.addPanel')}>
                  {panelTypes().map((def, i) => (
                    <button key={def.type} type="button" role="menuitem" autoFocus={i === 0} onClick={() => void addPanel(def.type)}>
                      <Icon name={def.icon} size={12} /> {t(def.title)}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          {active && (
            <button type="button" className="nx-icon-btn nx-icon-btn-small" aria-label={t('ws.renameActive')} title={`${t('ws.rename')} (F2)`} onClick={() => setRenameRequest((r) => ({ id: active.id, n: (r?.n ?? 0) + 1 }))}>
              <Icon name="edit" size={12} />
            </button>
          )}
          <div className="nx-ws-add">
            <button type="button" className="nx-icon-btn nx-icon-btn-small" aria-label={t('ws.keys')} title={t('ws.keys')} aria-expanded={keysOpen} onClick={() => setKeysOpen(!keysOpen)}>
              <Icon name="key" size={12} />
            </button>
            {keysOpen && (
              <div className="nx-ws-menu nx-ws-keys" role="dialog" aria-label={t('ws.keys')}>
                <dl>
                  {SHORTCUTS.map((s) => (
                    <div key={s.id}>
                      <dt>
                        <kbd>{s.keys}</kbd>
                      </dt>
                      <dd>{t(s.label)}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            )}
          </div>
          {onClose && (
            <button type="button" className="nx-btn nx-btn-small nx-btn-ghost" onClick={onClose} title={t('visual.backToCore')}>
              <Icon name="close" size={13} /> {t('common.close')}
            </button>
          )}
        </div>
      </header>

      {ws.recovered && !recoveredSeen && (
        <p className="nx-ws-note" role="status">
          <Icon name="info" size={13} /> {t('ws.recovered')}
          <button type="button" className="nx-btn nx-btn-small nx-btn-ghost" onClick={() => setRecoveredSeen(true)}>
            {t('ws.ok')}
          </button>
        </p>
      )}
      {movedNote && (
        <p className="nx-ws-note" role="status">
          <Icon name="info" size={13} /> {movedNote}
          <button type="button" className="nx-btn nx-btn-small nx-btn-ghost" onClick={() => setMovedNote('')}>
            {t('ws.ok')}
          </button>
        </p>
      )}
      {ws.lastError && (
        <p className="nx-ws-note" data-kind="error" role="alert">
          <Icon name="alert" size={13} /> {errorText(ws.lastError)}
          <button type="button" className="nx-btn nx-btn-small nx-btn-ghost" onClick={() => store.clearError()}>
            {t('ws.ok')}
          </button>
        </p>
      )}

      <div className="nx-ws-body">
        {ws.status === 'loading' && (
          <p className="nx-set-loading nx-ws-center" role="status">
            <span className="nx-spinner" aria-hidden="true" /> {t('ws.loadingAll')}
          </p>
        )}
        {ws.status === 'ready' && !active && <p className="nx-ws-center nx-ws-empty">{t('ws.noneOpen')}</p>}
        {ws.status === 'ready' && active && panels.length === 0 && (
          <div className="nx-ws-center nx-ws-emptybox">
            <Icon name="visual" size={30} />
            <p>{t('ws.emptyTitle')}</p>
            <p className="nx-set-hint">{t('ws.emptyHint')}</p>
            <div className="nx-visual-try" role="group" aria-label={t('ws.setUp')}>
              {TEMPLATES.map((tpl) => (
                <button key={tpl.id} type="button" className="nx-chip" title={t(tpl.hint)} onClick={() => void applyTemplate(active.id, tpl.id)}>
                  {t(tpl.title)}
                </button>
              ))}
            </div>
          </div>
        )}
        {ws.status === 'ready' && active && panels.length > 0 && (
          <PanelLayout layout={layout} panels={panelMap} focusedId={focusedId} titleOf={titleOf} iconOf={iconOf} renderBody={renderBody} onLayout={saveLayout} onClosePanel={(id) => void closePanel(id)}
            onFocusPanel={focusPanel}
            renderMoveMenu={(panel, close) => (
              <MoveMenu
                panel={panel}
                workspaces={ws.workspaces}
                activeId={ws.activeId}
                store={store}
                onClose={close}
                onMove={(id) => {
                  close();
                  void movePanelTo(panel, id, titleOf(panel));
                }}
              />
            )}
          />
        )}
      </div>
    </section>
  );
}
