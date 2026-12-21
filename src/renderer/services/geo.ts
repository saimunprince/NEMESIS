/**
 * Geographic map (electron/services/geo/*, electron/main/ipc/geo-handlers.js). The provider and its
 * key live in the main process: this page never sees the key. Styles and tiles come over
 * jarvis-tiles://, everything else over the geo:* channels below. Provider text (place names) is
 * untrusted outside text: show it as text, never as HTML.
 */
import type { IpcClient } from './ipc';

export type GeoReason = '' | 'no_provider' | 'no_key' | 'local_only';
export type GeoFeatures = { tiles: boolean; geocode: boolean; reverse: boolean; search: boolean; route: boolean };

export interface GeoStatus {
  ok: true;
  locked: boolean;
  secure: boolean;
  configured: boolean;
  reason: GeoReason;
  localOnly: boolean;
  provider: string;
  hasKey: boolean;
  providers: { id: string; name: string; needsKey: boolean; features: GeoFeatures; termsUrl: string }[];
  features: GeoFeatures;
  styles: { id: string; label: string; url: string }[];
  attribution: string;
  /** Road routing: a second provider with its own key (MapTiler has none). */
  routing: GeoRouting;
}

export interface GeoRouting {
  provider: string;
  hasKey: boolean;
  configured: boolean;
  reason: GeoReason;
  attribution: string;
  modes: RouteMode[];
  providers: { id: string; name: string; needsKey: boolean; termsUrl: string; modes: RouteMode[] }[];
}

/** One road route from the routing provider: points are [lat, lng], at most 500. */
export interface GeoRoute { distanceM: number; durationS: number; points: [number, number][]; bbox?: [number, number, number, number]; legs: number; mode: RouteMode }
export type GeoRouteAnswer = { ok: true; provider: string; attribution: string; untrusted: true; cached?: boolean; results: GeoRoute[] } | GeoFail;

export interface GeoPlace {
  id: string;
  name: string;
  label: string;
  lat: number;
  lng: number;
  kind: string;
  bbox?: [number, number, number, number];
}

export type GeoFail = { ok: false; code: string; reason?: GeoReason; message?: string; field?: string; /** code 'conflict' (geo:map-save): the map as it is now */ map?: GeoMapRow | null };
export type GeoAnswer = { ok: true; provider: string; attribution: string; untrusted: true; cached?: boolean; results: GeoPlace[] } | GeoFail;
export type GeoEvent = { type: 'changed' };

export interface GeoMapRow {
  workspaceId: string;
  provider: string;
  style: string;
  center: { lat: number; lng: number } | null;
  zoom: number | null;
  bearing: number;
  pitch: number;
  layers: Record<string, unknown>;
  updatedAt: number;
}
export interface SavedLocation { id: string; workspaceId: string | null; name: string; lat: number; lng: number; note: string; createdAt: number }
export interface SavedRoute { id: string; workspaceId: string | null; name: string; points: [number, number][]; mode: string; distanceM: number | null; createdAt: number }
export type RouteMode = '' | 'straight' | 'driving' | 'walking' | 'cycling';
export type GeoMapSave = { workspaceId: string; provider?: string; style?: string; center?: { lat: number; lng: number } | null; zoom?: number; bearing?: number; pitch?: number; layers?: Record<string, unknown>; baseUpdatedAt?: number };
type Ok<T> = ({ ok: true; revision?: number } & T) | GeoFail;

