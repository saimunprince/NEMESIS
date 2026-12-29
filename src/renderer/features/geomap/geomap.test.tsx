import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createIpcClient } from '../../services/ipc';
import { fakeBridge } from '../../test/fakes';
import { pick } from '../../test/select';
import type { GeoRouting, GeoStatus, RouteMode } from '../../services/geo';
import { EARTH_RADIUS_M, formatArea, formatDistance, formatDuration, haversine, pathLength, ringArea } from './distance';
import { emptyGeoMapState, MAX_HISTORY, mergeGeoMap, pushHistory, restoreGeoMap, serializeGeoMap, stateFromRow } from './state';
import { GeoMapPanel } from './GeoMapPanel';
import { labelExpression, localizeLabels, showsName } from './mapView';
import { setLanguage } from '../../i18n';
import { GEOMAP_PANEL_TYPE } from './panelType';
import { MapProviderSection } from './MapProviderSection';
import { enGeo } from '../../i18n/en-geo';
import { bnGeo } from '../../i18n/bn-geo';

// MapLibre stand-in: records what the panel asks of it (WebGL does not exist in jsdom).
const fake = vi.hoisted(() => {
  const maps: FakeMapT[] = [];
  const markers: { lngLat: [number, number]; text: string; removed: boolean }[] = [];
  type FakeLayer = { id: string; type: string; layout?: Record<string, unknown> };
  type FakeMapT = { options: Record<string, unknown>; handlers: Record<string, ((e: unknown) => void)[]>; styles: string[]; flights: unknown[]; removed: boolean; emit: (n: string, e?: unknown) => void; layers: FakeLayer[]; layout: [string, string, unknown][]; loaded: boolean };
  class FakeMap {
    options: Record<string, unknown>;
    handlers: Record<string, ((e: unknown) => void)[]> = {};
    styles: string[] = [];
    flights: unknown[] = [];
    removed = false;
    layers: FakeLayer[] = [];
    layout: [string, string, unknown][] = [];
    loaded = false;
    constructor(options: Record<string, unknown>) { this.options = options; maps.push(this as unknown as FakeMapT); }
    on(name: string, cb: (e: unknown) => void) { (this.handlers[name] ||= []).push(cb); return this; }
    emit(name: string, e?: unknown) { for (const cb of this.handlers[name] || []) cb(e); }
    addControl() { return this; }
    isStyleLoaded() { return this.loaded; }
    getStyle() { return { layers: this.layers }; }
    setLayoutProperty(id: string, name: string, value: unknown) { this.layout.push([id, name, value]); }
    getSource() { return undefined; }
    addSource() { return this; }
    addLayer() { return this; }
    setStyle(url: string) { this.styles.push(url); }
    flyTo(o: unknown) { this.flights.push(o); }
    fitBounds(b: unknown) { this.flights.push({ bounds: b }); }
    getCenter() { return { lat: 23.7, lng: 90.4 }; }
    getZoom() { return 11; }
    getBearing() { return 0; }
    getPitch() { return 0; }
    remove() { this.removed = true; }
  }
  class FakePopup { text = ''; setText(t: string) { this.text = t; return this; } }
  class FakeMarker {
    rec = { lngLat: [0, 0] as [number, number], text: '', removed: false };
    el = { setAttribute: () => {} };
    setLngLat(ll: [number, number]) { this.rec.lngLat = ll; return this; }
    setPopup(p: FakePopup) { this.rec.text = p.text; return this; }
    addTo() { markers.push(this.rec); return this; }
    getElement() { return this.el; }
    remove() { this.rec.removed = true; }
  }
  return { maps, markers, FakeMap, FakeMarker, FakePopup };
});

vi.mock('maplibre-gl', () => ({
  Map: fake.FakeMap,
  Marker: fake.FakeMarker,
  Popup: fake.FakePopup,
  NavigationControl: class {},
  ScaleControl: class {},
  setWorkerUrl: () => {},
}));

afterEach(() => {
  cleanup();
  fake.maps.length = 0;
  fake.markers.length = 0;
});

const STYLE_URL = 'jarvis-tiles://maptiler/maps/streets-v2/style.json';
const ORS = { id: 'openrouteservice', name: 'OpenRouteService', needsKey: true, termsUrl: 'https://openrouteservice.org/terms-of-service/', modes: ['driving', 'walking', 'cycling'] as RouteMode[] };
const NO_ROUTING: GeoRouting = { provider: '', hasKey: false, configured: false, reason: 'no_provider', attribution: '', modes: [], providers: [ORS] };
const ROUTING: GeoRouting = { provider: 'openrouteservice', hasKey: true, configured: true, reason: '', attribution: '© openrouteservice.org by HeiGIT © OpenStreetMap contributors', modes: ORS.modes, providers: [ORS] };
function status(extra: Partial<GeoStatus> = {}): GeoStatus {
  return {
    ok: true, locked: false, secure: true, configured: true, reason: '', localOnly: false, provider: 'maptiler', hasKey: true,
    providers: [{ id: 'maptiler', name: 'MapTiler', needsKey: true, features: { tiles: true, geocode: true, reverse: true, search: true, route: false }, termsUrl: 'https://www.maptiler.com/copyright/' }],
    features: { tiles: true, geocode: true, reverse: true, search: true, route: false },
    styles: [{ id: 'streets-v2', label: 'Streets', url: STYLE_URL }, { id: 'hybrid', label: 'Satellite', url: 'jarvis-tiles://maptiler/maps/hybrid/style.json' }],
    attribution: '© MapTiler © OpenStreetMap contributors',
    routing: NO_ROUTING,
    ...extra,
  };
}
const WS = 'w_00000000000000a1';

