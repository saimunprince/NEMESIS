/**
 * Which system the page runs on, and the words and window layout that follow from it (UI-01,
 * UI-09, UI-10, UI-11). The one place in the page that knows the system: components and string
 * tables ask here (or go through t()), never test the system themselves.
 *
 * The main process says it before any of the page's code runs (`window.jarvisConfig.os` and
 * `.windowControls`, from electron/platform through app-config:sync). Without it (tests, an older
 * main process) the browser's own name decides, as otherSystems.ts onWindows() always did.
 */

export type SystemKind = 'windows' | 'macos' | 'linux';
/** Where the window buttons are: drawn by the overlay on the right, macOS traffic lights on the left, or the system's own title bar. */
export type WindowControls = 'right' | 'left' | 'system';

type PageConfig = { os?: unknown; windowControls?: unknown } | undefined;

/** The system from what main said, else from the browser name. No browser (tests): Windows. */
export function systemFrom(config: PageConfig, userAgent: string | undefined): SystemKind {
  const said = config?.os;
  if (said === 'windows' || said === 'macos' || said === 'linux') return said;
  if (userAgent === undefined || /Windows|jsdom/i.test(userAgent)) return 'windows';
  if (/Macintosh|Mac OS X/i.test(userAgent)) return 'macos';
  return 'linux';
}

function controlsFrom(config: PageConfig, system: SystemKind): WindowControls {
  const said = config?.windowControls;
  if (said === 'right' || said === 'left' || said === 'system') return said;
  return system === 'macos' ? 'left' : 'right';
}

const pageConfig = (): PageConfig => (typeof window !== 'undefined' ? (window.jarvisConfig as PageConfig) : undefined);
const pageAgent = (): string | undefined => (typeof navigator !== 'undefined' ? navigator.userAgent : undefined);

let system: SystemKind = systemFrom(pageConfig(), pageAgent());
let controls: WindowControls = controlsFrom(pageConfig(), system);

export function systemKind(): SystemKind {
  return system;
}

export function windowControls(): WindowControls {
  return controls;
}

/** Tests: act as another system. */
export function setSystemKind(next: SystemKind): void {
  system = next;
  controls = controlsFrom(undefined, next);
}

/** The names of the system's own things, for strings that take them as values. */
export interface SystemWords {
  /** The key that goes with K for the launcher: "Ctrl" or "⌘". */
  mod: string;
  /** Alt / Option. */
  alt: string;
}

export function systemWords(kind: SystemKind = system): SystemWords {
  if (kind === 'macos') return { mod: '⌘', alt: 'Option' };
  return { mod: 'Ctrl', alt: 'Alt' };
}

/**
 * Marks the page with the system and the side of the window buttons (html data-os,
 * data-window-controls), so the stylesheet places the top strip without asking anything else.
 */
export function applySystemToDocument(doc: Document | undefined = typeof document !== 'undefined' ? document : undefined): void {
  if (!doc) return;
  doc.documentElement.dataset.os = system;
  doc.documentElement.dataset.windowControls = controls;
}
