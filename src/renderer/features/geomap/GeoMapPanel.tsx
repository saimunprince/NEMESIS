import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import {
  deleteLocation, deleteRoute, geoReverse, geoRoute, geoSearch, geoStatus, listLocations, listRoutes, mapGet, mapSave, onGeoEvent, saveLocation, saveRoute,
  type GeoFail, type GeoPlace, type GeoStatus, type SavedLocation, type SavedRoute,
} from '../../services/geo';
import { dateLocale, t, type MessageKey } from '../../i18n';
import { formatArea, formatDistance, formatDuration, pathLength, ringArea, type LatLng } from './distance';
import { createMapView, type MapView } from './mapView';
import { finishWhy, emptyGeoMapState, MAX_AREAS, MAX_MARKERS, MAX_POINTS, MAX_ROUTES, mergeGeoMap, pushHistory, restoreGeoMap, serializeGeoMap, stateFromRow, type GeoMapState } from './state';
import { Select } from '../../components/Select';
import './geomap.css';

export type GeoTool = 'pan' | 'marker' | 'area' | 'route';
type RoadMode = 'driving' | 'walking' | 'cycling';
const ROAD_MODES: readonly RoadMode[] = ['driving', 'walking', 'cycling'];
const isRoadMode = (m: unknown): m is RoadMode => typeof m === 'string' && (ROAD_MODES as readonly string[]).includes(m);

export interface GeoMapPanelProps {
  ipc: IpcClient;
  /** When given, the map is read from and saved to this workspace (geo:map-get / geo:map-save). */
  workspaceId?: string | null;
  /** A state to start from when there is no workspace (e.g. the hub's panel state); restoreGeoMap checks it. */
  initialState?: unknown;
  /** Every change of the map's state (after it was loaded), e.g. for the hub to keep as panel state. */
  onStateChange?: (state: GeoMapState) => void;
  /** "Open Settings" in the not-configured state. Without it the button is not shown. */
  onOpenSettings?: () => void;
  /** Tests: the geolocation API (default navigator.geolocation). null: this PC cannot tell. */
  geolocation?: Pick<Geolocation, 'getCurrentPosition'> | null;
  /** Wait after the last change before saving (ms). */
  saveDelayMs?: number;
}

const errText = (res: GeoFail): string => {
  if (res.code === 'not_configured' && res.reason) return t(`geo.reason.${res.reason}` as MessageKey);
  const key = `geo.err.${res.code}` as MessageKey;
  const s = t(key);
  return s === key ? t('geo.err.failed') : s;
};
/** The base an edit starts from: the row's state and its updatedAt (0 = no row), or none when the row has no time. */
const baseOf = (state: GeoMapState, row: { updatedAt?: unknown } | null | undefined) => {
  if (!row) return { state, updatedAt: 0 };
  return typeof row.updatedAt === 'number' && Number.isFinite(row.updatedAt) ? { state, updatedAt: row.updatedAt } : null;
};
let seq = 0;
const newId = (prefix: string) => `${prefix}${Date.now().toString(36)}${(seq += 1).toString(36)}`;

/**
 * The geographic map panel (docs/JARVIS_WORKSPACE_PLAN.md Phase E). Standalone: the hub registers
 * it as a panel and passes the workspace id. Without a provider and key, or with Local-only mode
 * on, it shows a "not configured" state (never a blank map). Distances and areas are computed here.
 */
