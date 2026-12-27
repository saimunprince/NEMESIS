/**
 * Parts adapted from ITACHI (https://github.com/techgptoffical/ITACHI, commit 63225c2), MIT License,
 * Copyright (c) 2026 the ITACHI project: the Controls panel follows `Review` in
 * `src/Itachi.Spatial/Kinds.cs` (560 wide, groups of small glass buttons 30 high in rows 36 apart,
 * each group under a label).
 */
import { language } from '../../../i18n';
import { GlassButton } from '../../../components/cockpit/GlassButton';
import { Panel, arrive } from '../../../components/cockpit/Panel';
import { ck } from '../strings';
import type { Slot } from './slot';

export const CONTROLS_W = 560;

export interface ControlGroup {
  label: string;
  cols: number;
  buttons: { id: string; label: string; on?: boolean; onPress: () => void }[];
}

/** The panel's height for its groups (ITACHI's `Build`). */
export const controlsHeight = (groups: readonly { cols: number; buttons: { length: number } }[]): number => groups.reduce((y, g) => y + 22 + Math.ceil(g.buttons.length / g.cols) * 36 + 8, 46) + 12;

/** Controls: every switch of the cockpit in one place. A lit button is really on. */
export function ControlsPanel({ groups, ...slot }: Slot & { groups: readonly ControlGroup[] }) {
  const title = ck('controlsTitle');
  return (
    <Panel title={title} closeLabel={ck('close', { title })} lang={language()} {...slot}>
      <div className="ck-controls">
        {groups.map((g, n) => (
          <div key={g.label} {...arrive(0.05 + n * 0.05, 'ck-controls-group')}>
            <div className="ck-controls-label">{g.label}</div>
            <div className="ck-controls-row" style={{ gridTemplateColumns: `repeat(${g.cols}, 1fr)` }}>
              {g.buttons.map((b) => (
                <GlassButton key={b.id} on={b.on} onClick={b.onPress}>
                  {b.label}
                </GlassButton>
              ))}
            </div>
          </div>
        ))}
      </div>
    </Panel>
  );
}
