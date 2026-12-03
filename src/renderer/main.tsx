import { createRoot } from 'react-dom/client';
import { App } from './app/App';
import './styles/app.css';
import { applyMotion } from './services/motion';

applyMotion();

const root = document.getElementById('root');
if (root) createRoot(root).render(<App />);
