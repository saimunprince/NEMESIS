import { Suspense, lazy } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app/App';
import { ErrorBoundary } from './components/ErrorBoundary';
// Orbitron (state word, gauge names, brand): shipped with the app, never fetched.
import '@fontsource/orbitron/latin-600.css';
import '@fontsource/orbitron/latin-700.css';
import './styles/app.css';
// Colour themes: after app.css, whose variables they swap.
import './styles/themes.css';
import './styles/polish-consistency.css';
// The cockpit look: tones, type, glass and the panel base.
import './styles/cockpit.css';
import { withName } from './i18n/name';
import { applySystemToDocument } from './i18n/system';
import { applyMotion } from './services/motion';
import { applyQuality } from './services/quality';
import { initTheme } from './services/theme';
import { ipc } from './services/ipc';
import { enableFaceMesh } from './services/face/mesh';
import { readRoute } from './features/windows/route';
import { InfoPanelWindow } from './features/windows/InfoPanelWindow';
import { PresenceOverlay } from './features/presence/PresenceOverlay';
import { WallpaperPage } from './features/presence/WallpaperPage';
import { GestureHud } from './features/gesture/GestureHud';
import { CardWindow } from './features/cards/CardWindow';
import { AreaSelectPage } from './features/area-select/AreaSelectPage';
import { AskBubblePage } from './features/cursor-ask/AskBubblePage';

// Plan R9: the window title follows the assistant's name too.
document.title = withName(document.title);
// html data-os / data-window-controls: the top strip leaves room for the window buttons on their side (UI-10).
applySystemToDocument();
applyMotion();
applyQuality();
// Every window of the app (main, floating Jarvis, wallpaper, info panel) shows the saved theme.
initTheme();
// Face scans (Face Lock, remember my face) are on; the face library itself loads only when one starts.
enableFaceMesh();

// The main window, or one of the extra windows main.js opens on this same page.
const route = readRoute(window.location, import.meta.env.DEV);
// Development only: left out of a production build altogether.
const CockpitSample = import.meta.env.DEV ? lazy(() => import('./features/cockpit/CockpitSample')) : null;
document.body.dataset.window = route.kind;

const root = document.getElementById('root');
if (root) {
  const view =
    route.kind === 'cockpit-sample' && CockpitSample ? <Suspense fallback={null}><CockpitSample /></Suspense> :
    route.kind === 'area' ? <AreaSelectPage ipc={ipc()} /> : route.kind === 'ask' ? <AskBubblePage ipc={ipc()} /> :
    route.kind === 'card' ? <CardWindow ipc={ipc()} id={route.id} /> : route.kind === 'gesture' ? <GestureHud ipc={ipc()} /> : route.kind === 'wallpaper' ? <WallpaperPage ipc={ipc()} /> : route.kind === 'presence' ? <PresenceOverlay ipc={ipc()} /> :route.kind === 'info' ? <InfoPanelWindow ipc={ipc()} panelId={route.panelId} /> : (
      // Plan I9: the last line of defence for the main window; each page has its own boundary in App.tsx.
      <ErrorBoundary scope="window"><App /></ErrorBoundary>
    );
  createRoot(root).render(view);
}
