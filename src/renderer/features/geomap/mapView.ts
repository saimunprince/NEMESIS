/**
 * The one place that talks to MapLibre GL JS (BSD-3-Clause). The panel uses this small surface,
 * so tests can stand in for MapLibre and the panel never depends on its internals.
 *
 * Style, tiles, sprites and glyphs are jarvis-tiles:// URLs served by the main process (the key
 * never reaches this page). The provider's attribution is always on the map (not collapsible),
 * and popups are set as text, never HTML: place names come from outside.
 */
import { Map as MapLibreMap, Marker, NavigationControl, Popup, ScaleControl, setWorkerUrl, type GeoJSONSource, type MapMouseEvent } from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { LatLng } from './distance';
import type { GeoArea, GeoMarker, GeoRouteLine } from './state';

export interface MapViewOptions {
  styleUrl: string;
  center: LatLng;
  zoom: number;
  bearing?: number;
  pitch?: number;
  attribution: string;
  /** The interface language: place labels prefer names in it (see localizeLabels). Default English. */
  language?: LabelLanguage;
}
export type LabelLanguage = 'en' | 'bn';
export interface MapViewState { center: LatLng; zoom: number; bearing: number; pitch: number }
export interface MapShapes { areas: GeoArea[]; routes: GeoRouteLine[]; draft: LatLng[]; draftKind: 'area' | 'route' | null }

export interface MapView {
  setStyle(url: string): void;
  /** Place labels in this language from now on (also after every style change). */
  setLanguage(lang: LabelLanguage): void;
  flyTo(center: LatLng, zoom?: number): void;
  fitBounds(bbox: [number, number, number, number]): void;
  view(): MapViewState;
  onClick(cb: (p: LatLng) => void): void;
  onMoveEnd(cb: (v: MapViewState) => void): void;
  onError(cb: (message: string) => void): void;
  setMarkers(markers: GeoMarker[]): void;
  setShapes(shapes: MapShapes): void;
  destroy(): void;
}

const SOURCE = 'jarvis-geomap';
let workerSet = false;

type Geometry = { type: 'Polygon'; coordinates: number[][][] } | { type: 'LineString'; coordinates: number[][] } | { type: 'Point'; coordinates: number[] };
type Feature = { type: 'Feature'; properties: Record<string, string>; geometry: Geometry };
type FeatureCollection = { type: 'FeatureCollection'; features: Feature[] };
type SourceData = Parameters<GeoJSONSource['setData']>[0];

function shapesGeoJson(s: MapShapes): FeatureCollection {
  const ring = (pts: LatLng[]) => [...pts.map((p) => [p.lng, p.lat]), [pts[0].lng, pts[0].lat]];
  const line = (pts: LatLng[]) => pts.map((p) => [p.lng, p.lat]);
  const features: Feature[] = [
    ...s.areas.map((a) => ({ type: 'Feature' as const, properties: { kind: 'area', label: a.label }, geometry: { type: 'Polygon' as const, coordinates: [ring(a.points)] } })),
    ...s.routes.map((r) => ({ type: 'Feature' as const, properties: { kind: 'route', label: r.label }, geometry: { type: 'LineString' as const, coordinates: line(r.points) } })),
    ...s.draft.map((p) => ({ type: 'Feature' as const, properties: { kind: 'draft' }, geometry: { type: 'Point' as const, coordinates: [p.lng, p.lat] } })),
  ];
  if (s.draft.length >= 2) features.push({ type: 'Feature', properties: { kind: 'draft-line' }, geometry: { type: 'LineString', coordinates: line(s.draftKind === 'area' && s.draft.length >= 3 ? [...s.draft, s.draft[0]] : s.draft) } });
  return { type: 'FeatureCollection', features };
}

/** The label expression for a language: its own name first, then the name everyone has. */
export function labelExpression(lang: LabelLanguage): unknown[] {
  return lang === 'bn'
    ? ['coalesce', ['get', 'name:bn'], ['get', 'name']]
    : ['coalesce', ['get', 'name:en'], ['get', 'name:latin'], ['get', 'name']];
}

const isNameKey = (k: unknown) => typeof k === 'string' && (k === 'name' || k.startsWith('name:') || k.startsWith('name_'));
/** Whether a text-field shows a place name ({name}, {name:latin}, ["get","name:en"], …), not a house number or ref. */
export function showsName(field: unknown): boolean {
  if (typeof field === 'string') return /\{name([:_][^}]*)?\}/.test(field);
  if (!Array.isArray(field)) return false;
  if (field[0] === 'get' && isNameKey(field[1])) return true;
  return field.some((part) => showsName(part));
}

type LabelMap = { getStyle(): { layers?: { id: string; type?: string; layout?: Record<string, unknown> }[] } | undefined; setLayoutProperty(id: string, name: string, value: unknown): void };
/**
 * Every symbol layer that shows a place name shows it in the interface language where the map
 * has one (Bangla names under an English UI otherwise). Layers that show something else stay as
 * they are. Returns how many layers were changed.
 */
