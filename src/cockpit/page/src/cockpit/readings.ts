// Ported from Hud.cs, class Readings: everything the cockpit shows about this PC, read from the system and never invented.

import { Inside } from '../inside';
export interface Drive { Letter: string; Used: number; Total: number; /** Where it is mounted, when its letter does not say (Linux). */ Path?: string }
/** What this PC calls a gigabyte: a core counts as Windows does. */
export const GB = Inside ? 2 ** 30 : 1e9;
export const full = (d: Drive) => d.Used / d.Total;
export const free = (d: Drive) => d.Total - d.Used;

export class Readings {
  Cpu = 0; Ram = 0; Gpu = 0; Heat = '–'; RamText = ''; Down = 0; Up = 0; Cores: number[] = []; Drives: Drive[] = []; Battery = -1; Charging = false; Beat = 0;
  static Rate(b: number) { return b >= 1e6 ? `${(b / 1e6).toFixed(1)} MB/s` : b >= 1e3 ? `${Math.round(b / 1e3)} KB/s` : '0 KB/s'; }
  static Size(b: number) { if (Inside) return b >= 2 ** 40 ? `${(b / 2 ** 40).toFixed(1)} TB` : `${(b / 2 ** 30).toFixed(b < 100 * 2 ** 30 ? 1 : 0)} GB`; return b >= 1e12 ? `${(b / 1e12).toFixed(1)} TB` : `${Math.round(b / 1e9)} GB`; }
}

/** What the preload (Electron) or a backend reports; the same shape fills Readings. */
export interface ReadingsSample {
  cpu: number; ram: number; gpu: number; heat: string; cores: number[]; drives: Drive[]; down: number; up: number; battery: number; charging: boolean;
}