function setup(answers: Record<string, unknown> = {}, props: Partial<Parameters<typeof GeoMapPanel>[0]> = {}) {
  const b = fakeBridge({
    'geo:status': status(),
    'geo:map-get': { ok: true, map: null },
    'geo:map-save': (a: unknown) => ({ ok: true, map: a }),
    'geo:locations': { ok: true, locations: [] },
    'geo:routes': { ok: true, routes: [] },
    ...answers,
  });
  const ipc = createIpcClient(b.bridge);
  const view = render(<GeoMapPanel ipc={ipc} workspaceId={WS} saveDelayMs={0} {...props} />);
  return { ...b, ipc, view };
}
const calls = (invoke: ReturnType<typeof fakeBridge>['invoke'], ch: string) => invoke.mock.calls.filter((c) => c[0] === ch).map((c) => c[1]);

// ── distance maths ──────────────────────────────────────────────────────────

describe('distance, computed locally', () => {
  it('haversine: one degree on the equator and along a meridian', () => {
    const deg = (2 * Math.PI * EARTH_RADIUS_M) / 360;
    expect(haversine({ lat: 0, lng: 0 }, { lat: 0, lng: 1 })).toBeCloseTo(deg, 3);
    expect(haversine({ lat: 10, lng: 20 }, { lat: 11, lng: 20 })).toBeCloseTo(deg, 3);
    expect(haversine({ lat: 5, lng: 5 }, { lat: 5, lng: 5 })).toBe(0);
  });
  it('haversine: known city pairs within 0.5 %', () => {
    const london = { lat: 51.5074, lng: -0.1278 };
    const paris = { lat: 48.8566, lng: 2.3522 };
    expect(Math.abs(haversine(london, paris) - 343_500) / 343_500).toBeLessThan(0.005);
    const dhaka = { lat: 23.8103, lng: 90.4125 };
    const ctg = { lat: 22.3569, lng: 91.7832 };
    expect(Math.abs(haversine(dhaka, ctg) - 213_000) / 213_000).toBeLessThan(0.01);
    // Across the antimeridian: short way round.
    expect(haversine({ lat: 0, lng: 179.5 }, { lat: 0, lng: -179.5 })).toBeCloseTo((2 * Math.PI * EARTH_RADIUS_M) / 360, 0);
  });
  it('path length adds the legs; ring area of a 1°×1° square on the equator', () => {
    const p = [{ lat: 0, lng: 0 }, { lat: 0, lng: 1 }, { lat: 1, lng: 1 }];
    expect(pathLength(p)).toBeCloseTo(haversine(p[0], p[1]) + haversine(p[1], p[2]), 6);
    expect(pathLength([p[0]])).toBe(0);
    const sq = [{ lat: 0, lng: 0 }, { lat: 0, lng: 1 }, { lat: 1, lng: 1 }, { lat: 1, lng: 0 }];
    const expected = EARTH_RADIUS_M ** 2 * (Math.PI / 180) * Math.sin(Math.PI / 180);
    expect(ringArea(sq)).toBeCloseTo(expected, -3);
    expect(ringArea(sq.slice(0, 2))).toBe(0);
  });
  it('formats metres, kilometres and areas', () => {
    expect(formatDistance(850, 'en')).toBe('850 m');
    expect(formatDistance(12_440, 'en')).toBe('12.4 km');
    expect(formatDistance(1_204_000, 'en')).toBe('1,204 km');
    expect(formatDistance(-1)).toBe('');
    expect(formatArea(3200, 'en')).toBe('3,200 m²');
    expect(formatArea(4_500_000, 'en')).toBe('4.5 km²');
  });
});

// ── state save / restore ───────────────────────────────────────────────────