export function localizeLabels(map: LabelMap, lang: LabelLanguage): number {
  let layers: { id: string; type?: string; layout?: Record<string, unknown> }[] = [];
  try { layers = map.getStyle()?.layers || []; } catch { return 0; }
  const expr = labelExpression(lang);
  let n = 0;
  for (const layer of layers) {
    if (layer.type !== 'symbol' || !showsName(layer.layout?.['text-field'])) continue;
    try { map.setLayoutProperty(layer.id, 'text-field', expr); n += 1; } catch { /* a layer the style no longer has */ }
  }
  return n;
}

export function createMapView(container: HTMLElement, o: MapViewOptions): MapView {
  if (!workerSet) {
    try { setWorkerUrl(workerUrl); } catch { /* the library's own default */ }
    workerSet = true;
  }
  const map = new MapLibreMap({
    container,
    style: o.styleUrl,
    center: [o.center.lng, o.center.lat],
    zoom: o.zoom,
    bearing: o.bearing ?? 0,
    pitch: o.pitch ?? 0,
    attributionControl: { compact: false, customAttribution: o.attribution },
  });
  map.addControl(new NavigationControl({ showCompass: true }), 'top-right');
  map.addControl(new ScaleControl({ unit: 'metric' }), 'bottom-left');

  let shapes: MapShapes = { areas: [], routes: [], draft: [], draftKind: null };
  let markers: Marker[] = [];
  // The panel asks for its style again right after it opens: the same style is a no-op (it used to log a
  // 'style is not done loading' warning into Problems on every open). Our shapes come back on 'style.load'.
  let styleNow = o.styleUrl;

  const applyShapes = () => {
    if (!map.isStyleLoaded()) return;
    const data = shapesGeoJson(shapes) as unknown as SourceData;
    const src = map.getSource(SOURCE) as GeoJSONSource | undefined;
    if (src) { src.setData(data); return; }
    map.addSource(SOURCE, { type: 'geojson', data: data as never });
    map.addLayer({ id: `${SOURCE}-fill`, type: 'fill', source: SOURCE, filter: ['==', ['get', 'kind'], 'area'], paint: { 'fill-color': '#2f80ed', 'fill-opacity': 0.2 } });
    map.addLayer({ id: `${SOURCE}-outline`, type: 'line', source: SOURCE, filter: ['==', ['get', 'kind'], 'area'], paint: { 'line-color': '#2f80ed', 'line-width': 2 } });
    map.addLayer({ id: `${SOURCE}-route`, type: 'line', source: SOURCE, filter: ['==', ['get', 'kind'], 'route'], paint: { 'line-color': '#e2552d', 'line-width': 4 } });
    map.addLayer({ id: `${SOURCE}-draft-line`, type: 'line', source: SOURCE, filter: ['==', ['get', 'kind'], 'draft-line'], paint: { 'line-color': '#111', 'line-width': 2, 'line-dasharray': [2, 2] } });
    map.addLayer({ id: `${SOURCE}-draft`, type: 'circle', source: SOURCE, filter: ['==', ['get', 'kind'], 'draft'], paint: { 'circle-radius': 5, 'circle-color': '#111' } });
  };
  let labelLang: LabelLanguage = o.language ?? 'en';
  // After every style change the style's own layers replace ours: add them again, and the labels
  // come back in the style's own language: set them again.
  map.on('style.load', () => { localizeLabels(map as unknown as LabelMap, labelLang); applyShapes(); });

  const view = (): MapViewState => {
    const c = map.getCenter();
    return { center: { lat: c.lat, lng: c.lng }, zoom: map.getZoom(), bearing: map.getBearing(), pitch: map.getPitch() };
  };

  return {
    setStyle: (url) => { if (url === styleNow) return; styleNow = url; map.setStyle(url, { diff: false }); },
    setLanguage: (lang) => {
      if (lang === labelLang) return;
      labelLang = lang;
      if (map.isStyleLoaded()) localizeLabels(map as unknown as LabelMap, lang);
    },
    flyTo: (center, zoom) => map.flyTo({ center: [center.lng, center.lat], ...(zoom === undefined ? {} : { zoom }) }),
    fitBounds: (b) => map.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: 40, maxZoom: 16 }),
    view,
    onClick: (cb) => { map.on('click', (e: MapMouseEvent) => cb({ lat: e.lngLat.lat, lng: e.lngLat.lng })); },
    onMoveEnd: (cb) => { map.on('moveend', () => cb(view())); },
    onError: (cb) => { map.on('error', (e: { error?: { message?: string } }) => cb(String(e?.error?.message || 'map error'))); },
    setMarkers(next) {
      for (const m of markers) m.remove();
      markers = next.map((m) => {
        const popup = new Popup({ offset: 24, closeButton: true }).setText(m.note ? `${m.label} — ${m.note}` : m.label);
        const marker = new Marker({ color: '#e2552d' }).setLngLat([m.lng, m.lat]).setPopup(popup).addTo(map);
        const el = marker.getElement?.();
        if (el) { el.setAttribute('title', m.label); el.setAttribute('aria-label', m.label); }
        return marker;
      });
    },
    setShapes(next) {
      shapes = next;
      applyShapes();
    },
    destroy() {
      for (const m of markers) m.remove();
      markers = [];
      map.remove();
    },
  };
}
