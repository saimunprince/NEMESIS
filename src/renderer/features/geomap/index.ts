/**
 * Geographic map panel (docs/JARVIS_WORKSPACE_PLAN.md Phase E), for the hub to register.
 * Named apart from features/memory/MemoryMap.tsx, which is a different "map".
 */
export { GeoMapPanel, type GeoMapPanelProps, type GeoTool } from './GeoMapPanel';
export { serializeGeoMap, restoreGeoMap, emptyGeoMapState, stateFromRow, GEOMAP_STATE_VERSION, type GeoMapState, type GeoMarker, type GeoArea, type GeoRouteLine, type GeoHistoryItem } from './state';
export { haversine, pathLength, ringArea, formatDistance, formatArea, type LatLng } from './distance';
/** The panel type name for the workspaces registry (main checks only its shape). */
export const GEOMAP_PANEL_TYPE = 'geomap';
