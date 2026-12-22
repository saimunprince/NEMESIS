import { t } from '../../../i18n';
import { Icon } from '../../../components/Icon';
import type { PanelDefinition, PanelProps } from '../registry';

/**
 * Slots for panel types whose real panel is being built (Jarvis Browser: Phase D, map: Phase E).
 * The slot keeps whatever state was saved (it is handed back unchanged), so a workspace made with
 * the placeholder opens in the real panel later without losing anything.
 */
type Raw = Record<string, unknown>;

function PendingPanel({ panel }: PanelProps<Raw>) {
  return (
    <div className="nx-ws-emptybox">
      <Icon name={panel.type === 'map' ? 'globe' : 'desktop'} size={26} />
      <p>{t('ws.pending.title')}</p>
      <p className="nx-set-hint">{t(panel.type === 'map' ? 'ws.pending.map' : 'ws.pending.browser')}</p>
    </div>
  );
}

const keep = (raw: unknown): Raw => (raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...(raw as Raw) } : {});

export const browserSlot: PanelDefinition<Raw> = { type: 'browser', title: 'ws.panel.browser', icon: 'globe', component: PendingPanel, serialize: keep, restore: keep, placeholder: true };
export const mapSlot: PanelDefinition<Raw> = { type: 'map', title: 'ws.panel.map', icon: 'globe', component: PendingPanel, serialize: keep, restore: keep, placeholder: true };

/** A saved panel whose type this build does not know: shown, never dropped. */
export function UnknownPanel({ type }: { type: string }) {
  return (
    <div className="nx-ws-emptybox">
      <Icon name="alert" size={24} />
      <p>{t('ws.unknownPanel', { type })}</p>
    </div>
  );
}
