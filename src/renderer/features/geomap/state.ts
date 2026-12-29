/**
 * The map panel's state, and how it is saved per workspace (the Workspace Controller's map_state
 * row: view columns plus `layers` as JSON). `serializeGeoMap` gives the geo:map-save payload (and
 * what a hub can keep as panel state); `restoreGeoMap` reads either back, checking every value,
 * so a damaged or older saved state gives a usable map and never throws.
 */
import type { GeoMapRow, GeoMapSave } from '../../services/geo';
import { pathLength, ringArea, type LatLng } from './distance';
import { t } from '../../i18n';

/** Why the Finish button of a drawing is off (its `title`), or undefined while it works: an area needs 3 points, a route 2. */
export function finishWhy(tool: 'area' | 'route' | 'pan' | 'marker', points: number, routing: boolean): string | undefined {
  if (routing) return t('why.mapRouting');
  const need = tool === 'area' ? 3 : 2;
  return points < need ? t('why.mapNeedPoints', { n: need }) : undefined;
}

export const GEOMAP_STATE_VERSION = 1;
export const MAX_MARKERS = 200;
export const MAX_AREAS = 50;
export const MAX_ROUTES = 50;
export const MAX_POINTS = 500;
export const MAX_HISTORY = 20;
const MAX_LABEL = 120;

export interface GeoMarker { id: string; lat: number; lng: number; label: string; note?: string }
export interface GeoArea { id: string; label: string; points: LatLng[]; areaM2: number }
/** A route on the map: 'straight' is drawn by hand; the others are road routes from the routing provider (with durationS). */
export interface GeoRouteLine { id: string; label: string; points: LatLng[]; mode: 'straight' | 'driving' | 'walking' | 'cycling'; distanceM: number; durationS?: number }
export interface GeoHistoryItem { query: string; lat?: number; lng?: number; label?: string; at: number }

export interface GeoMapState {
  version: number;
  provider: string;
  style: string;
  center: LatLng;
  zoom: number;
  bearing: number;
  pitch: number;
  markers: GeoMarker[];
  areas: GeoArea[];
  routes: GeoRouteLine[];
  history: GeoHistoryItem[];
}

/** Where a new map opens: the whole world, no style chosen (the provider's first is used). */
export function emptyGeoMapState(): GeoMapState {
  return { version: GEOMAP_STATE_VERSION, provider: '', style: '', center: { lat: 20, lng: 0 }, zoom: 1.5, bearing: 0, pitch: 0, markers: [], areas: [], routes: [], history: [] };
}

const num = (v: unknown, min: number, max: number): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : null);
const text = (v: unknown, max = MAX_LABEL): string => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '');
const name = (v: unknown): string => (typeof v === 'string' && /^[a-z0-9-]{0,40}$/.test(v) ? v : '');
const id = (v: unknown, i: number, prefix: string): string => (typeof v === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(v) ? v : `${prefix}${i + 1}`);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const list = (v: unknown, max: number): unknown[] => (Array.isArray(v) ? v.slice(0, max) : []);

function point(v: unknown): LatLng | null {
  // Either { lat, lng } or [lat, lng].
  if (Array.isArray(v) && v.length === 2) {
    const lat = num(v[0], -90, 90);
    const lng = num(v[1], -180, 180);
    return lat === null || lng === null ? null : { lat, lng };
  }
  const o = obj(v);
  const lat = num(o.lat, -90, 90);
  const lng = num(o.lng, -180, 180);
  return lat === null || lng === null ? null : { lat, lng };
}
const points = (v: unknown): LatLng[] => list(v, MAX_POINTS).map(point).filter((p): p is LatLng => p !== null);

const MODES = new Set(['straight', 'driving', 'walking', 'cycling']);

/**
 * Reads a saved state: a geo:map-get row ({ center, zoom, ..., layers }), a serialized payload, or
 * a whole GeoMapState. Anything missing or out of range falls back to the empty map's value.
 */
export function restoreGeoMap(raw: unknown): GeoMapState {
  const base = emptyGeoMapState();
  const o = obj(raw);
  const layers = obj(o.layers && typeof o.layers === 'object' ? o.layers : o);
  const center = point(o.center);
  const markers = list(layers.markers, MAX_MARKERS).flatMap((m, i) => {
    const p = point(m);
    const mo = obj(m);
    if (!p) return [];
    const marker: GeoMarker = { id: id(mo.id, i, 'm'), ...p, label: text(mo.label) || `#${i + 1}` };
    const note = text(mo.note, 240);
    if (note) marker.note = note;
    return [marker];
  });
  const areas = list(layers.areas, MAX_AREAS).flatMap((a, i) => {
    const ao = obj(a);
    const pts = points(ao.points);
    return pts.length >= 3 ? [{ id: id(ao.id, i, 'a'), label: text(ao.label), points: pts, areaM2: ringArea(pts) }] : [];
  });
  const routes = list(layers.routes, MAX_ROUTES).flatMap((r, i) => {
    const ro = obj(r);
    const pts = points(ro.points);
    const mode = typeof ro.mode === 'string' && MODES.has(ro.mode) ? (ro.mode as GeoRouteLine['mode']) : 'straight';
    if (pts.length < 2) return [];
    // Distance is computed here again from the points. A road route keeps the provider's distance
    // only when it is no shorter than its own line (the line is thinned, so it can only be shorter)
    // and its travel time when it is a sane number.
    const line = pathLength(pts);
    const route: GeoRouteLine = { id: id(ro.id, i, 'r'), label: text(ro.label), points: pts, mode, distanceM: line };
    if (mode !== 'straight') {
      const road = num(ro.distanceM, 0, 1e8);
      if (road !== null && road >= line * 0.99) route.distanceM = road;
      const dur = num(ro.durationS, 0, 1e7);
      if (dur !== null) route.durationS = dur;
    }
    return [route];
  });
  const history = list(layers.history, MAX_HISTORY).flatMap((h) => {
    const ho = obj(h);
    const query = text(typeof h === 'string' ? h : ho.query, 200);
    if (!query) return [];
    const item: GeoHistoryItem = { query, at: num(ho.at, 0, 1e15) ?? 0 };
    const p = point(ho);
    if (p) Object.assign(item, p);
    const label = text(ho.label, 300);
    if (label) item.label = label;
    return [item];
  });
  return {
    version: GEOMAP_STATE_VERSION,
    provider: name(o.provider),
    style: name(o.style),
    center: center || base.center,
    zoom: num(o.zoom, 0, 24) ?? base.zoom,
    bearing: num(o.bearing, -360, 360) ?? 0,
    pitch: num(o.pitch, 0, 85) ?? 0,
    markers,
    areas,
    routes,
    history,
  };
}