describe('serialize and restore', () => {
  it('round trip keeps the view, markers, areas, routes and history', () => {
    const s = {
      ...emptyGeoMapState(),
      provider: 'maptiler', style: 'hybrid', center: { lat: 23.81, lng: 90.41 }, zoom: 12.5, bearing: 15, pitch: 30,
      markers: [{ id: 'm1', lat: 23.81, lng: 90.41, label: 'Office', note: 'Gulshan' }],
      areas: [{ id: 'a1', label: 'Park', points: [{ lat: 0, lng: 0 }, { lat: 0, lng: 1 }, { lat: 1, lng: 1 }], areaM2: 0 }],
      routes: [{ id: 'r1', label: 'Walk', points: [{ lat: 0, lng: 0 }, { lat: 0, lng: 1 }], mode: 'straight' as const, distanceM: 1 }],
      history: [{ query: 'dhaka', lat: 23.7, lng: 90.4, label: 'Dhaka', at: 5 }],
    };
    const saved = serializeGeoMap(s);
    expect(saved.center).toEqual({ lat: 23.81, lng: 90.41 });
    const back = restoreGeoMap(JSON.parse(JSON.stringify(saved)));
    expect(back.style).toBe('hybrid');
    expect(back.zoom).toBe(12.5);
    expect(back.markers).toEqual(s.markers);
    expect(back.areas[0].points).toEqual(s.areas[0].points);
    expect(back.areas[0].areaM2).toBeCloseTo(ringArea(s.areas[0].points), 3); // computed again: half of a 1° square
    // The distance is computed again, never taken from what was saved.
    expect(back.routes[0].distanceM).toBeCloseTo(haversine({ lat: 0, lng: 0 }, { lat: 0, lng: 1 }), 3);
    expect(back.history).toEqual(s.history);
  });
  it('reads a geo:map-get row the same way', () => {
    const row = { workspaceId: WS, provider: 'maptiler', style: 'streets-v2', center: { lat: 1, lng: 2 }, zoom: 3, bearing: 0, pitch: 0, layers: { markers: [{ id: 'x', lat: 1, lng: 2, label: 'X' }] }, updatedAt: 1 };
    const s = stateFromRow(row);
    expect(s.center).toEqual({ lat: 1, lng: 2 });
    expect(s.markers[0].label).toBe('X');
    expect(stateFromRow(null)).toEqual(emptyGeoMapState());
  });
  it('damaged or hostile input gives a usable map and never throws', () => {
    const s = restoreGeoMap({ center: { lat: 'x', lng: 999 }, zoom: 99, style: '../evil', layers: { markers: [{ lat: 1 }, { lat: 1, lng: 2, label: 'ok\u0007' }, null], areas: [{ points: [[1, 2]] }], routes: 'nope', history: ['a', 7, { query: '' }] } });
    expect(s.center).toEqual(emptyGeoMapState().center);
    expect(s.zoom).toBe(emptyGeoMapState().zoom);
    expect(s.style).toBe('');
    expect(s.markers).toHaveLength(1);
    expect(s.markers[0].label).toBe('ok');
    expect(s.areas).toEqual([]);
    expect(s.routes).toEqual([]);
    expect(s.history.map((h) => h.query)).toEqual(['a']);
    for (const raw of [null, undefined, 5, 'x', []]) expect(() => restoreGeoMap(raw)).not.toThrow();
  });
  it('history: newest first, no repeats, capped', () => {
    let h = [] as ReturnType<typeof emptyGeoMapState>['history'];
    for (let i = 0; i < MAX_HISTORY + 5; i += 1) h = pushHistory(h, { query: `q${i}`, at: i });
    h = pushHistory(h, { query: 'Q30', at: 99 });
    expect(h).toHaveLength(MAX_HISTORY);
    expect(h[0].query).toBe('Q30');
  });
});

// ── the panel ──────────────────────────────────────────────────────────────