export function GeoMapPanel({ ipc, workspaceId = null, initialState, onStateChange, onOpenSettings, geolocation, saveDelayMs = 800 }: GeoMapPanelProps) {
  const [status, setStatus] = useState<GeoStatus | null>(null);
  const [statusError, setStatusError] = useState('');
  const [state, setState] = useState<GeoMapState | null>(null);
  const [tool, setTool] = useState<GeoTool>('pan');
  const [draft, setDraft] = useState<LatLng[]>([]);
  const [roadMode, setRoadMode] = useState<RoadMode>('driving');
  const [routing, setRouting] = useState(false);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<GeoPlace[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [askLocation, setAskLocation] = useState(false);
  const [places, setPlaces] = useState<SavedLocation[]>([]);
  const [routes, setRoutes] = useState<SavedRoute[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const box = useRef<HTMLDivElement | null>(null);
  const view = useRef<MapView | null>(null);
  const toolRef = useRef<GeoTool>('pan');
  const changed = useRef(false);
  // Phase H, map save conflicts: the row this panel's edits start from (state + its updatedAt; 0 =
  // no row yet), the state now, and whether it has an edit not yet saved. A save carries the base's
  // updatedAt; a row Jarvis changed meanwhile answers 'conflict', and the panel merges and saves again.
  const base = useRef<{ state: GeoMapState; updatedAt: number } | null>(null);
  const current = useRef<GeoMapState | null>(null);
  const dirty = useRef(false);
  current.current = state;
  toolRef.current = tool;
  const locale = dateLocale();
  // Place names in the app's language: left out, the provider answers in local script (Bangla names under an English UI).
  const placeLang = locale?.startsWith('bn') ? 'bn' : 'en';

  // ── status (provider, key, Local-only) ───────────────────────────────────
  const loadStatus = useCallback(async () => {
    const res = await geoStatus(ipc);
    if (res.ok) { setStatus(res); setStatusError(''); } else setStatusError(errText(res));
  }, [ipc]);
  useEffect(() => {
    void loadStatus();
    return onGeoEvent(ipc, (e) => { if (e.type === 'changed') void loadStatus(); });
  }, [ipc, loadStatus]);

  // ── the saved state of this workspace ────────────────────────────────────
  useEffect(() => {
    let live = true;
    changed.current = false;
    dirty.current = false;
    base.current = null;
    (async () => {
      if (workspaceId) {
        const res = await mapGet(ipc, workspaceId);
        if (!live) return;
        const loaded = res.ok ? (res.map ? stateFromRow(res.map) : restoreGeoMap(initialState ?? {})) : restoreGeoMap(initialState ?? {});
        // A failed read has no base: the panel then saves without one (as before Phase H).
        base.current = res.ok ? baseOf(loaded, res.map) : null;
        setState(loaded);
      } else setState(initialState === undefined ? emptyGeoMapState() : restoreGeoMap(initialState));
    })();
    return () => { live = false; };
    // initialState is read once per workspace on purpose.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ipc, workspaceId]);

  // Jarvis's map_* tools (Phase F) write this workspace's map in main; an open panel loads it again.
  useEffect(() => {
    if (!workspaceId || typeof ipc.on !== 'function') return undefined;
    const off = ipc.on('workspaces:event', (e) => {
      if (!e || e.type !== 'map-saved' || e.origin !== 'jarvis' || e.workspaceId !== workspaceId) return;
      void (async () => {
        const res = await mapGet(ipc, workspaceId);
        if (!res.ok || !res.map) return;
        const remote = stateFromRow(res.map);
        const mine = current.current;
        if (dirty.current && mine && base.current) {
          // The user has an edit not saved yet: keep it, add Jarvis's change, save the merge.
          const merged = mergeGeoMap(base.current.state, mine, remote);
          base.current = baseOf(remote, res.map);
          changed.current = true;
          setState(merged);
          setNote(t('geo.merged'));
          return;
        }
        changed.current = false;
        base.current = baseOf(remote, res.map);
        setState(remote);
        view.current?.flyTo(remote.center, remote.zoom);
      })();
    });
    return () => { try { off?.(); } catch { /* gone */ } };
  }, [ipc, workspaceId]);

  const loadSaved = useCallback(async () => {
    const [l, r] = await Promise.all([listLocations(ipc, workspaceId || undefined), listRoutes(ipc, workspaceId || undefined)]);
    if (l.ok) setPlaces(l.locations);
    if (r.ok) setRoutes(r.routes);
  }, [ipc, workspaceId]);
  useEffect(() => { void loadSaved(); }, [loadSaved]);

  const update = useCallback((fn: (s: GeoMapState) => GeoMapState) => {
    changed.current = true;
    dirty.current = true;
    setState((s) => (s ? fn(s) : s));
  }, []);

  // Save after the last change (and tell the hub). Never over a newer row: see `base`.
  useEffect(() => {
    if (!state || !changed.current) return;
    onStateChange?.(state);
    if (!workspaceId) return;
    dirty.current = true;
    const timer = setTimeout(() => {
      void (async () => {
        const from = base.current;
        const res = await mapSave(ipc, { workspaceId, ...serializeGeoMap(state), ...(from ? { baseUpdatedAt: from.updatedAt } : {}) });
        if (res.ok) {
          base.current = res.map ? baseOf(state, res.map) : null;
          if (current.current === state) dirty.current = false;
          return;
        }
        const theirs = res.map;
        if (res.code === 'conflict' && from && theirs) {
          // Jarvis changed the map after this edit started: merge both and save the merge.
          const remote = stateFromRow(theirs);
          base.current = baseOf(remote, theirs);
          changed.current = true;
          setState(mergeGeoMap(from.state, current.current ?? state, remote));
          setNote(t('geo.merged'));
          return;
        }
        // Any other refusal (locked, signed out, a disk error): said, not dropped in silence.
        setNote(t('geo.saveFailed'));
      })();
    }, saveDelayMs);
    return () => clearTimeout(timer);
  }, [state, workspaceId, ipc, saveDelayMs, onStateChange]);

  const configured = Boolean(status?.configured && !status.locked);
  const styleUrl = useMemo(() => {
    if (!status || !state) return '';
    return (status.styles.find((s) => s.id === state.style) || status.styles[0])?.url || '';
  }, [status, state?.style]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── the map itself ───────────────────────────────────────────────────────
  const ready = configured && Boolean(state) && Boolean(styleUrl);
  useEffect(() => {
    if (!ready || !box.current || !state || view.current) return undefined;
    let v: MapView;
    try {
      v = createMapView(box.current, { styleUrl, center: state.center, zoom: state.zoom, bearing: state.bearing, pitch: state.pitch, attribution: status?.attribution || '', language: placeLang });
    } catch {
      setNote(t('geo.mapError'));
      return undefined;
    }
    view.current = v;
    v.onMoveEnd((mv) => update((s) => ({ ...s, center: mv.center, zoom: mv.zoom, bearing: mv.bearing, pitch: mv.pitch })));
    v.onError(() => setNote(t('geo.mapError')));
    v.onClick((p) => {
      const kind = toolRef.current;
      if (kind === 'marker') {
        update((s) => (s.markers.length >= MAX_MARKERS ? s : { ...s, markers: [...s.markers, { id: newId('m'), lat: p.lat, lng: p.lng, label: t('geo.markerLabel', { n: s.markers.length + 1 }) }] }));
      } else if (kind === 'area' || kind === 'route') {
        setDraft((d) => (d.length >= MAX_POINTS ? d : [...d, p]));
      }
    });
    return () => { v.destroy(); view.current = null; };
  }, [ready]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { if (view.current && styleUrl) view.current.setStyle(styleUrl); }, [styleUrl]);
  // Map labels in the interface language (the view sets them again after every style change).
  useEffect(() => { view.current?.setLanguage(placeLang); }, [placeLang, ready]);
  useEffect(() => { if (view.current && state) view.current.setMarkers(state.markers); }, [state?.markers, ready]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (view.current && state) view.current.setShapes({ areas: state.areas, routes: state.routes, draft, draftKind: tool === 'area' ? 'area' : tool === 'route' ? 'route' : null });
  }, [state?.areas, state?.routes, draft, tool, ready]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── actions ──────────────────────────────────────────────────────────────
  const goTo = (p: { lat: number; lng: number; bbox?: [number, number, number, number] }, zoom = 14) => {
    if (!view.current) return;
    if (p.bbox) view.current.fitBounds(p.bbox); else view.current.flyTo({ lat: p.lat, lng: p.lng }, zoom);
  };

  const search = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const q = query.trim();
    if (!q || !state) return;
    setBusy(true);
    setNote('');
    const res = await geoSearch(ipc, { query: q, near: state.center, language: placeLang });
    setBusy(false);
    if (!res.ok) { setResults(null); setNote(errText(res)); return; }
    setResults(res.results);
    const first = res.results[0];
    update((s) => ({ ...s, history: pushHistory(s.history, { query: q, at: Date.now(), ...(first ? { lat: first.lat, lng: first.lng, label: first.label } : {}) }) }));
  };

  const pick = (p: GeoPlace) => {
    update((s) => (s.markers.length >= MAX_MARKERS ? s : { ...s, markers: [...s.markers, { id: newId('m'), lat: p.lat, lng: p.lng, label: p.name || p.label }] }));
    goTo(p);
    setResults(null);
  };

  const addStraight = (pts: LatLng[]) => {
    update((s) => (s.routes.length >= MAX_ROUTES ? s : { ...s, routes: [...s.routes, { id: newId('r'), label: t('geo.routeLabel', { n: s.routes.length + 1 }), points: pts, mode: 'straight', distanceM: pathLength(pts) }] }));
  };

  /**
   * A drawn route: with a routing provider, the road route between the stops (its line, distance
   * and travel time from the provider, through main); without one, or when it finds none, a
   * straight line computed here, and the panel says which it is.
   */
  const finishRoute = async (stops: LatLng[]) => {
    if (!status?.features.route) {
      // No routing provider or key: say so and where to add one, not only a silent straight line.
      addStraight(stops);
      setNote(t('geo.noRoutingDrawn'));
      return;
    }
    if (stops.length > 25) { addStraight(stops); return; }
    setRouting(true);
    setNote(t('geo.routing'));
    const res = await geoRoute(ipc, { points: stops.map((p) => [p.lat, p.lng] as [number, number]), mode: roadMode });
    setRouting(false);
    const road = res.ok ? res.results[0] : undefined;
    if (!road || road.points.length < 2) {
      addStraight(stops);
      setNote(t('geo.routeFallback', { why: res.ok ? t('geo.err.no_route') : errText(res) }));
      return;
    }
    const pts = road.points.slice(0, MAX_POINTS).map(([lat, lng]) => ({ lat, lng }));
    const mode = isRoadMode(road.mode) ? road.mode : roadMode;
    update((s) => (s.routes.length >= MAX_ROUTES ? s : {
      ...s,
      routes: [...s.routes, { id: newId('r'), label: t('geo.routeLabel', { n: s.routes.length + 1 }), points: pts, mode, distanceM: Math.max(road.distanceM, pathLength(pts)), durationS: road.durationS }],
    }));
    setNote('');
    if (road.bbox) view.current?.fitBounds(road.bbox);
  };

  const finish = () => {
    if (tool === 'area' && draft.length >= 3) {
      update((s) => (s.areas.length >= MAX_AREAS ? s : { ...s, areas: [...s.areas, { id: newId('a'), label: t('geo.areaLabel', { n: s.areas.length + 1 }), points: draft, areaM2: ringArea(draft) }] }));
    } else if (tool === 'route' && draft.length >= 2) {
      void finishRoute(draft);
    }
    setDraft([]);
    setTool('pan');
  };

  const chooseTool = (next: GeoTool) => { setDraft([]); setTool(next); };

  const locate = () => {
    setAskLocation(false);
    const geo = geolocation === undefined ? (typeof navigator !== 'undefined' ? navigator.geolocation : null) : geolocation;
    if (!geo) { setNote(t('geo.locationUnavailable')); return; }
    // One reading, only now that the user allowed it; nothing keeps watching.
    geo.getCurrentPosition(
      (pos) => {
        const p = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        update((s) => ({ ...s, markers: [...s.markers.filter((m) => m.id !== 'me'), { id: 'me', ...p, label: t('geo.myLocationLabel') }] }));
        goTo(p, 15);
      },
      () => setNote(t('geo.locationFailed')),
      { enableHighAccuracy: false, timeout: 15000, maximumAge: 60000 },
    );
  };

  const savePlace = async (m: { lat: number; lng: number; label: string }) => {
    const res = await saveLocation(ipc, { ...(workspaceId ? { workspaceId } : {}), name: m.label.slice(0, 120) || t('geo.markerLabel', { n: 1 }), lat: m.lat, lng: m.lng });
    setNote(res.ok ? t('geo.savedOk') : errText(res));
    if (res.ok) void loadSaved();
  };
  const saveRouteLine = async (r: GeoMapState['routes'][number]) => {
    const res = await saveRoute(ipc, { ...(workspaceId ? { workspaceId } : {}), name: r.label.slice(0, 120) || t('geo.routeLabel', { n: 1 }), points: r.points.map((p) => [p.lat, p.lng] as [number, number]), mode: r.mode, distanceM: Math.round(r.distanceM) });
    setNote(res.ok ? t('geo.savedOk') : errText(res));
    if (res.ok) void loadSaved();
  };
  const nameMarker = async (id: string) => {
    const m = state?.markers.find((x) => x.id === id);
    if (!m || !status?.features.reverse) return;
    const res = await geoReverse(ipc, { lat: m.lat, lng: m.lng, language: placeLang });
    if (res.ok && res.results[0]) update((s) => ({ ...s, markers: s.markers.map((x) => (x.id === id ? { ...x, note: res.results[0].label } : x)) }));
    else if (!res.ok) setNote(errText(res));
  };

  // ── what is shown ────────────────────────────────────────────────────────
  if (statusError && !status) return <div className="nx-geo nx-geo-empty" role="alert">{statusError}</div>;
  if (!status || !state) return <div className="nx-geo nx-geo-empty" role="status">{t('geo.loading')}</div>;
  if (status.locked) return <div className="nx-geo nx-geo-empty" role="status">{t('geo.locked')}</div>;
  if (!status.configured) {
    return (
      <div className="nx-geo nx-geo-empty" data-reason={status.reason} role="status">
        <h3 className="nx-geo-title">{t('geo.notConfiguredTitle')}</h3>
        <p>{t(`geo.reason.${status.reason || 'no_provider'}` as MessageKey)}</p>
        {onOpenSettings && <button type="button" className="nx-btn" onClick={onOpenSettings}>{t('geo.openSettings')}</button>}
      </div>
    );
  }

  const draftLen = tool === 'route' ? pathLength(draft) : 0;
  const draftArea = tool === 'area' ? ringArea(draft) : 0;
  const providerName = status.providers.find((p) => p.id === status.provider)?.name || status.provider;

  return (
    <div className="nx-geo" data-tool={tool}>
      <div className="nx-geo-bar">
        <form className="nx-geo-search" role="search" onSubmit={search}>
          <input aria-label={t('geo.search')} placeholder={t('geo.searchPlaceholder')} value={query} maxLength={200} onChange={(e) => setQuery(e.target.value)} />
          <button type="submit" className="nx-btn" disabled={busy || !query.trim()}>{busy ? t('geo.searching') : t('geo.searchGo')}</button>
        </form>
        <label className="nx-geo-style">
          <span className="nx-micro">{t('geo.style')}</span>
          <Select value={state.style || status.styles[0]?.id || ''} onChange={(v) => update((s) => ({ ...s, style: v, provider: status.provider }))} options={status.styles.map((s) => ({ value: s.id, label: s.label }))} />
        </label>
        <div className="nx-geo-tools" role="toolbar" aria-label={t('geo.tools')}>
          {(['pan', 'marker', 'area', 'route'] as const).map((k) => (
            <button key={k} type="button" className="nx-btn" aria-pressed={tool === k} onClick={() => chooseTool(k)}>{t(`geo.tool.${k}`)}</button>
          ))}
          <button type="button" className="nx-btn" onClick={() => setAskLocation(true)}>{t('geo.myLocation')}</button>
        </div>
      </div>

      {askLocation && (
        <div className="nx-geo-ask" role="alertdialog" aria-label={t('geo.myLocation')} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setAskLocation(false); } }}>
          <p>{t('geo.locationAsk')}</p>
          <button type="button" className="nx-btn" onClick={locate}>{t('geo.allowOnce')}</button>
          <button type="button" className="nx-btn" autoFocus onClick={() => setAskLocation(false)}>{t('geo.notNow')}</button>
        </div>
      )}

      {tool !== 'pan' && (
        <div className="nx-geo-hint" role="status">
          <span>{t(`geo.hint.${tool}`)}</span>
          {tool === 'route' && status.features.route && (
            <label className="nx-geo-style">
              <span className="nx-micro">{t('geo.routeMode')}</span>
              <Select value={roadMode} onChange={(v) => { if (isRoadMode(v)) setRoadMode(v); }} options={ROAD_MODES.map((m) => ({ value: m, label: t(`geo.mode.${m}`) }))} />
            </label>
          )}
          {tool === 'route' && !status.features.route && <span className="nx-geo-sub"> {t('geo.noRoutingHint')}</span>}
          {tool === 'route' && draft.length >= 2 && <span> {t('geo.distance', { d: formatDistance(draftLen, locale) })}</span>}
          {tool === 'area' && draft.length >= 3 && <span> {t('geo.areaSize', { a: formatArea(draftArea, locale) })}</span>}
          {tool !== 'marker' && <button type="button" className="nx-btn" disabled={routing || (tool === 'area' ? draft.length < 3 : draft.length < 2)} title={finishWhy(tool, draft.length, routing)} onClick={finish}>{t('geo.finish')}</button>}
          <button type="button" className="nx-btn" onClick={() => chooseTool('pan')}>{t('geo.cancel')}</button>
        </div>
      )}

      {results && (
        <div className="nx-geo-results">
          <p className="nx-micro">{t('geo.fromProvider', { provider: providerName })}</p>
          {results.length === 0 ? <p>{t('geo.noResults')}</p> : (
            <ul>{results.map((r) => <li key={`${r.id}-${r.lat}-${r.lng}`}><button type="button" className="nx-geo-link" onClick={() => pick(r)}>{r.label}</button></li>)}</ul>
          )}
        </div>
      )}

      {note && <p className="nx-geo-note" role="status">{note}</p>}

      <div className="nx-geo-body">
        <div className="nx-geo-map" ref={box} data-testid="geomap-canvas" />
        <aside className="nx-geo-side">
          <section>
            <h4 className="nx-micro">{t('geo.markers')}</h4>
            {state.markers.length + state.areas.length + state.routes.length === 0 ? <p className="nx-geo-none">{t('geo.none')}</p> : (
              <ul>
                {state.markers.map((m) => (
                  <li key={m.id} data-selected={selected === m.id}>
                    <button type="button" className="nx-geo-link" onClick={() => { setSelected(m.id); goTo(m); void nameMarker(m.id); }}>{m.label}</button>
                    {m.note && <span className="nx-geo-sub">{m.note}</span>}
                    <button type="button" className="nx-btn" onClick={() => void savePlace(m)}>{t('geo.savePlace')}</button>
                    <button type="button" className="nx-btn" aria-label={`${t('geo.remove')} ${m.label}`} onClick={() => update((s) => ({ ...s, markers: s.markers.filter((x) => x.id !== m.id) }))}>{t('geo.remove')}</button>
                  </li>
                ))}
                {state.areas.map((a) => (
                  <li key={a.id}>
                    <span>{a.label}</span> <span className="nx-geo-sub">{t('geo.areaSize', { a: formatArea(a.areaM2, locale) })}</span>
                    <button type="button" className="nx-btn" aria-label={`${t('geo.remove')} ${a.label}`} onClick={() => update((s) => ({ ...s, areas: s.areas.filter((x) => x.id !== a.id) }))}>{t('geo.remove')}</button>
                  </li>
                ))}
                {state.routes.map((r) => (
                  <li key={r.id}>
                    <span>{r.label}</span> <span className="nx-geo-sub">{t('geo.distance', { d: formatDistance(r.distanceM, locale) })}</span>
                    {r.mode !== 'straight' && r.durationS !== undefined && <span className="nx-geo-sub">{t('geo.duration', { t: formatDuration(r.durationS, locale) })}</span>}
                    {r.mode !== 'straight' && <span className="nx-geo-sub">{t(`geo.mode.${r.mode}`)}</span>}
                    {r.mode === 'straight' && <span className="nx-geo-sub">{t('geo.straightLine')}</span>}
                    <button type="button" className="nx-btn" onClick={() => void saveRouteLine(r)}>{t('geo.saveRoute')}</button>
                    <button type="button" className="nx-btn" aria-label={`${t('geo.remove')} ${r.label}`} onClick={() => update((s) => ({ ...s, routes: s.routes.filter((x) => x.id !== r.id) }))}>{t('geo.remove')}</button>
                  </li>
                ))}
              </ul>
            )}
            {(state.markers.length > 0 || state.areas.length > 0 || state.routes.length > 0) && (
              <button type="button" className="nx-btn" onClick={() => update((s) => ({ ...s, markers: [], areas: [], routes: [] }))}>{t('geo.clear')}</button>
            )}
          </section>
          <section>
            <h4 className="nx-micro">{t('geo.places')}</h4>
            {places.length === 0 ? <p className="nx-geo-none">{t('geo.none')}</p> : (
              <ul>{places.map((p) => (
                <li key={p.id}>
                  <button type="button" className="nx-geo-link" onClick={() => goTo(p, 15)}>{p.name}</button>
                  <button type="button" className="nx-btn" aria-label={`${t('geo.delete')} ${p.name}`} onClick={async () => { const r = await deleteLocation(ipc, p.id); if (r.ok) void loadSaved(); else setNote(errText(r)); }}>{t('geo.delete')}</button>
                </li>
              ))}</ul>
            )}
          </section>
          <section>
            <h4 className="nx-micro">{t('geo.routes')}</h4>
            {routes.length === 0 ? <p className="nx-geo-none">{t('geo.none')}</p> : (
              <ul>{routes.map((r) => (
                <li key={r.id}>
                  <button type="button" className="nx-geo-link" onClick={() => {
                    const pts = r.points.map(([lat, lng]) => ({ lat, lng }));
                    const line = pathLength(pts);
                    const mode = isRoadMode(r.mode) ? r.mode : 'straight';
                    const distanceM = mode !== 'straight' && r.distanceM !== null && r.distanceM >= line * 0.99 ? r.distanceM : line;
                    update((s) => (s.routes.some((x) => x.id === r.id) ? s : { ...s, routes: [...s.routes, { id: r.id, label: r.name, points: pts, mode, distanceM }] }));
                    if (pts[0]) goTo(pts[0], 12);
                  }}>{r.name}</button>
                  {r.distanceM !== null && <span className="nx-geo-sub">{formatDistance(r.distanceM, locale)}</span>}
                  <button type="button" className="nx-btn" aria-label={`${t('geo.delete')} ${r.name}`} onClick={async () => { const x = await deleteRoute(ipc, r.id); if (x.ok) void loadSaved(); else setNote(errText(x)); }}>{t('geo.delete')}</button>
                </li>
              ))}</ul>
            )}
          </section>
          <section>
            <h4 className="nx-micro">{t('geo.history')}</h4>
            {state.history.length === 0 ? <p className="nx-geo-none">{t('geo.none')}</p> : (
              <ul>{state.history.map((h) => (
                <li key={`${h.query}-${h.at}`}>
                  <button type="button" className="nx-geo-link" onClick={() => { setQuery(h.query); if (h.lat !== undefined && h.lng !== undefined) goTo({ lat: h.lat, lng: h.lng }); }}>{h.query}</button>
                </li>
              ))}</ul>
            )}
          </section>
        </aside>
      </div>
      {/* Shown always, also when the map itself failed to draw (the provider's terms ask for it). */}
      <p className="nx-geo-attribution" data-testid="geomap-attribution">
        {t('geo.attribution', { text: status.attribution })}
        {status.routing?.attribution && state.routes.some((r) => r.mode !== 'straight') && <> · {t('geo.routeAttribution', { text: status.routing.attribution })}</>}
      </p>
    </div>
  );
}
