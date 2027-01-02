/**
 * Interface sounds: short tones made in the page (Web Audio), no sound files. On unless the user
 * switches them off (Settings → Interface, or the command launcher); the choice is kept in this
 * page's local storage.
 *
 * Two kinds of sound:
 *   - what Jarvis is doing: the microphone opening, a tool starting, a finished turn, a question
 *     waiting for approval, a problem (see `sfxForState`);
 *   - what the user does: a press on a button or link, a switch or choice changed, a message sent,
 *     and a very quiet tick when the pointer comes onto a top-bar or Settings entry
 *     (see `uiSoundFor` and `installUiSounds`).
 */
const KEY = 'jarvis-next:sfx';
export const SFX_EVENT = 'nx:sfx';

export type SfxKind = 'listen' | 'done' | 'approval' | 'warn' | 'tool' | 'click' | 'toggle' | 'hover' | 'send' | 'alarm' | 'boot';

/** Each note: frequency (Hz), start (s), length (s), then optionally the frequency it glides to and its level (0–1). */
export type Note = readonly [freq: number, at: number, length: number, glideTo?: number, level?: number];

export const TONES: Record<SfxKind, readonly Note[]> = {
  listen: [[660, 0, 0.12]],
  done: [
    [659, 0, 0.2],
    [988, 0.09, 0.22],
  ],
  approval: [
    [523, 0, 0.14],
    [523, 0.18, 0.14],
  ],
  warn: [
    [311, 0, 0.22],
    [233, 0.16, 0.24],
  ],
  tool: [[1046, 0, 0.06]],
  // A press: a soft, low tap with a faint glassy tick on top (the first version, a bright falling
  // blip, was not liked). A switch: the same tap, rising. Sending: two rising steps.
  click: [
    [420, 0, 0.045, 300, 0.55],
    [2300, 0, 0.014, 2000, 0.12],
  ],
  toggle: [
    [330, 0, 0.05, 500, 0.5],
    [2100, 0.03, 0.014, 2400, 0.1],
  ],
  hover: [[1500, 0, 0.012, 1500, 0.07]],
  // An urgent alert: three two-note calls, loud enough to be heard across a room (see ALARM_VOLUME).
  alarm: [
    [880, 0, 0.16], [1175, 0.17, 0.2],
    [880, 0.5, 0.16], [1175, 0.67, 0.2],
    [880, 1.0, 0.16], [1175, 1.17, 0.28],
  ],
  send: [
    [620, 0, 0.07, 1180, 0.75],
    [1180, 0.06, 0.1, 1480, 0.5],
  ],
  // Start-up complete (features/boot): a rising power-up sweep in three layers, under half a second.
  boot: [
    [180, 0, 0.46, 540, 0.45],
    [360, 0.1, 0.36, 1080, 0.32],
    [1080, 0.3, 0.18, 1620, 0.18],
  ],
};

const VOLUME = 0.06;
/** The alarm is an alert, not decoration: it is louder, and it sounds even when interface sounds are off. */
export const ALARM_VOLUME = 0.22;

/** On by default: only an explicit "off" silences the interface. */
export function sfxEnabled(): boolean {
  try {
    return localStorage.getItem(KEY) !== '0';
  } catch {
    return true;
  }
}

export function setSfxEnabled(on: boolean): void {
  try {
    localStorage.setItem(KEY, on ? '1' : '0');
  } catch {
    /* not kept */
  }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(SFX_EVENT));
  if (on) sfx('done');
}

let ctx: AudioContext | null = null;

/** Tests only: forget the audio context, so the next tone uses the AudioContext stubbed now. */
export function resetSfxForTests(): void {
  ctx = null;
}

/** Plays the tone for one event; silent when sounds are off or the page has no audio. */
export function sfx(kind: SfxKind): boolean {
  if ((!sfxEnabled() && kind !== 'alarm') || typeof window === 'undefined' || typeof window.AudioContext === 'undefined') return false;
  try {
    ctx = ctx || new window.AudioContext();
    if (ctx.state === 'suspended') void ctx.resume();
    const t0 = ctx.currentTime + 0.01;
    const out = ctx.createGain();
    out.gain.value = kind === 'alarm' ? ALARM_VOLUME : VOLUME;
    out.connect(ctx.destination);
    for (const [freq, at, dur, glideTo, level = 1] of TONES[kind]) {
      const osc = ctx.createOscillator();
      const env = ctx.createGain();
      osc.type = kind === 'warn' || kind === 'alarm' ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(freq, t0 + at);
      if (glideTo && glideTo !== freq) osc.frequency.exponentialRampToValueAtTime(glideTo, t0 + at + dur);
      const attack = Math.min(0.015, dur / 3);
      env.gain.setValueAtTime(0, t0 + at);
      env.gain.linearRampToValueAtTime(level, t0 + at + attack);
      env.gain.exponentialRampToValueAtTime(0.001, t0 + at + dur);
      osc.connect(env).connect(out);
      osc.start(t0 + at);
      osc.stop(t0 + at + dur + 0.05);
    }
    return true;
  } catch {
    return false;
  }
}

