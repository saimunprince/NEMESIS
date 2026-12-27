/**
 * Parts adapted from ITACHI (https://github.com/techgptoffical/ITACHI, commit 63225c2), MIT License,
 * Copyright (c) 2026 the ITACHI project: the dock's measures are those of `Dock` in
 * `src/Itachi.Spatial/Hud.cs` (92 high, cells of 84, a 21 radius ring, the name at 63, the lit line at 85).
 */
import type { CSSProperties } from 'react';
import { Glass } from '../../components/cockpit/Glass';
import { ck, type CockpitKey } from './strings';
import { DOCK_PANELS, type PanelId } from './panelHost';

export const PANEL_TITLE: Record<PanelId, CockpitKey> = { system: 'systemTitle', cores: 'coresTitle', voice: 'voiceTitle', today: 'todayTitle', storage: 'storageTitle', accounts: 'accountsTitle' };
/** The one-word name of every dock cell and panel. */
export const SHORT: Record<PanelId | DockAction['id'], CockpitKey> = {
  talk: 'shortTalk',
  type: 'shortType',
  close: 'shortClose',
  deep: 'shortDeep',
  controls: 'shortControls',
  today: 'shortToday',
  system: 'shortSystem',
  cores: 'shortCores',
  voice: 'shortVoice',
  storage: 'shortStorage',
  accounts: 'shortAccounts',
};

const GLYPH: Record<PanelId | DockAction['id'], string> = {
  talk: 'M10 2.5a2.6 2.6 0 0 0-2.6 2.6v4.6a2.6 2.6 0 0 0 5.2 0V5.1A2.6 2.6 0 0 0 10 2.5ZM5 9.5a5 5 0 0 0 10 0M10 14.5v3',
  type: 'M2.5 5.5h15v9h-15zM5.5 8.5h.01M8.5 8.5h.01M11.5 8.5h.01M14.5 8.5h.01M6.5 11.5h7',
  close: 'M5 5l10 10M15 5L5 15',
  deep: 'M2 10s3-5 8-5 8 5 8 5-3 5-8 5-8-5-8-5ZM10 7.6a2.4 2.4 0 1 0 0 4.8 2.4 2.4 0 0 0 0-4.8Z',
  controls: 'M10 6.8a3.2 3.2 0 1 0 0 6.4 3.2 3.2 0 0 0 0-6.4ZM10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2M4.7 4.7l1.4 1.4M13.9 13.9l1.4 1.4M4.7 15.3l1.4-1.4M13.9 6.1l1.4-1.4',
  today: 'M3.5 4.5h13v12h-13zM3.5 8h13M7 2.8v3M13 2.8v3M7 11h.01M10 11h.01M13 11h.01M7 13.8h.01M10 13.8h.01',
  system: 'M2 11h4l2-6 3 10 2.5-7 1.5 3h3',
  cores: 'M4 16V9M8.5 16V5M13 16v-8M17.5 16v-4',
  voice: 'M3 10h1.5M6.5 6.5v7M10 3.5v13M13.5 6.5v7M16 10h1.5',
  storage: 'M2.5 7.5h15v5h-15zM14.5 10h.01',
  accounts: 'M8.5 11.5a3.2 3.2 0 0 0 4.5 0l2.6-2.6a3.2 3.2 0 0 0-4.5-4.5l-.9.9M11.5 8.5a3.2 3.2 0 0 0-4.5 0l-2.6 2.6a3.2 3.2 0 0 0 4.5 4.5l.9-.9',
};

/** A dock cell that does something (Talk, Type, Close) and is lit exactly while that thing is on. */
export interface DockAction {
  id: 'talk' | 'type' | 'deep' | 'controls' | 'close';
  label: string;
  on: boolean;
  /** Reachable but without effect: the label says why. */
  off?: boolean;
  onPress: () => void;
}

export const DOCK_H = 92;
const CELL = (792 - 32) / 9;
/** The dock's width for a number of cells (ITACHI's nine make 792). */
export const dockWidth = (cells: number): number => Math.round(32 + cells * CELL);

interface Props {
  open: readonly PanelId[];
  onToggle: (id: PanelId) => void;
  /** Talk and Type stand first; Deep focus, Controls and Close last, as in ITACHI. */
  actions?: readonly DockAction[];
  still?: boolean;
  style?: CSSProperties;
}

/** The dock (plan row U17). Every cell does something real; a lit one is open or on. */
export function Dock({ open, onToggle, actions = [], still = false, style }: Props) {
  const lead = (a: DockAction) => a.id === 'talk' || a.id === 'type';
  const first = actions.filter(lead);
  const last = actions.filter((a) => !lead(a));
  const cells: { id: PanelId | DockAction['id']; label: string; on: boolean; off?: boolean; press: () => void }[] = [
    ...first.map((a) => ({ id: a.id, label: a.label, on: a.on, off: a.off, press: a.onPress })),
    ...DOCK_PANELS.map((id) => {
      const on = open.includes(id);
      return { id, label: ck(on ? 'dockHide' : 'dockShow', { title: ck(PANEL_TITLE[id]) }), on, press: () => onToggle(id) };
    }),
    ...last.map((a) => ({ id: a.id, label: a.label, on: a.on, off: a.off, press: a.onPress })),
  ];
  return (
    <div className="ck-dock" style={{ width: dockWidth(cells.length), height: DOCK_H, ...style }}>
      <Glass className="ck-dock-glass" chamfer={24} />
      <div className="ck-dock-row" role="toolbar" aria-label={ck('dock')}>
        {cells.map((c, i) => (
          <button
            key={c.id}
            type="button"
            className={still ? 'ck-dock-cell' : 'ck-dock-cell ck-arrive'}
            style={{ '--ck-delay': `${i * 0.05}s`, width: CELL } as CSSProperties}
            aria-pressed={c.on}
            aria-disabled={c.off || undefined}
            aria-label={c.label}
            title={c.label}
            onClick={c.off ? undefined : c.press}
          >
            <span className="ck-dock-ring">
              <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
                <path d={GLYPH[c.id]} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </span>
            <span className="ck-dock-name">{ck(SHORT[c.id])}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