/** The state → the geo:map-save payload (without workspaceId) and the hub's panel state. */
export function serializeGeoMap(state: GeoMapState): Omit<GeoMapSave, 'workspaceId'> & { layers: Record<string, unknown> } {
  const s = restoreGeoMap(state); // the same checks on the way out
  const r6 = (n: number) => Math.round(n * 1e6) / 1e6;
  const pt = (p: LatLng) => ({ lat: r6(p.lat), lng: r6(p.lng) });
  return {
    provider: s.provider,
    style: s.style,
    center: pt(s.center),
    zoom: Math.round(s.zoom * 100) / 100,
    bearing: Math.round(s.bearing * 10) / 10,
    pitch: Math.round(s.pitch * 10) / 10,
    layers: {
      version: GEOMAP_STATE_VERSION,
      markers: s.markers.map((m) => ({ ...m, ...pt(m) })),
      areas: s.areas.map((a) => ({ id: a.id, label: a.label, points: a.points.map(pt) })),
      routes: s.routes.map((r) => ({
        id: r.id, label: r.label, mode: r.mode, points: r.points.map(pt),
        ...(r.mode !== 'straight' ? { distanceM: Math.round(r.distanceM), ...(r.durationS !== undefined ? { durationS: Math.round(r.durationS) } : {}) } : {}),
      })),
      history: s.history,
    },
  };
}

/** A geo:map-get row (or null) → the state to show. */
export function stateFromRow(row: GeoMapRow | null | undefined): GeoMapState {
  return row ? restoreGeoMap(row) : emptyGeoMapState();
}

/** Adds a search to the history: newest first, no repeats, at most MAX_HISTORY. */
export function pushHistory(history: GeoHistoryItem[], item: GeoHistoryItem): GeoHistoryItem[] {
  return [item, ...history.filter((h) => h.query.toLowerCase() !== item.query.toLowerCase())].slice(0, MAX_HISTORY);
}

/**
 * Three-way merge of a map (Phase H: Jarvis's edits never silently overwrite an unsaved user edit).
 *
 * `base` is the state both sides started from (the last row the panel loaded or saved), `local` the
 * panel's state with the user's unsaved edits, `remote` the row as it is now (Jarvis's map_* tools
 * changed it). Per list (markers, areas, routes) and by id: what the user added stays, what the
 * user removed stays removed, what the user changed wins over Jarvis's version of the same item,
 * and everything else is Jarvis's. The view (centre, zoom, bearing, pitch, style) is the user's when
 * they moved it, else Jarvis's. Search history is the union, newest first. Caps still apply.
 */
export function mergeGeoMap(base: GeoMapState, local: GeoMapState, remote: GeoMapState): GeoMapState {
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  function mergeList<T extends { id: string }>(b: T[], l: T[], r: T[], max: number): T[] {
    const byId = (xs: T[]) => new Map(xs.map((x) => [x.id, x]));
    const B = byId(b);
    const L = byId(l);
    const out: T[] = [];
    const seen = new Set<string>();
    for (const item of r) {
      const before = B.get(item.id);
      const mine = L.get(item.id);
      seen.add(item.id);
      if (before && !mine) continue;                                     // the user removed it
      if (mine && before && !same(mine, before)) { out.push(mine); continue; } // the user changed it
      out.push(mine && !before ? mine : item);
    }
    for (const item of l) {
      if (seen.has(item.id)) continue;
      if (B.has(item.id)) continue;                                      // Jarvis removed it, the user did not touch it
      out.push(item);                                                    // the user added it
    }
    return out.slice(0, max);
  }
  const viewOf = (s: GeoMapState) => ({ center: s.center, zoom: s.zoom, bearing: s.bearing, pitch: s.pitch });
  const userMoved = !same(viewOf(local), viewOf(base));
  const view = userMoved ? viewOf(local) : viewOf(remote);
  const history = [...local.history, ...remote.history]
    .filter((h, i, all) => all.findIndex((x) => x.query === h.query && x.at === h.at) === i)
    .sort((a, b) => b.at - a.at)
    .slice(0, MAX_HISTORY);
  return restoreGeoMap(serializeGeoMap({
    version: GEOMAP_STATE_VERSION,
    provider: local.provider !== base.provider ? local.provider : remote.provider,
    style: local.style !== base.style ? local.style : remote.style,
    ...view,
    markers: mergeList(base.markers, local.markers, remote.markers, MAX_MARKERS),
    areas: mergeList(base.areas, local.areas, remote.areas, MAX_AREAS),
    routes: mergeList(base.routes, local.routes, remote.routes, MAX_ROUTES),
    history,
  }));
}
