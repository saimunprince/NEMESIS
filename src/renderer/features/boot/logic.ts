/**
 * The opening: once per page load the home starts hidden and fades in, the orb zooming gently into
 * place (app/App.tsx, styles/app.css). It can be switched off in Settings > Interface, and it never
 * plays with reduced motion or over the first-time setup.
 */
const KEY = 'jarvis-next:boot';

export function bootEnabled(): boolean {
  try {
    return localStorage.getItem(KEY) !== 'off';
  } catch {
    return true;
  }
}

export function setBootEnabled(on: boolean): void {
  try {
    if (on) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, 'off');
  } catch {
    // Private mode: the choice lasts for this page only.
  }
}