/** The tone a change of the core's state calls for, if any. */
export function sfxForState(now: string, was: string): SfxKind | null {
  if (now === was) return null;
  if (now === 'completed') return 'done';
  if (now === 'approval') return 'approval';
  if (now === 'error') return 'warn';
  if (now === 'listening' && was !== 'transcribing' && was !== 'speaking' && was !== 'thinking' && was !== 'tool' && was !== 'completed') return 'listen';
  return null;
}

// ── what the user does ──────────────────────────────────────────────────────────────────────

const PRESSABLE = 'button, a[href], [role="link"], summary, [role="button"], [role="tab"], [role="menuitem"], [role="option"], [role="switch"]';
const CHOICE = 'input[type="checkbox"], input[type="radio"]';
const HOVERABLE = '.nx-topnav-item, .nx-settings-tab, [data-sfx="hover"]';

const isOff = (el: Element) => el.matches(':disabled, [aria-disabled="true"]') || el.closest('[data-sfx="off"]') !== null;

/**
 * The sound for something the user did to `target`, or null.
 *   press  → a button, link, tab or menu item: 'click'; a switch: 'toggle'. A press on a checkbox,
 *            radio button or its label is not a 'click': its change makes the sound, once.
 *   change → a checkbox, radio button or drop-down: 'toggle'.
 *   hover  → the pointer came onto a top-bar or Settings entry: 'hover'.
 */
export function uiSoundFor(target: EventTarget | null, what: 'press' | 'change' | 'hover'): SfxKind | null {
  if (!(target instanceof Element)) return null;
  if (what === 'change') {
    const field = target.closest(`${CHOICE}, select`);
    return field && !isOff(field) ? 'toggle' : null;
  }
  if (what === 'hover') {
    const entry = target.closest(HOVERABLE);
    return entry && !isOff(entry) ? 'hover' : null;
  }
  // A checkbox, a radio button, or a label that holds one: the change event speaks for it.
  if (target.closest(CHOICE)) return null;
  const label = target.closest('label');
  if (label && label.querySelector(CHOICE)) return null;
  const pressed = target.closest(PRESSABLE);
  if (!pressed || isOff(pressed)) return null;
  return pressed.matches('[role="switch"]') ? 'toggle' : 'click';
}

/**
 * Listens on the page for presses, changes, sending and hovering, and plays their sounds.
 * @returns a function that removes the listeners.
 */
export function installUiSounds(doc: Document = document, play: (kind: SfxKind) => unknown = sfx): () => void {
  let hovered: Element | null = null;
  const onClick = (e: Event) => {
    const kind = uiSoundFor(e.target, 'press');
    if (kind) play(kind);
  };
  const onChange = (e: Event) => {
    const kind = uiSoundFor(e.target, 'change');
    if (kind) play(kind);
  };
  const onOver = (e: Event) => {
    const entry = e.target instanceof Element ? e.target.closest(HOVERABLE) : null;
    // Moving about inside one entry is one hover, not many.
    if (entry === hovered) return;
    hovered = entry;
    if (entry && uiSoundFor(entry, 'hover')) play('hover');
  };
  // Enter in the message box sends without a press on the button.
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
    const box = e.target instanceof HTMLTextAreaElement && e.target.id === 'nx-input' ? e.target : null;
    if (box && box.value.trim()) play('send');
  };
  doc.addEventListener('click', onClick, true);
  doc.addEventListener('change', onChange, true);
  doc.addEventListener('pointerover', onOver, true);
  doc.addEventListener('keydown', onKey, true);
  return () => {
    doc.removeEventListener('click', onClick, true);
    doc.removeEventListener('change', onChange, true);
    doc.removeEventListener('pointerover', onOver, true);
    doc.removeEventListener('keydown', onKey, true);
  };
}