describe('GeoMapPanel', () => {
  it('no key: a clear "not set up" state, no map drawn, Settings offered', async () => {
    const onOpenSettings = vi.fn();
    setup({ 'geo:status': status({ configured: false, reason: 'no_key', hasKey: false }) }, { onOpenSettings });
    expect(await screen.findByText(enGeo['geo.notConfiguredTitle'])).toBeTruthy();
    expect(screen.getByText(enGeo['geo.reason.no_key'])).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: enGeo['geo.openSettings'] }));
    expect(onOpenSettings).toHaveBeenCalled();
    expect(fake.maps).toHaveLength(0);
  });

  it('Local-only mode: says so instead of a blank map', async () => {
    setup({ 'geo:status': status({ configured: false, reason: 'local_only', localOnly: true }) });
    expect(await screen.findByText(enGeo['geo.reason.local_only'])).toBeTruthy();
    expect(fake.maps).toHaveLength(0);
    expect(GEOMAP_PANEL_TYPE).toBe('map');
  });

  it('configured: the map loads its style over jarvis-tiles, attribution always shown', async () => {
    setup();
    await waitFor(() => expect(fake.maps).toHaveLength(1));
    const opts = fake.maps[0].options as { style: string; attributionControl: { compact: boolean; customAttribution: string } };
    expect(opts.style).toBe(STYLE_URL);
    expect(opts.attributionControl.compact).toBe(false);
    expect(opts.attributionControl.customAttribution).toMatch(/MapTiler/);
    expect(screen.getByTestId('geomap-attribution').textContent).toMatch(/OpenStreetMap contributors/);
    expect(document.querySelector('select')).toBeNull(); // UI-01: the app's own drop-down, never a native one
    expect(fake.maps[0].styles).toEqual([]); // the style it opened with is not asked for a second time
    pick(screen.getByLabelText(enGeo['geo.style']), 'hybrid');
    await waitFor(() => expect(fake.maps[0].styles).toContain('jarvis-tiles://maptiler/maps/hybrid/style.json'));
  });

  it('the "My location" question takes the focus on Not now and closes on Escape', async () => {
    setup();
    await waitFor(() => expect(fake.maps).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: enGeo['geo.myLocation'] }));
    const ask = screen.getByRole('alertdialog');
    expect(document.activeElement).toBe(within(ask).getByRole('button', { name: enGeo['geo.notNow'] }));
    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('restores the workspace map: view and markers', async () => {
    setup({ 'geo:map-get': { ok: true, map: { workspaceId: WS, provider: 'maptiler', style: 'streets-v2', center: { lat: 23.8, lng: 90.4 }, zoom: 9, bearing: 0, pitch: 0, layers: { markers: [{ id: 'm1', lat: 23.8, lng: 90.4, label: 'Office' }] }, updatedAt: 1 } } });
    await waitFor(() => expect(fake.maps).toHaveLength(1));
    expect(fake.maps[0].options.center).toEqual([90.4, 23.8]);
    expect(fake.maps[0].options.zoom).toBe(9);
    expect(await screen.findByRole('button', { name: 'Office' })).toBeTruthy();
    await waitFor(() => expect(fake.markers.some((m) => m.text === 'Office' && !m.removed)).toBe(true));
  });

  it("Jarvis's map tools: a save marked origin 'jarvis' for this workspace is loaded again; others are not", async () => {
    let row: unknown = null;
    const { emit, invoke } = setup({ 'geo:map-get': () => ({ ok: true, map: row }) });
    await waitFor(() => expect(fake.maps).toHaveLength(1));
    const before = calls(invoke, 'geo:map-get').length;
    row = { workspaceId: WS, provider: 'maptiler', style: 'streets-v2', center: { lat: 23.79, lng: 90.41 }, zoom: 13, bearing: 0, pitch: 0, layers: { markers: [{ id: 'm1', lat: 23.79, lng: 90.41, label: 'Gulshan EV Hub' }] }, updatedAt: 2 };
    emit('workspaces:event', { type: 'map-saved', revision: 5, at: 1, workspaceId: 'w_00000000000000ff', origin: 'jarvis' });
    emit('workspaces:event', { type: 'map-saved', revision: 6, at: 1, workspaceId: WS });
    expect(calls(invoke, 'geo:map-get').length).toBe(before);
    emit('workspaces:event', { type: 'map-saved', revision: 7, at: 1, workspaceId: WS, origin: 'jarvis' });
    expect(await screen.findByRole('button', { name: 'Gulshan EV Hub' })).toBeTruthy();
    await waitFor(() => expect(fake.maps[0].flights.length).toBeGreaterThan(0));
    // Loading it is not a change of the user's: nothing is saved back.
    expect(calls(invoke, 'geo:map-save')).toHaveLength(0);
  });

  it('search: results as text, a pick adds a marker, history, and the workspace is saved', async () => {
    const { invoke } = setup({
      'geo:search': { ok: true, provider: 'maptiler', attribution: '', untrusted: true, results: [{ id: 'p1', name: 'Dhaka', label: 'Dhaka, <b>Bangladesh</b>', lat: 23.71, lng: 90.41, kind: 'municipality' }] },
    });
    await waitFor(() => expect(fake.maps).toHaveLength(1));
    fireEvent.change(screen.getByLabelText(enGeo['geo.search']), { target: { value: 'dhaka' } });
    fireEvent.click(screen.getByRole('button', { name: enGeo['geo.searchGo'] }));
    const result = await screen.findByRole('button', { name: 'Dhaka, <b>Bangladesh</b>' });
    expect(document.querySelector('b')).toBeNull(); // provider text is never HTML
    fireEvent.click(result);
    await waitFor(() => expect(fake.markers.some((m) => m.text === 'Dhaka')).toBe(true));
    expect(calls(invoke, 'geo:search')[0]).toMatchObject({ query: 'dhaka', language: 'en' });
    await waitFor(() => {
      const saves = calls(invoke, 'geo:map-save') as { workspaceId: string; layers: { markers: { label: string }[]; history: { query: string }[] } }[];
      const last = saves.at(-1);
      expect(last?.workspaceId).toBe(WS);
      expect(last?.layers.markers[0].label).toBe('Dhaka');
      expect(last?.layers.history[0].query).toBe('dhaka');
    });
  });

  it('search failure is said plainly', async () => {
    setup({ 'geo:search': { ok: false, code: 'key_rejected' } });
    await waitFor(() => expect(fake.maps).toHaveLength(1));
    fireEvent.change(screen.getByLabelText(enGeo['geo.search']), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: enGeo['geo.searchGo'] }));
    expect(await screen.findByText(enGeo['geo.err.key_rejected'])).toBeTruthy();
  });

  it('map labels follow the interface language after each style load; house numbers and refs stay', async () => {
    const STYLE_LAYERS = [
      { id: 'place-city', type: 'symbol', layout: { 'text-field': '{name:latin}\n{name:nonlatin}' } },
      { id: 'road-label', type: 'symbol', layout: { 'text-field': ['coalesce', ['get', 'name_en'], ['get', 'name']] } },
      { id: 'housenumber', type: 'symbol', layout: { 'text-field': '{housenumber}' } },
      { id: 'road-shield', type: 'symbol', layout: { 'text-field': ['get', 'ref'] } },
      { id: 'water', type: 'fill' },
    ];
    setup();
    await waitFor(() => expect(fake.maps).toHaveLength(1));
    const m = fake.maps[0];
    m.layers = STYLE_LAYERS;
    act(() => m.emit('style.load'));
    const en = ['coalesce', ['get', 'name:en'], ['get', 'name:latin'], ['get', 'name']];
    expect(m.layout).toEqual([['place-city', 'text-field', en], ['road-label', 'text-field', en]]);
    // A new style (Satellite) comes with its own labels: they are set again.
    m.layout.length = 0;
    pick(screen.getByLabelText(enGeo['geo.style']), 'hybrid');
    await waitFor(() => expect(m.styles).toHaveLength(1));
    act(() => m.emit('style.load'));
    expect(m.layout.map((x) => x[0])).toEqual(['place-city', 'road-label']);
  });

  it('a Bangla interface asks for Bangla names first', async () => {
    setLanguage('bn');
    try {
      setup();
      await waitFor(() => expect(fake.maps).toHaveLength(1));
      fake.maps[0].layers = [{ id: 'place', type: 'symbol', layout: { 'text-field': ['get', 'name'] } }];
      act(() => fake.maps[0].emit('style.load'));
      expect(fake.maps[0].layout).toEqual([['place', 'text-field', ['coalesce', ['get', 'name:bn'], ['get', 'name']]]]);
    } finally { setLanguage('en'); }
  });

  it('label helpers: which fields show names, and a broken style changes nothing', () => {
    expect(showsName('{name}')).toBe(true);
    expect(showsName('{name_int}')).toBe(true);
    expect(showsName('{housenumber}')).toBe(false);
    expect(showsName(['format', ['get', 'name:latin'], {}])).toBe(true);
    expect(showsName(['get', 'ref'])).toBe(false);
    expect(showsName(undefined)).toBe(false);
    expect(labelExpression('bn')).toEqual(['coalesce', ['get', 'name:bn'], ['get', 'name']]);
    expect(localizeLabels({ getStyle: () => { throw new Error('not loaded'); }, setLayoutProperty: () => {} }, 'en')).toBe(0);
  });

  it('no routing key: the route hint names OpenRouteService and where to add it, and Finish says why the line is straight', async () => {
    setup();
    await waitFor(() => expect(fake.maps).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: enGeo['geo.tool.route'] }));
    expect(screen.getByText(enGeo['geo.noRoutingHint'])).toBeTruthy();
    expect(enGeo['geo.noRoutingHint']).toMatch(/OpenRouteService/);
    expect(enGeo['geo.noRoutingHint']).toMatch(/Settings → Map provider → Routing/);
    act(() => {
      fake.maps[0].emit('click', { lngLat: { lat: 0, lng: 0 } });
      fake.maps[0].emit('click', { lngLat: { lat: 0, lng: 1 } });
    });
    fireEvent.click(screen.getByRole('button', { name: enGeo['geo.finish'] }));
    expect(await screen.findByText(enGeo['geo.noRoutingDrawn'])).toBeTruthy();
    expect(bnGeo['geo.noRoutingDrawn']).toMatch(/OpenRouteService/);
  });

  it('draw a route: clicks add stops, Finish gives a straight-line distance computed here', async () => {
    const onStateChange = vi.fn();
    setup({}, { onStateChange });
    await waitFor(() => expect(fake.maps).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: enGeo['geo.tool.route'] }));
    act(() => {
      fake.maps[0].emit('click', { lngLat: { lat: 0, lng: 0 } });
      fake.maps[0].emit('click', { lngLat: { lat: 0, lng: 1 } });
    });
    expect(screen.getByText(/Distance: 111 km/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: enGeo['geo.finish'] }));
    expect(await screen.findByText(enGeo['geo.straightLine'])).toBeTruthy();
    const last = onStateChange.mock.calls.at(-1)?.[0];
    expect(last.routes[0].distanceM).toBeCloseTo(111_195, -1);
  });

  it('draw a route with a routing provider: the road line, distance and travel time come from geo:route', async () => {
    const onStateChange = vi.fn();
    // A road route a little longer than the straight line, through a bend (shape of OpenRouteService's answer, joined in main).
    const road = { distanceM: 130_000, durationS: 5_400, points: [[0, 0], [0.3, 0.5], [0, 1]] as [number, number][], bbox: [0, 0, 1, 0.3] as [number, number, number, number], legs: 1, mode: 'driving' as RouteMode };
    const { invoke } = setup({
      'geo:status': status({ features: { tiles: true, geocode: true, reverse: true, search: true, route: true }, routing: ROUTING }),
      'geo:route': { ok: true, provider: 'openrouteservice', attribution: ROUTING.attribution, untrusted: true, results: [road] },
    }, { onStateChange });
    await waitFor(() => expect(fake.maps).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: enGeo['geo.tool.route'] }));
    expect(document.querySelector('select')).toBeNull();
    pick(screen.getByLabelText(enGeo['geo.routeMode']), 'walking');
    act(() => {
      fake.maps[0].emit('click', { lngLat: { lat: 0, lng: 0 } });
      fake.maps[0].emit('click', { lngLat: { lat: 0, lng: 1 } });
    });
    fireEvent.click(screen.getByRole('button', { name: enGeo['geo.finish'] }));
    expect(await screen.findByText(/Time: 1 h 30 min/)).toBeTruthy();
    expect(screen.getByText(/Distance: 130 km/)).toBeTruthy();
    expect(screen.queryByText(enGeo['geo.straightLine'])).toBeNull();
    expect(calls(invoke, 'geo:route')[0]).toEqual({ points: [[0, 0], [0, 1]], mode: 'walking' });
    expect(screen.getByTestId('geomap-attribution').textContent).toContain('openrouteservice.org');
    const last = onStateChange.mock.calls.at(-1)?.[0];
    expect(last.routes[0]).toMatchObject({ mode: 'driving', distanceM: 130_000, durationS: 5_400 });
    expect(last.routes[0].points).toHaveLength(3);
    // Saved and read back: the road distance and time survive, checked against the line.
    const back = restoreGeoMap(serializeGeoMap(last));
    expect(back.routes[0]).toMatchObject({ mode: 'driving', distanceM: 130_000, durationS: 5_400 });
    const forged = restoreGeoMap({ layers: { routes: [{ id: 'r1', mode: 'driving', points: [[0, 0], [0, 1]], distanceM: 5, durationS: -1 }] } });
    expect(forged.routes[0].distanceM).toBeCloseTo(111_195, -1);
    expect(forged.routes[0].durationS).toBeUndefined();
  });

  it('routing provider set but no road route found: a straight line, and the panel says why', async () => {
    const onStateChange = vi.fn();
    setup({
      'geo:status': status({ features: { tiles: true, geocode: true, reverse: true, search: true, route: true }, routing: ROUTING }),
      'geo:route': { ok: false, code: 'no_route', message: 'No road route was found between these points.' },
    }, { onStateChange });
    await waitFor(() => expect(fake.maps).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: enGeo['geo.tool.route'] }));
    act(() => {
      fake.maps[0].emit('click', { lngLat: { lat: 0, lng: 0 } });
      fake.maps[0].emit('click', { lngLat: { lat: 0, lng: 1 } });
    });
    fireEvent.click(screen.getByRole('button', { name: enGeo['geo.finish'] }));
    expect(await screen.findByText(enGeo['geo.routeFallback'].replace('{why}', enGeo['geo.err.no_route']))).toBeTruthy();
    expect(screen.getByText(enGeo['geo.straightLine'])).toBeTruthy();
    expect(onStateChange.mock.calls.at(-1)?.[0].routes[0].mode).toBe('straight');
  });

  it('formats travel times', () => {
    expect(formatDuration(42, 'en')).toBe('42 s');
    expect(formatDuration(12 * 60, 'en')).toBe('12 min');
    expect(formatDuration(2 * 3600 + 5 * 60, 'en')).toBe('2 h 5 min');
    expect(formatDuration(3600, 'en')).toBe('1 h');
    expect(formatDuration(-1)).toBe('');
  });

  it('draw an area and add a marker by clicking', async () => {
    setup();
    await waitFor(() => expect(fake.maps).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: enGeo['geo.tool.area'] }));
    act(() => {
      for (const p of [{ lat: 0, lng: 0 }, { lat: 0, lng: 0.01 }, { lat: 0.01, lng: 0.01 }]) fake.maps[0].emit('click', { lngLat: p });
    });
    fireEvent.click(screen.getByRole('button', { name: enGeo['geo.finish'] }));
    expect(await screen.findByText('Area 1')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: enGeo['geo.tool.marker'] }));
    act(() => fake.maps[0].emit('click', { lngLat: { lat: 5, lng: 6 } }));
    expect(await screen.findByRole('button', { name: 'Marker 1' })).toBeTruthy();
  });

  it('current location: asked each time, read once only after Allow', async () => {
    const getCurrentPosition = vi.fn((ok: PositionCallback) => ok({ coords: { latitude: 23.75, longitude: 90.39 } } as GeolocationPosition));
    setup({}, { geolocation: { getCurrentPosition } });
    await waitFor(() => expect(fake.maps).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: enGeo['geo.myLocation'] }));
    const ask = screen.getByRole('alertdialog');
    expect(getCurrentPosition).not.toHaveBeenCalled();
    fireEvent.click(within(ask).getByRole('button', { name: enGeo['geo.notNow'] }));
    expect(getCurrentPosition).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: enGeo['geo.myLocation'] }));
    fireEvent.click(screen.getByRole('button', { name: enGeo['geo.allowOnce'] }));
    expect(getCurrentPosition).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole('button', { name: enGeo['geo.myLocationLabel'] })).toBeTruthy();
    // The next time asks again.
    fireEvent.click(screen.getByRole('button', { name: enGeo['geo.myLocation'] }));
    expect(screen.getByRole('alertdialog')).toBeTruthy();
  });

  it('saved places: save a marker, list, delete', async () => {
    let list = [] as { id: string; workspaceId: string; name: string; lat: number; lng: number; note: string; createdAt: number }[];
    const { invoke } = setup({
      'geo:map-get': { ok: true, map: { workspaceId: WS, provider: '', style: '', center: null, zoom: null, bearing: 0, pitch: 0, layers: { markers: [{ id: 'm1', lat: 1, lng: 2, label: 'Shop' }] }, updatedAt: 1 } },
      'geo:location-save': (a: { name: string; lat: number; lng: number }) => { list = [{ id: 'l_0000000000000001', workspaceId: WS, note: '', createdAt: 1, ...a }]; return { ok: true, location: list[0] }; },
      'geo:locations': () => ({ ok: true, locations: list }),
      'geo:location-delete': () => { list = []; return { ok: true, id: 'l_0000000000000001' }; },
    });
    fireEvent.click(await screen.findByRole('button', { name: enGeo['geo.savePlace'] }));
    expect(await screen.findByRole('button', { name: `${enGeo['geo.delete']} Shop` })).toBeTruthy();
    expect(calls(invoke, 'geo:location-save')[0]).toMatchObject({ workspaceId: WS, name: 'Shop', lat: 1, lng: 2 });
    fireEvent.click(screen.getByRole('button', { name: `${enGeo['geo.delete']} Shop` }));
    await waitFor(() => expect(screen.queryByRole('button', { name: `${enGeo['geo.delete']} Shop` })).toBeNull());
  });

  it('without a workspace: starts from the given state and saves nothing to main', async () => {
    const { invoke } = setup({}, { workspaceId: null, initialState: { center: { lat: 10, lng: 20 }, zoom: 5 } });
    await waitFor(() => expect(fake.maps).toHaveLength(1));
    expect(fake.maps[0].options.center).toEqual([20, 10]);
    expect(calls(invoke, 'geo:map-get')).toHaveLength(0);
  });
});

