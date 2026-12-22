import { lazy, Suspense, useCallback, useRef } from 'react';
import { t } from '../../../i18n';
import { sendUiCommand } from '../../../services/uiCommands';
import { restoreGeoMap, serializeGeoMap, type GeoMapState } from '../../geomap/state';
import { GEOMAP_PANEL_TYPE, LEGACY_GEOMAP_PANEL_TYPE } from '../../geomap/panelType';
import type { PanelDefinition, PanelProps } from '../registry';

/**
 * The `map` panel: the geographic map (Phase E) inside a workspace.
 *
 * Type name: `map` is canonical (GEOMAP_PANEL_TYPE). A panel saved as `geomap` (the name
 * features/geomap exported before it was wired) opens through the registry alias set up in
 * panels/index.ts; restoreGeoMap reads any shape it was saved in, so nothing is lost.
 *
 * The map's truth per workspace is the controller's map_state row (geo:map-get / geo:map-save,
 * which the engine's map_* tools also use). The panel state keeps the same serialized copy, so a
 * workspace whose row is missing still opens where it was.
 *
 * MapLibre is about 1.6 MB, so the map component loads only when a map panel is shown.
 */
const GeoMapPanel = lazy(() => import('../../geomap/GeoMapPanel').then((m) => ({ default: m.GeoMapPanel })));

export { GEOMAP_PANEL_TYPE, LEGACY_GEOMAP_PANEL_TYPE };
export const restoreMapPanel = (raw: unknown): GeoMapState => restoreGeoMap(raw);
export const serializeMapPanel = (state: GeoMapState): Record<string, unknown> => serializeGeoMap(state) as unknown as Record<string, unknown>;

function MapWorkspacePanel({ state, save, ctx }: PanelProps<GeoMapState>) {
  // One callback for the panel's life: GeoMapPanel's save effect depends on it.
  const saveRef = useRef(save);
  saveRef.current = save;
  const onStateChange = useCallback((next: GeoMapState) => saveRef.current(next), []);
  const onOpenSettings = useCallback(() => { sendUiCommand({ screen: 'settings', part: 'map' }); }, []);
  return (
    <Suspense
      fallback={
        <p className="nx-set-loading" role="status">
          <span className="nx-spinner" aria-hidden="true" /> {t('geo.loading')}
        </p>
      }
    >
      <GeoMapPanel ipc={ctx.ipc} workspaceId={ctx.workspaceId} initialState={state} onStateChange={onStateChange} onOpenSettings={onOpenSettings} />
    </Suspense>
  );
}

export const mapPanel: PanelDefinition<GeoMapState> = {
  type: GEOMAP_PANEL_TYPE,
  title: 'ws.panel.map',
  icon: 'globe',
  component: MapWorkspacePanel,
  serialize: serializeMapPanel,
  restore: restoreMapPanel,
};
