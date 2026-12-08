import { createRoot } from 'react-dom/client';
import { App } from './app/App';
import './styles/app.css';
import { applyMotion } from './services/motion';
import { applyQuality } from './services/quality';
import { ipc } from './services/ipc';
import { readRoute } from './features/windows/route';
import { InfoPanelWindow } from './features/windows/InfoPanelWindow';
import { BrowserWindowPage } from './features/windows/BrowserWindowPage';

applyMotion();
applyQuality();

// The main window, or one of the extra windows main.js opens on this same page.
const route = readRoute(window.location);
document.body.dataset.window = route.kind;

const root = document.getElementById('root');
if (root) {
  const view =
    route.kind === 'info' ? <InfoPanelWindow ipc={ipc()} panelId={route.panelId} /> : route.kind === 'browser' ? <BrowserWindowPage ipc={ipc()} url={route.url} /> : <App />;
  createRoot(root).render(view);
}
