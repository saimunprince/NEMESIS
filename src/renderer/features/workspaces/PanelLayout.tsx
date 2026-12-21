import { useRef, useState, type ReactNode } from 'react';
import { t } from '../../i18n';
import { Icon, type IconName } from '../../components/Icon';
import type { WorkspacePanel } from '../../types/ipc';
import { dragDivider, layoutReducer, type Layout, type LayoutAction, type LayoutNode, type Side } from './layout';

/**
 * The panels of one workspace, laid out by its split tree (layout.ts). Dividers are dragged with the
 * pointer or moved with the arrow keys; a panel is dragged by its header onto another panel's edge
 * (to split beside it) or middle (to swap); one panel can be maximised over the others. Every finished
 * change goes out as a new layout through `onLayout` (saved by the controller); while a divider is
 * being dragged the sizes are only local.
 */
export interface PanelLayoutProps {
  layout: Layout;
  panels: Map<string, WorkspacePanel>;
  focusedId: string | null;
  titleOf: (panel: WorkspacePanel) => string;
  iconOf: (panel: WorkspacePanel) => IconName;
  renderBody: (panel: WorkspacePanel) => ReactNode;
  onLayout: (next: Layout) => void;
  onClosePanel: (id: string) => void;
  onFocusPanel: (id: string) => void;
  /** The "move to another workspace" menu of one panel (the hub draws it); no button without it. */
  renderMoveMenu?: (panel: WorkspacePanel, close: () => void) => ReactNode;
}

const SIDES: Side[] = ['left', 'right', 'top', 'bottom', 'center'];
const KEY_STEP = 0.05;

export function PanelLayout(p: PanelLayoutProps) {
  const [dragId, setDragId] = useState<string | null>(null);
  const [live, setLive] = useState<{ key: string; sizes: number[] } | null>(null);
  const apply = (action: LayoutAction) => {
    const next = layoutReducer(p.layout, action);
    if (next !== p.layout) p.onLayout(next);
  };

  const frame = (panel: WorkspacePanel, maximised: boolean) => (
    <PanelFrame
      key={panel.id}
      panel={panel}
      title={p.titleOf(panel)}
      icon={p.iconOf(panel)}
      focused={p.focusedId === panel.id}
      maximised={maximised}
      dragId={dragId}
      onDragStart={() => setDragId(panel.id)}
      onDragEnd={() => setDragId(null)}
      onDropAt={(side) => {
        if (dragId && dragId !== panel.id) apply({ type: 'move', id: dragId, target: panel.id, side });
        setDragId(null);
      }}
      onMaximise={() => apply({ type: 'maximize', id: panel.id })}
      onClose={() => p.onClosePanel(panel.id)}
      onFocus={() => p.onFocusPanel(panel.id)}
      renderMoveMenu={p.renderMoveMenu ? (close) => p.renderMoveMenu!(panel, close) : undefined}
    >
      {p.renderBody(panel)}
    </PanelFrame>
  );

  if (p.layout.maximized) {
    const panel = p.panels.get(p.layout.maximized);
    if (panel) return <div className="nx-ws-layout" data-maximised="true">{frame(panel, true)}</div>;
  }

  const node = (n: LayoutNode, path: number[]): ReactNode => {
    if (n.type === 'panel') {
      const panel = p.panels.get(n.id);
      return panel ? frame(panel, false) : null;
    }
    const key = path.join('.');
    const sizes = live && live.key === key ? live.sizes : n.sizes;
    const out: ReactNode[] = [];
    n.children.forEach((c, i) => {
      out.push(
        <div key={`c${i}`} className="nx-ws-cell" style={{ flex: `${sizes[i]} 1 0px` }}>
          {node(c, [...path, i])}
        </div>,
      );
      if (i < n.children.length - 1) {
        out.push(
          <Divider
            key={`d${i}`}
            dir={n.dir}
            value={Math.round(sizes[i] * 100)}
            onDrag={(delta) => setLive({ key, sizes: dragDivider(n.sizes, i, delta) })}
            onDone={(delta) => {
              setLive(null);
              if (delta !== 0) apply({ type: 'resize', path, sizes: dragDivider(n.sizes, i, delta) });
            }}
          />,
        );
      }
    });
    return (
      <div className="nx-ws-split" data-dir={n.dir}>
        {out}
      </div>
    );
  };

  return <div className="nx-ws-layout">{p.layout.root ? node(p.layout.root, []) : null}</div>;
}

