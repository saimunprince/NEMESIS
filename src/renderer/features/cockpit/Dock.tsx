import type { CSSProperties } from 'react';
import { Glass } from '../../components/cockpit/Glass';
import { ck, type CockpitKey } from './strings';
import { PANEL_IDS, type PanelId } from './panelHost';

export const PANEL_TITLE: Record<PanelId, CockpitKey> = { system: 'systemTitle', cores: 'coresTitle', voice: 'voiceTitle', storage: 'storageTitle', accounts: 'accountsTitle' };

const GLYPH: Record<PanelId, string> = {
  system: 'M2 11h4l2-6 3 10 2.5-7 1.5 3h5',
  cores: 'M4 16V9M8.5 16V5M13 16v-8M17.5 16v-4',
  voice: 'M10 2.5a2.6 2.6 0 0 0-2.6 2.6v4.6a2.6 2.6 0 0 0 5.2 0V5.1A2.6 2.6 0 0 0 10 2.5ZM5 9.5a5 5 0 0 0 10 0M10 14.5v3',
  storage: 'M3.5 5.5c0-1.4 2.9-2.5 6.5-2.5s6.5 1.1 6.5 2.5S13.6 8 10 8 3.5 6.9 3.5 5.5ZM3.5 5.5v9c0 1.4 2.9 2.5 6.5 2.5s6.5-1.1 6.5-2.5v-9M3.5 10c0 1.4 2.9 2.5 6.5 2.5s6.5-1.1 6.5-2.5',
  accounts: 'M8.5 11.5a3.2 3.2 0 0 0 4.5 0l2.6-2.6a3.2 3.2 0 0 0-4.5-4.5l-.9.9M11.5 8.5a3.2 3.2 0 0 0-4.5 0l-2.6 2.6a3.2 3.2 0 0 0 4.5 4.5l.9-.9',
};

interface Props {
  open: readonly PanelId[];
  onToggle: (id: PanelId) => void;
  still?: boolean;
}

/**
 * The dock (plan row U17): one glass with a round button per standing panel. A button is lit
 * exactly while its panel is open; the cells arrive one after another.
 */
export function Dock({ open, onToggle, still = false }: Props) {
  return (
    <Glass className="ck-dock" chamfer={14}>
      <div className="ck-dock-row" role="toolbar" aria-label={ck('dock')}>
        {PANEL_IDS.map((id, i) => {
          const on = open.includes(id);
          const title = ck(PANEL_TITLE[id]);
          const label = ck(on ? 'dockHide' : 'dockShow', { title });
          return (
            <button
              key={id}
              type="button"
              className={still ? 'ck-dock-cell' : 'ck-dock-cell ck-arrive'}
              style={{ '--ck-delay': `${i * 0.06}s` } as CSSProperties}
              aria-pressed={on}
              aria-label={label}
              title={label}
              onClick={() => onToggle(id)}
            >
              <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
                <path d={GLYPH[id]} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          );
        })}
      </div>
    </Glass>
  );
}