// ── Settings → Map provider ────────────────────────────────────────────────

describe('Phase H: Jarvis never silently overwrites an unsaved user edit', () => {
  const mk = (markers: { id: string; label: string; lat?: number }[], center = { lat: 1, lng: 1 }, zoom = 5) =>
    restoreGeoMap({ center, zoom, layers: { markers: markers.map((m) => ({ lat: m.lat ?? 1, lng: 1, ...m })) } });

  it('mergeGeoMap: user adds, removes and edits stay; Jarvis adds and removes stay; the view is the mover\'s', () => {
    const base = mk([{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }, { id: 'c', label: 'C' }]);
    // The user: added u, removed b, renamed a, moved the view.
    const local = mk([{ id: 'a', label: 'A (mine)' }, { id: 'c', label: 'C' }, { id: 'u', label: 'U' }], { lat: 2, lng: 2 }, 9);
    // Jarvis: added j, removed c, renamed a too.
    const remote = mk([{ id: 'a', label: 'A (jarvis)' }, { id: 'b', label: 'B' }, { id: 'j', label: 'J' }]);
    const m = mergeGeoMap(base, local, remote);
    expect(m.markers.map((x) => `${x.id}:${x.label}`)).toEqual(['a:A (mine)', 'j:J', 'u:U']);
    expect(m.center).toEqual({ lat: 2, lng: 2 });
    expect(m.zoom).toBe(9);
    // The user did not move the view: Jarvis's view wins.
    const still = mergeGeoMap(base, mk([{ id: 'a', label: 'A' }]), mk([{ id: 'a', label: 'A' }], { lat: 7, lng: 7 }, 12));
    expect(still.center).toEqual({ lat: 7, lng: 7 });
    expect(still.zoom).toBe(12);
  });

  it('a save refused as a conflict is merged with the current map and saved again from it', async () => {
    const row = (updatedAt: number, markers: { id: string; label: string }[]) => ({ workspaceId: WS, provider: 'maptiler', style: 'streets-v2', center: { lat: 1, lng: 1 }, zoom: 5, bearing: 0, pitch: 0, layers: { markers: markers.map((m) => ({ lat: 1, lng: 1, ...m })) }, updatedAt });
    const saves: { baseUpdatedAt?: number; layers: { markers: { id: string }[] } }[] = [];
    setup({
      'geo:map-get': { ok: true, map: row(10, []) },
      'geo:map-save': (a: unknown) => {
        const args = a as { baseUpdatedAt?: number; layers: { markers: { id: string; label: string }[] } };
        saves.push(args);
        // Jarvis wrote the row (time 20) after the panel loaded it (time 10).
        if (args.baseUpdatedAt === 10) return { ok: false, code: 'conflict', map: row(20, [{ id: 'j1', label: 'From Jarvis' }]) };
        return { ok: true, map: { ...row(30, []), layers: args.layers } };
      },
    });
    await waitFor(() => expect(fake.maps).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: enGeo['geo.tool.marker'] }));
    act(() => fake.maps[0].emit('click', { lngLat: { lat: 5, lng: 6 } }));
    expect(await screen.findByText(enGeo['geo.merged'])).toBeTruthy();
    await waitFor(() => expect(saves.length).toBeGreaterThanOrEqual(2));
    expect(saves[0].baseUpdatedAt).toBe(10);
    const last = saves.at(-1)!;
    expect(last.baseUpdatedAt).toBe(20);
    expect(last.layers.markers.map((m) => m.id)).toContain('j1');
    expect(last.layers.markers).toHaveLength(2);
    expect(await screen.findByRole('button', { name: 'From Jarvis' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Marker 1' })).toBeTruthy();
  });

  it('a save that fails (not a conflict) says so instead of staying silent', async () => {
    setup({ 'geo:map-save': { ok: false, code: 'locked' } });
    await waitFor(() => expect(fake.maps).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: enGeo['geo.tool.marker'] }));
    act(() => fake.maps[0].emit('click', { lngLat: { lat: 5, lng: 6 } }));
    expect(await screen.findByText(enGeo['geo.saveFailed'])).toBeTruthy();
  });

  it("Jarvis's change arriving while the user's edit waits to be saved keeps both", async () => {
    let current: unknown = { workspaceId: WS, provider: 'maptiler', style: 'streets-v2', center: { lat: 1, lng: 1 }, zoom: 5, bearing: 0, pitch: 0, layers: { markers: [] }, updatedAt: 10 };
    const saves: { baseUpdatedAt?: number; layers: { markers: { id: string }[] } }[] = [];
    const { emit } = setup({
      'geo:map-get': () => ({ ok: true, map: current }),
      'geo:map-save': (a: unknown) => { const args = a as { baseUpdatedAt?: number; layers: { markers: { id: string }[] } }; saves.push(args); return { ok: true, map: { ...(current as object), layers: args.layers, updatedAt: 40 } }; },
    }, { saveDelayMs: 60_000 });
    await waitFor(() => expect(fake.maps).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: enGeo['geo.tool.marker'] }));
    act(() => fake.maps[0].emit('click', { lngLat: { lat: 5, lng: 6 } }));
    expect(await screen.findByRole('button', { name: 'Marker 1' })).toBeTruthy();
    current = { ...(current as object), layers: { markers: [{ id: 'j1', lat: 2, lng: 2, label: 'From Jarvis' }] }, updatedAt: 20 };
    emit('workspaces:event', { type: 'map-saved', revision: 9, at: 1, workspaceId: WS, origin: 'jarvis' });
    expect(await screen.findByRole('button', { name: 'From Jarvis' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Marker 1' })).toBeTruthy();
    expect(screen.getByText(enGeo['geo.merged'])).toBeTruthy();
    // Two map panels share one map: the note must not blame the assistant by a fixed name.
    expect(enGeo['geo.merged']).not.toMatch(/Jarvis/);
    expect(saves).toHaveLength(0); // still waiting; the merge is what will be saved, from the new row
  });
});