export const geoStatus = (ipc: IpcClient) => ipc.invoke('geo:status');
export const setGeoProvider = (ipc: IpcClient, provider: string, key?: string) => ipc.invoke('geo:set-provider', key ? { provider, key } : { provider });
export const forgetGeo = (ipc: IpcClient) => ipc.invoke('geo:forget');
export const testGeo = (ipc: IpcClient) => ipc.invoke('geo:test');
export const setGeoRouting = (ipc: IpcClient, provider: string, key?: string) => ipc.invoke('geo:set-routing', key ? { provider, key } : { provider });
export const testGeoRouting = (ipc: IpcClient) => ipc.invoke('geo:test-routing');
export const geoSearch = (ipc: IpcClient, args: { query: string; near?: { lat: number; lng: number }; limit?: number; language?: string }) => ipc.invoke('geo:search', args);
export const geoGeocode = (ipc: IpcClient, args: { query: string; limit?: number; language?: string }) => ipc.invoke('geo:geocode', args);
export const geoReverse = (ipc: IpcClient, args: { lat: number; lng: number; language?: string }) => ipc.invoke('geo:reverse', args);
export const geoRoute = (ipc: IpcClient, args: { points: [number, number][]; mode?: RouteMode }) => ipc.invoke('geo:route', args);
export const mapGet = (ipc: IpcClient, workspaceId: string) => ipc.invoke('geo:map-get', { workspaceId });
export const mapSave = (ipc: IpcClient, args: GeoMapSave) => ipc.invoke('geo:map-save', args);
export const listLocations = (ipc: IpcClient, workspaceId?: string) => ipc.invoke('geo:locations', workspaceId ? { workspaceId } : {});
export const saveLocation = (ipc: IpcClient, args: { workspaceId?: string; name: string; lat: number; lng: number; note?: string }) => ipc.invoke('geo:location-save', args);
export const deleteLocation = (ipc: IpcClient, id: string) => ipc.invoke('geo:location-delete', { id });
export const listRoutes = (ipc: IpcClient, workspaceId?: string) => ipc.invoke('geo:routes', workspaceId ? { workspaceId } : {});
export const saveRoute = (ipc: IpcClient, args: { workspaceId?: string; name: string; points: [number, number][]; mode?: RouteMode; distanceM?: number }) => ipc.invoke('geo:route-save', args);
export const deleteRoute = (ipc: IpcClient, id: string) => ipc.invoke('geo:route-delete', { id });
export const onGeoEvent = (ipc: IpcClient, fn: (e: GeoEvent) => void) => ipc.on('geo:event', fn);

/** The IPC table's rows for these channels (types/ipc.ts spreads them in). */
export interface GeoInvokeMap {
  'geo:status': [undefined, GeoStatus | GeoFail];
  'geo:set-provider': [{ provider: string; key?: string }, GeoStatus | GeoFail];
  'geo:forget': [undefined, GeoStatus | GeoFail];
  'geo:test': [undefined, { ok: true; provider: string } | GeoFail];
  'geo:set-routing': [{ provider: string; key?: string }, GeoStatus | GeoFail];
  'geo:test-routing': [undefined, { ok: true; provider: string } | GeoFail];
  'geo:geocode': [{ query: string; limit?: number; language?: string; proximity?: { lat: number; lng: number } }, GeoAnswer];
  'geo:reverse': [{ lat: number; lng: number; language?: string }, GeoAnswer];
  'geo:search': [{ query: string; near?: { lat: number; lng: number }; bbox?: [number, number, number, number]; limit?: number; language?: string }, GeoAnswer];
  'geo:route': [{ points: [number, number][]; mode?: RouteMode }, GeoRouteAnswer];
  'geo:map-get': [{ workspaceId: string }, Ok<{ map: GeoMapRow | null }>];
  'geo:map-save': [GeoMapSave, Ok<{ map: GeoMapRow }>];
  'geo:locations': [{ workspaceId?: string }, Ok<{ locations: SavedLocation[] }>];
  'geo:location-save': [{ workspaceId?: string; name: string; lat: number; lng: number; note?: string }, Ok<{ location: SavedLocation }>];
  'geo:location-delete': [{ id: string }, Ok<{ id: string }>];
  'geo:routes': [{ workspaceId?: string }, Ok<{ routes: SavedRoute[] }>];
  'geo:route-save': [{ workspaceId?: string; name: string; points: [number, number][]; mode?: RouteMode; distanceM?: number }, Ok<{ route: SavedRoute }>];
  'geo:route-delete': [{ id: string }, Ok<{ id: string }>];
}
