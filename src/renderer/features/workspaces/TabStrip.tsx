import { useEffect, useRef, useState } from 'react';
import { t } from '../../i18n';
import { Icon } from '../../components/Icon';
import type { Workspace, WorkspaceClosed, WorkspaceTemplate } from '../../types/ipc';
import { TEMPLATES } from './templates';
import { movedTo, shifted } from './shortcuts';
import { useBrowserOverlay } from '../../services/browser/overlay';

/**
 * The workspace tab strip: one tab per open workspace (pinned first), in the controller's order.
 * Click switches; double-click or F2 renames; each tab's menu duplicates, pins, renames or closes it;
 * tabs are dragged to reorder (Alt+Shift+←/→ does the same from the keyboard). Every change is a
 * command to the controller; the strip only shows what it last read.
 */
export interface TabStripProps {
  workspaces: Workspace[];
  activeId: string | null;
  closed: WorkspaceClosed[];
  onSwitch: (id: string) => void;
  onCreate: (template: WorkspaceTemplate) => void;
  onRename: (id: string, title: string) => void;
  onClose: (id: string) => void;
  onDuplicate: (id: string) => void;
  onPin: (id: string, pinned: boolean) => void;
  onReorder: (ids: string[]) => void;
  onReopen: () => void;
  /** Rename this tab now (a shortcut asked for it). */
  renameRequest?: { id: string; n: number } | null;
  /** Open the "new workspace" menu now (a shortcut asked for it). */
  newRequest?: number;
}

/** A small menu that closes on Escape and on a click outside. */
function useMenu() {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e: MouseEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape' && open) {
      e.stopPropagation();
      setOpen(false);
    }
  };
  return { open, setOpen, wrap, onKeyDown };
}

