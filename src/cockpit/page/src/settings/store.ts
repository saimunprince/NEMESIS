/**
 * The settings, kept locally. the cockpit keeps them in its core as a dictionary of strings; this is that dictionary in the
 * browser (localStorage), shared by every page of the app (the cockpit and settings.html see each other's changes).
 * Secrets are never stored here: only the fact that one was saved.
 */
export type Listener = (key: string, value: string, all: Readonly<Record<string, string>>) => void;

export class SettingsStore {
  private data: Record<string, string> = {};
  private readonly listeners = new Set<Listener>();

  constructor(private readonly storageKey = 'cockpit.settings') {
    this.data = this.read();
    try {
      window.addEventListener('storage', (e) => {
        if (e.key !== this.storageKey) return;
        const before = this.data;
        this.data = this.read();
        for (const k of new Set([...Object.keys(before), ...Object.keys(this.data)])) {
          if (before[k] !== this.data[k]) this.emit(k, this.data[k] ?? '');
        }
      });
    } catch { /* no window, e.g. in a worker */ }
  }

  private read(): Record<string, string> {
    try {
      const raw = localStorage.getItem(this.storageKey);
      const v = raw ? (JSON.parse(raw) as unknown) : {};
      return v && typeof v === 'object' ? (v as Record<string, string>) : {};
    } catch {
      return {};
    }
  }

  private write(): void {
    try { localStorage.setItem(this.storageKey, JSON.stringify(this.data)); } catch { /* private window or storage full: keep it in memory */ }
  }

  private emit(key: string, value: string): void {
    for (const l of this.listeners) {
      try { l(key, value, this.data); } catch (e) { console.error('settings listener', e); }
    }
  }

  /** The value, or `fallback` when it is missing or empty (the cockpit's V(key, default)). */
  get(key: string, fallback = ''): string {
    const v = this.data[key];
    return v != null && v.length > 0 ? v : fallback;
  }

  /** True for "true", "1" or "on" (the cockpit's On(key)). */
  on(key: string): boolean {
    const v = this.get(key, 'false');
    return v === 'true' || v === '1' || v === 'on';
  }

  set(key: string, value: string): void {
    if (this.data[key] === value) return;
    this.data = { ...this.data, [key]: value };
    this.write();
    this.emit(key, value);
  }

  /** Takes a whole dictionary from the backend without echoing it back. */
  merge(values: Record<string, unknown>): void {
    for (const [k, v] of Object.entries(values)) if (v != null) this.set(k, String(v));
  }

  all(): Record<string, string> {
    return { ...this.data };
  }

  /** Calls `fn` on every change, here or in another window. Returns the function that stops it. */
  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
}

/** The one store the app shares. */
export const settingsStore = new SettingsStore();