/** One divider: drag with the pointer, or focus it and use the arrow keys. */
function Divider({ dir, value, onDrag, onDone }: { dir: 'row' | 'column'; value: number; onDrag: (delta: number) => void; onDone: (delta: number) => void }) {
  const start = useRef<{ at: number; size: number; delta: number } | null>(null);
  const along = (e: { clientX: number; clientY: number }) => (dir === 'row' ? e.clientX : e.clientY);
  return (
    <div
      className="nx-ws-divider"
      data-dir={dir}
      role="separator"
      tabIndex={0}
      aria-orientation={dir === 'row' ? 'vertical' : 'horizontal'}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={value}
      aria-label={t('ws.divider')}
      onPointerDown={(e) => {
        const box = (e.currentTarget.parentElement as HTMLElement | null)?.getBoundingClientRect();
        const size = (dir === 'row' ? box?.width : box?.height) || 1;
        start.current = { at: along(e), size, delta: 0 };
        e.currentTarget.setPointerCapture?.(e.pointerId);
        e.preventDefault();
      }}
      onPointerMove={(e) => {
        const s = start.current;
        if (!s) return;
        s.delta = (along(e) - s.at) / s.size;
        onDrag(s.delta);
      }}
      onPointerUp={(e) => {
        const s = start.current;
        start.current = null;
        e.currentTarget.releasePointerCapture?.(e.pointerId);
        if (s) onDone(s.delta);
      }}
      onPointerCancel={() => {
        start.current = null;
        onDone(0);
      }}
      onKeyDown={(e) => {
        const back = dir === 'row' ? 'ArrowLeft' : 'ArrowUp';
        const fwd = dir === 'row' ? 'ArrowRight' : 'ArrowDown';
        if (e.key !== back && e.key !== fwd) return;
        // Ctrl+Alt+arrow moves the focused panel (the hub's shortcut), not this divider.
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        e.preventDefault();
        e.stopPropagation();
        onDone(e.key === fwd ? KEY_STEP : -KEY_STEP);
      }}
    />
  );
}

interface FrameProps {
  panel: WorkspacePanel;
  title: string;
  icon: IconName;
  focused: boolean;
  maximised: boolean;
  dragId: string | null;
  onDragStart: () => void;
  onDragEnd: () => void;
  onDropAt: (side: Side) => void;
  onMaximise: () => void;
  onClose: () => void;
  onFocus: () => void;
  renderMoveMenu?: (close: () => void) => ReactNode;
  children: ReactNode;
}

function PanelFrame(p: FrameProps) {
  const [over, setOver] = useState<Side | null>(null);
  const [moveOpen, setMoveOpen] = useState(false);
  const dropping = p.dragId !== null && p.dragId !== p.panel.id;
  return (
    <section className="nx-ws-panel" data-type={p.panel.type} data-focused={p.focused ? 'true' : undefined} aria-label={p.title} data-panel-id={p.panel.id} onFocusCapture={p.onFocus} onPointerDownCapture={p.onFocus}>
      <header
        className="nx-ws-phead"
        draggable={!p.maximised}
        title={p.maximised ? undefined : t('ws.dragHint')}
        onDragStart={(e) => {
          e.dataTransfer?.setData('text/plain', p.panel.id);
          if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
          p.onDragStart();
        }}
        onDragEnd={p.onDragEnd}
      >
        <Icon name={p.icon} size={13} />
        <h3 className="nx-ws-ptitle">{p.title}</h3>
        <div className="nx-ws-pactions">
          {p.renderMoveMenu && (
            <div className="nx-ws-add">
              <button type="button" className="nx-icon-btn nx-icon-btn-small" aria-label={t('ws.moveToNamed', { title: p.title })} title={t('ws.moveTo')} aria-haspopup="menu" aria-expanded={moveOpen} onClick={() => setMoveOpen(!moveOpen)}>
                <Icon name="chevRight" size={12} />
              </button>
              {moveOpen && p.renderMoveMenu(() => setMoveOpen(false))}
            </div>
          )}
          <button type="button" className="nx-icon-btn nx-icon-btn-small" aria-label={p.maximised ? t('ws.restoreNamed', { title: p.title }) : t('ws.maximiseNamed', { title: p.title })} title={`${p.maximised ? t('ws.restorePanel') : t('ws.maximise')} (Ctrl+Alt+M)`} aria-pressed={p.maximised} onClick={p.onMaximise}>
            <Icon name={p.maximised ? 'minus' : 'plus'} size={12} />
          </button>
          <button type="button" className="nx-icon-btn nx-icon-btn-small" aria-label={t('ws.closePanelNamed', { title: p.title })} title={`${t('ws.closePanel')} (Ctrl+Alt+X)`} onClick={p.onClose}>
            <Icon name="close" size={12} />
          </button>
        </div>
      </header>
      <div className="nx-ws-pbody">{p.children}</div>
      {dropping && (
        <div className="nx-ws-drop" onDragLeave={() => setOver(null)}>
          {SIDES.map((side) => (
            <div
              key={side}
              className="nx-ws-dropzone"
              data-side={side}
              data-over={over === side ? 'true' : undefined}
              aria-label={t(`ws.drop.${side}` as 'ws.drop.left')}
              onDragOver={(e) => {
                e.preventDefault();
                setOver(side);
              }}
              onDrop={(e) => {
                e.preventDefault();
                setOver(null);
                p.onDropAt(side);
              }}
            />
          ))}
        </div>
      )}
    </section>
  );
}
