/**
 * Distances and areas on the map, computed here (no provider call): haversine on a sphere of
 * the mean Earth radius (IUGG, 6 371 008.8 m). Good to about 0.5 % anywhere, which is what a
 * "how far is it" answer needs; it is a straight line over the ground, not a road distance.
 */
export const EARTH_RADIUS_M = 6_371_008.8;

export type LatLng = { lat: number; lng: number };

const rad = (d: number) => (d * Math.PI) / 180;

/** Great-circle distance in metres between two points. */
export function haversine(a: LatLng, b: LatLng): number {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Length in metres of a line through the points in order. */
export function pathLength(points: LatLng[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i += 1) total += haversine(points[i - 1], points[i]);
  return total;
}

/**
 * Area in square metres of a closed ring on the sphere (the spherical-excess formula used by
 * common GIS libraries). The ring may be open: the last point joins the first.
 */
export function ringArea(points: LatLng[]): number {
  if (points.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < points.length; i += 1) {
    const p1 = points[i];
    const p2 = points[(i + 1) % points.length];
    sum += rad(p2.lng - p1.lng) * (2 + Math.sin(rad(p1.lat)) + Math.sin(rad(p2.lat)));
  }
  return Math.abs((sum * EARTH_RADIUS_M * EARTH_RADIUS_M) / 2);
}

/** "850 m", "12.4 km", "1,204 km": metres under 1 km, one decimal under 100 km. */
export function formatDistance(m: number, locale?: string): string {
  if (!Number.isFinite(m) || m < 0) return '';
  if (m < 1000) return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(Math.round(m))} m`;
  const km = m / 1000;
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: km < 100 ? 1 : 0 }).format(km)} km`;
}

/** A travel time: "45 s", "12 min", "2 h 5 min" (numbers in the locale's digits). */
export function formatDuration(seconds: number, locale?: string): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '';
  const n = (v: number) => new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(v);
  if (seconds < 60) return `${n(Math.round(seconds))} s`;
  const min = Math.round(seconds / 60);
  if (min < 60) return `${n(min)} min`;
  const h = Math.floor(min / 60);
  const rest = min % 60;
  return rest ? `${n(h)} h ${n(rest)} min` : `${n(h)} h`;
}

/** "3,200 m²", "4.5 km²". */
export function formatArea(m2: number, locale?: string): string {
  if (!Number.isFinite(m2) || m2 < 0) return '';
  if (m2 < 1_000_000) return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(Math.round(m2))} m²`;
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(m2 / 1_000_000)} km²`;
}
