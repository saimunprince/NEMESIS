/**
 * The panel type name for the workspaces registry (main checks only its shape). The canonical name
 * is `map`: the hub's slot, the Map template, the `ws.panel.map` title and the engine's
 * workspace_open_panel all use it. `geomap` was the name this module exported before the panel was
 * wired; a panel saved under it opens as the map through a registry alias
 * (features/workspaces/panels/index.ts), and its state goes through restoreGeoMap.
 */
export const GEOMAP_PANEL_TYPE = 'map';
export const LEGACY_GEOMAP_PANEL_TYPE = 'geomap';
