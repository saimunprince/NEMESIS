/**
 * Where the weather is for. Either a place the user typed in (kept on this PC), or, until they
 * do, the main city of this PC's time zone: an approximation, and shown as one.
 */
export interface Place {
  name: string;
  lat: number;
  lon: number;
  /** True when it was worked out from the time zone, not chosen by the user. */
  approximate?: boolean;
}

const KEY = 'jarvis-next:weather-place';

/** Time zone -> its main city. Coordinates to two decimals (about a kilometre). */
const ZONES: Record<string, [string, number, number]> = {
  'Asia/Dhaka': ['Dhaka', 23.81, 90.41],
  'Asia/Kolkata': ['Kolkata', 22.57, 88.36],
  'Asia/Calcutta': ['Kolkata', 22.57, 88.36],
  'Asia/Karachi': ['Karachi', 24.86, 67.01],
  'Asia/Kathmandu': ['Kathmandu', 27.72, 85.32],
  'Asia/Colombo': ['Colombo', 6.93, 79.86],
  'Asia/Dubai': ['Dubai', 25.2, 55.27],
  'Asia/Riyadh': ['Riyadh', 24.71, 46.68],
  'Asia/Qatar': ['Doha', 25.29, 51.53],
  'Asia/Tehran': ['Tehran', 35.69, 51.39],
  'Asia/Singapore': ['Singapore', 1.35, 103.82],
  'Asia/Kuala_Lumpur': ['Kuala Lumpur', 3.14, 101.69],
  'Asia/Jakarta': ['Jakarta', -6.2, 106.85],
  'Asia/Bangkok': ['Bangkok', 13.76, 100.5],
  'Asia/Manila': ['Manila', 14.6, 120.98],
  'Asia/Hong_Kong': ['Hong Kong', 22.32, 114.17],
  'Asia/Shanghai': ['Shanghai', 31.23, 121.47],
  'Asia/Seoul': ['Seoul', 37.57, 126.98],
  'Asia/Tokyo': ['Tokyo', 35.68, 139.69],
  'Australia/Sydney': ['Sydney', -33.87, 151.21],
  'Australia/Melbourne': ['Melbourne', -37.81, 144.96],
  'Pacific/Auckland': ['Auckland', -36.85, 174.76],
  'Europe/London': ['London', 51.51, -0.13],
  'Europe/Dublin': ['Dublin', 53.35, -6.26],
  'Europe/Paris': ['Paris', 48.86, 2.35],
  'Europe/Berlin': ['Berlin', 52.52, 13.4],
  'Europe/Madrid': ['Madrid', 40.42, -3.7],
  'Europe/Rome': ['Rome', 41.9, 12.5],
  'Europe/Amsterdam': ['Amsterdam', 52.37, 4.9],
  'Europe/Stockholm': ['Stockholm', 59.33, 18.07],
  'Europe/Istanbul': ['Istanbul', 41.01, 28.98],
  'Europe/Moscow': ['Moscow', 55.76, 37.62],
  'Africa/Cairo': ['Cairo', 30.04, 31.24],
  'Africa/Lagos': ['Lagos', 6.52, 3.38],
  'Africa/Nairobi': ['Nairobi', -1.29, 36.82],
  'Africa/Johannesburg': ['Johannesburg', -26.2, 28.05],
  'America/New_York': ['New York', 40.71, -74.01],
  'America/Toronto': ['Toronto', 43.65, -79.38],
  'America/Chicago': ['Chicago', 41.88, -87.63],
  'America/Denver': ['Denver', 39.74, -104.99],
  'America/Los_Angeles': ['Los Angeles', 34.05, -118.24],
  'America/Vancouver': ['Vancouver', 49.28, -123.12],
  'America/Mexico_City': ['Mexico City', 19.43, -99.13],
  'America/Sao_Paulo': ['São Paulo', -23.55, -46.63],
  'America/Argentina/Buenos_Aires': ['Buenos Aires', -34.6, -58.38],
};

export function zonePlace(zone: string | undefined): Place | null {
  const hit = zone ? ZONES[zone] : undefined;
  return hit ? { name: hit[0], lat: hit[1], lon: hit[2], approximate: true } : null;
}

export function thisZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
}

/** A place typed by the user, or null when any part of it is not usable. */
export function makePlace(name: string, lat: string, lon: string): Place | null {
  const n = name.trim().slice(0, 60);
  const la = Number(lat.trim().replace(',', '.'));
  const lo = Number(lon.trim().replace(',', '.'));
  if (!n || lat.trim() === '' || lon.trim() === '' || !Number.isFinite(la) || !Number.isFinite(lo)) return null;
  if (la < -90 || la > 90 || lo < -180 || lo > 180) return null;
  return { name: n, lat: Math.round(la * 100) / 100, lon: Math.round(lo * 100) / 100 };
}

export function savedPlace(): Place | null {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<Place> | null;
    return raw && typeof raw.name === 'string' ? makePlace(raw.name, String(raw.lat), String(raw.lon)) : null;
  } catch {
    return null;
  }
}

export function savePlace(place: Place | null): void {
  try {
    if (place) localStorage.setItem(KEY, JSON.stringify({ name: place.name, lat: place.lat, lon: place.lon }));
    else localStorage.removeItem(KEY);
  } catch {
    // Private mode: the place lasts for this page only.
  }
}

export interface WeatherPoint {
  t: number;
  temp: number;
  rh: number | null;
  wind: number | null;
  dir: number | null;
  cloud: number | null;
  sym: string;
  p1: number | null;
  p6: number | null;
}

export type Sky = 'clear' | 'fair' | 'partly' | 'cloudy' | 'fog' | 'lightRain' | 'rain' | 'heavyRain' | 'sleet' | 'snow' | 'thunder';

/** The forecast's own symbol name ("lightrainshowers_day") as one of a few plain words; null when it is not one we know. */
export function skyOf(sym: string): Sky | null {
  const s = sym.replace(/_(day|night|polartwilight)$/, '');
  if (!s) return null;
  if (s.includes('thunder')) return 'thunder';
  if (s.includes('sleet')) return 'sleet';
  if (s.includes('snow')) return 'snow';
  if (s.includes('rain')) return s.startsWith('light') ? 'lightRain' : s.startsWith('heavy') ? 'heavyRain' : 'rain';
  if (s === 'fog') return 'fog';
  if (s === 'cloudy') return 'cloudy';
  if (s === 'partlycloudy') return 'partly';
  if (s === 'fair') return 'fair';
  if (s === 'clearsky') return 'clear';
  return null;
}

/** The point for now (the last one not in the future, else the first), then a few later ones about `stepHours` apart. */
export function pickPoints(series: WeatherPoint[], now: number, count = 4, stepHours = 3): { current: WeatherPoint | null; later: WeatherPoint[] } {
  if (!series.length) return { current: null, later: [] };
  let at = 0;
  for (let i = 0; i < series.length; i++) if (series[i].t <= now) at = i;
  const current = series[at];
  const later: WeatherPoint[] = [];
  let next = current.t + stepHours * 3_600_000;
  for (let i = at + 1; i < series.length && later.length < count; i++) {
    if (series[i].t >= next) {
      later.push(series[i]);
      next = series[i].t + stepHours * 3_600_000;
    }
  }
  return { current, later };
}
