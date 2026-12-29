/**
 * The moments sound and picture share (Motion.cs `Cue`). the cockpit reads them from assets/cues.json; the
 * values below are that file's contents, used until the file has loaded (or if it can't be reached).
 */
export interface CueTable {
  boot: { cage: number[]; gimbal: number[]; lens: number; ignite: number; travel: number; dock: number };
  deepen: { unlock: number; cage: number[]; spin: number; peak: number; end: number };
  relax: { lock: number; end: number };
  panel: { lock: number; glass: number; end: number };
}

export const cues: CueTable = {
  boot: { cage: [0.46, 0.64, 0.8], gimbal: [1.02, 1.18], lens: 1.4, ignite: 1.72, travel: 2.3, dock: 2.92 },
  deepen: { unlock: 0.16, cage: [0.66, 0.92, 1.18], spin: 1.95, peak: 3.05, end: 3.9 },
  relax: { lock: 0.62, end: 0.9 },
  panel: { lock: 0.28, glass: 0.56, end: 1.3 },
};

let loading: Promise<CueTable> | null = null;

/** Loads assets/cues.json (served next to the page) over the defaults, once. */
export function loadCues(base: string = document.baseURI): Promise<CueTable> {
  loading ??= fetch(new URL('cues.json', base))
    .then((r) => (r.ok ? r.json() : null))
    .then((j: Partial<CueTable> | null) => {
      if (j) for (const k of Object.keys(cues) as (keyof CueTable)[]) if (j[k]) Object.assign(cues[k], j[k]);
      return cues;
    })
    .catch(() => cues);
  return loading;
}
