// Ported from Hud.cs, class Readings: everything the cockpit shows about this PC, read from the system and never invented.

export interface Drive { Letter: string; Used: number; Total: number; /** Where it is mounted, when its letter does not say (Linux). */ Path?: string }
export const full = (d: Drive) => d.Used / d.Total;
export const free = (d: Drive) => d.Total - d.Used;

export class Readings {
  Cpu = 0; Ram = 0; Gpu = 0; Heat = '–'; RamText = ''; Down = 0; Up = 0; Cores: number[] = []; Drives: Drive[] = []; Battery = -1; Charging = false; Beat = 0;
  static Rate(b: number) { return b >= 1e6 ? `${(b / 1e6).toFixed(1)} MB/s` : b >= 1e3 ? `${Math.round(b / 1e3)} KB/s` : '0 KB/s'; }
  static Size(b: number) { return b >= 1e12 ? `${(b / 1e12).toFixed(1)} TB` : `${Math.round(b / 1e9)} GB`; }
}

/** What the preload (Electron) or a backend reports; the same shape fills Readings. */
export interface ReadingsSample {
  cpu: number; ram: number; gpu: number; heat: string; cores: number[]; drives: Drive[]; down: number; up: number; battery: number; charging: boolean;
}