describe('MapProviderSection', () => {
  it('its status line does not send the person to the section they are already in', async () => {
    const b = fakeBridge({ 'geo:status': status({ configured: false, reason: 'no_provider', provider: '', hasKey: false, styles: [], attribution: '' }) });
    render(<MapProviderSection ipc={createIpcClient(b.bridge)} />);
    expect(await screen.findByText(enGeo['geo.set.reason.no_provider'])).toBeTruthy();
    expect(document.body.textContent).not.toContain(enGeo['geo.reason.no_provider']);
    expect(enGeo['geo.set.reason.no_provider']).not.toMatch(/Settings/);
    expect(enGeo['geo.set.reason.no_key']).not.toMatch(/Settings/);
  });

  it('chooses MapTiler, sends the key once, never shows it back', async () => {
    let st = status({ configured: false, reason: 'no_provider', provider: '', hasKey: false, styles: [], attribution: '' });
    const b = fakeBridge({
      'geo:status': () => st,
      'geo:set-provider': (a: { provider: string; key?: string }) => { st = status(); return a.key ? st : { ok: false, code: 'bad_key' }; },
      'geo:test': { ok: true, provider: 'maptiler' },
    });
    render(<MapProviderSection ipc={createIpcClient(b.bridge)} />);
    pick(await screen.findByLabelText(enGeo['geo.set.provider']), 'maptiler');
    expect(document.querySelector('select')).toBeNull();
    const keyBox = screen.getByLabelText(enGeo['geo.set.key']) as HTMLInputElement;
    expect(keyBox.type).toBe('password');
    fireEvent.change(keyBox, { target: { value: 'ABCDEFGH12345678' } });
    fireEvent.click(screen.getByRole('button', { name: enGeo['geo.set.save'] }));
    expect(await screen.findByText(enGeo['geo.set.saved'])).toBeTruthy();
    expect(calls(b.invoke, 'geo:set-provider')[0]).toEqual({ provider: 'maptiler', key: 'ABCDEFGH12345678' });
    expect((screen.getByLabelText(enGeo['geo.set.key']) as HTMLInputElement).value).toBe('');
    expect(document.body.textContent).not.toContain('ABCDEFGH12345678');
    fireEvent.click(screen.getByRole('button', { name: enGeo['geo.set.test'] }));
    expect(await screen.findByText(enGeo['geo.set.testOk'])).toBeTruthy();
  });

  it('routing provider: chosen with its own key, sent once, tested, removed', async () => {
    let st = status();
    const b = fakeBridge({
      'geo:status': () => st,
      'geo:set-routing': (a: { provider: string; key?: string }) => {
        st = a.provider === 'none' ? status() : status({ features: { tiles: true, geocode: true, reverse: true, search: true, route: true }, routing: ROUTING });
        return st;
      },
      'geo:test-routing': { ok: true, provider: 'openrouteservice' },
    });
    render(<MapProviderSection ipc={createIpcClient(b.bridge)} />);
    expect(await screen.findByText(enGeo['geo.set.routingOff'])).toBeTruthy();
    expect(document.querySelector('select')).toBeNull();
    pick(screen.getByLabelText(enGeo['geo.set.routingProvider']), 'openrouteservice');
    const keyBox = screen.getByLabelText(enGeo['geo.set.routingKey']) as HTMLInputElement;
    expect(keyBox.type).toBe('password');
    fireEvent.change(keyBox, { target: { value: 'PLACEHOLDER-ROUTING-KEY-0001' } });
    fireEvent.click(screen.getByRole('button', { name: `${enGeo['geo.set.save']}: ${enGeo['geo.set.routingTitle']}` }));
    expect(await screen.findByText(enGeo['geo.set.routingReady'].replace('{provider}', 'OpenRouteService'))).toBeTruthy();
    expect(calls(b.invoke, 'geo:set-routing')[0]).toEqual({ provider: 'openrouteservice', key: 'PLACEHOLDER-ROUTING-KEY-0001' });
    expect(calls(b.invoke, 'geo:set-provider')).toHaveLength(0);
    expect(document.body.textContent).not.toContain('PLACEHOLDER-ROUTING-KEY-0001');
    fireEvent.click(screen.getByRole('button', { name: `${enGeo['geo.set.test']}: ${enGeo['geo.set.routingTitle']}` }));
    expect(await screen.findByText(enGeo['geo.set.testOk'])).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: enGeo['geo.set.routingRemove'] }));
    expect(await screen.findByText(enGeo['geo.set.routingRemoved'])).toBeTruthy();
    expect(calls(b.invoke, 'geo:set-routing')[1]).toEqual({ provider: 'none' });
  });

  it('Local-only mode and missing key are said plainly', async () => {
    const b = fakeBridge({ 'geo:status': status({ configured: false, reason: 'local_only', localOnly: true }) });
    render(<MapProviderSection ipc={createIpcClient(b.bridge)} />);
    expect(await screen.findByText(enGeo['geo.set.localOnly'])).toBeTruthy();
    expect(screen.getByText(enGeo['geo.reason.local_only'])).toBeTruthy();
  });

  it('Bangla has every map string', () => {
    expect(Object.keys(bnGeo).sort()).toEqual(Object.keys(enGeo).sort());
    for (const v of Object.values(bnGeo)) expect(v.trim()).not.toBe('');
  });
});