export function TabStrip(p: TabStripProps) {
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [menuFor, setMenuFor] = useState<string | null>(null);
  useBrowserOverlay(menuFor !== null, 'ws-tab-menu');
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const newMenu = useMenu();
  const menuWrap = useRef<HTMLDivElement>(null);
  const ids = p.workspaces.map((w) => w.id);

  const startRename = (w: Workspace) => {
    setMenuFor(null);
    setEditing(w.id);
    setDraft(w.title);
  };
  const commit = () => {
    if (!editing) return;
    const w = p.workspaces.find((x) => x.id === editing);
    const title = draft.replace(/\s+/g, ' ').trim();
    if (w && title && title !== w.title) p.onRename(w.id, title.slice(0, 120));
    setEditing(null);
  };

  useEffect(() => {
    if (!p.renameRequest) return;
    const w = p.workspaces.find((x) => x.id === p.renameRequest!.id);
    if (w) startRename(w);
    // Only a new request starts a rename.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.renameRequest?.n]);

  useEffect(() => {
    if (p.newRequest) newMenu.setOpen(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.newRequest]);

  // The tab menu closes on a click elsewhere.
  useEffect(() => {
    if (!menuFor) return undefined;
    const onDown = (e: MouseEvent) => {
      if (menuWrap.current && !menuWrap.current.contains(e.target as Node)) setMenuFor(null);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [menuFor]);

  // The active workspace's tab is brought into view when it changes (a new one opens at the end).
  const tabsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = tabsRef.current?.querySelector<HTMLElement>('.nx-ws-tab[data-active="true"]');
    el?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [p.activeId, p.workspaces.length]);

  return (
    <div className="nx-ws-strip">
      <div className="nx-ws-tabs" role="tablist" aria-label={t('ws.tabs')} ref={tabsRef}>
        {p.workspaces.map((w, i) => {
          const active = w.id === p.activeId;
          return (
            <div
              key={w.id}
              className="nx-ws-tab"
              data-active={active ? 'true' : undefined}
              data-pinned={w.pinned ? 'true' : undefined}
              data-over={overId === w.id && dragId !== w.id ? 'true' : undefined}
              draggable={editing !== w.id}
              onDragStart={(e) => {
                setDragId(w.id);
                e.dataTransfer?.setData('text/plain', w.id);
                if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
              }}
              onDragEnd={() => {
                setDragId(null);
                setOverId(null);
              }}
              onDragOver={(e) => {
                if (!dragId) return;
                e.preventDefault();
                setOverId(w.id);
              }}
              onDragLeave={() => setOverId((o) => (o === w.id ? null : o))}
              onDrop={(e) => {
                e.preventDefault();
                const from = dragId;
                setDragId(null);
                setOverId(null);
                if (from && from !== w.id) {
                  const next = movedTo(ids, from, w.id);
                  if (next !== ids) p.onReorder(next);
                }
              }}
            >
              {editing === w.id ? (
                <input
                  className="nx-input nx-ws-rename"
                  aria-label={t('ws.renameLabel')}
                  value={draft}
                  maxLength={120}
                  autoFocus
                  onChange={(e) => setDraft(e.target.value)}
                  onBlur={commit}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') commit();
                    else if (e.key === 'Escape') {
                      e.stopPropagation();
                      setEditing(null);
                    }
                  }}
                />
              ) : (
                <button
                  type="button"
                  role="tab"
                  id={`nx-ws-tab-${w.id}`}
                  aria-selected={active}
                  tabIndex={active ? 0 : -1}
                  className="nx-ws-tabbtn"
                  title={i < 9 ? `${w.title} (Ctrl+Alt+${i + 1})` : w.title}
                  onClick={() => p.onSwitch(w.id)}
                  onDoubleClick={() => startRename(w)}
                  onKeyDown={(e) => {
                    if (e.key === 'F2') {
                      e.preventDefault();
                      startRename(w);
                    } else if (e.altKey && e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
                      e.preventDefault();
                      e.stopPropagation();
                      const next = shifted(ids, w.id, e.key === 'ArrowLeft' ? -1 : 1);
                      if (next !== ids) p.onReorder(next);
                    } else if (!e.altKey && !e.ctrlKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
                      // Arrow keys move between tabs (the tablist pattern); Enter / Space switches.
                      e.preventDefault();
                      const j = (i + (e.key === 'ArrowLeft' ? -1 : 1) + ids.length) % ids.length;
                      document.getElementById(`nx-ws-tab-${ids[j]}`)?.focus();
                    }
                  }}
                >
                  {w.pinned && <Icon name="pin" size={11} />}
                  <span className="nx-ws-tabtitle">{w.title}</span>
                </button>
              )}
              <div className="nx-ws-tabmenu" ref={menuFor === w.id ? menuWrap : undefined}>
                <button type="button" className="nx-ws-tabicon" aria-label={t('ws.tabMenu', { title: w.title })} aria-haspopup="menu" aria-expanded={menuFor === w.id} onClick={() => setMenuFor(menuFor === w.id ? null : w.id)}>
                  ⋯
                </button>
                {menuFor === w.id && (
                  <div
                    className="nx-ws-menu"
                    role="menu"
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        e.stopPropagation();
                        setMenuFor(null);
                      }
                    }}
                  >
                    <button type="button" role="menuitem" onClick={() => startRename(w)}>
                      <Icon name="edit" size={12} /> {t('ws.rename')}
                    </button>
                    <button type="button" role="menuitem" onClick={() => { setMenuFor(null); p.onDuplicate(w.id); }}>
                      <Icon name="copy" size={12} /> {t('ws.duplicate')}
                    </button>
                    <button type="button" role="menuitem" onClick={() => { setMenuFor(null); p.onPin(w.id, !w.pinned); }}>
                      <Icon name="pin" size={12} /> {w.pinned ? t('ws.unpin') : t('ws.pin')}
                    </button>
                    <button type="button" role="menuitem" onClick={() => { setMenuFor(null); p.onClose(w.id); }}>
                      <Icon name="close" size={12} /> {t('ws.close')}
                    </button>
                  </div>
                )}
              </div>
              {!w.pinned && (
                <button type="button" className="nx-ws-tabicon" aria-label={t('ws.closeNamed', { title: w.title })} title={t('ws.close')} onClick={() => p.onClose(w.id)}>
                  <Icon name="close" size={11} />
                </button>
              )}
            </div>
          );
        })}
      </div>
      <div className="nx-ws-new" ref={newMenu.wrap} onKeyDown={newMenu.onKeyDown}>
        <button type="button" className="nx-icon-btn nx-icon-btn-small" aria-label={t('ws.new')} title={`${t('ws.new')} (Ctrl+Alt+T)`} aria-haspopup="menu" aria-expanded={newMenu.open} onClick={() => newMenu.setOpen(!newMenu.open)}>
          <Icon name="plus" size={13} />
        </button>
        {newMenu.open && (
          <div className="nx-ws-menu" role="menu" aria-label={t('ws.new')}>
            {TEMPLATES.map((tpl, i) => (
              <button
                key={tpl.id}
                type="button"
                role="menuitem"
                title={t(tpl.hint)}
                autoFocus={i === 0}
                onClick={() => {
                  newMenu.setOpen(false);
                  p.onCreate(tpl.id);
                }}
              >
                {t(tpl.title)}
              </button>
            ))}
          </div>
        )}
      </div>
      {p.closed.length > 0 && (
        <button type="button" className="nx-btn nx-btn-small nx-btn-ghost nx-ws-reopen" title={t('ws.reopenHint', { title: p.closed[0].title })} onClick={p.onReopen}>
          {t('ws.reopen')}
        </button>
      )}
    </div>
  );
}
