import { useContext, useEffect, useState } from 'react';
import { cx, type CxKey } from '../chat/strings';
import { Dialog } from '../../components/Dialog';
import { SessionDepsContext } from '../../hooks/useJarvis';
import { ipc as sharedIpc } from '../../services/ipc';
import { THEMES } from '../../services/theme';
import '../../styles/chat-extras.css';

// Words come from features/chat/strings.ts until the shared tables carry these keys.
const s = (key: string, vars?: Record<string, string | number>) => cx(key as CxKey, vars);

/**
 * What this interface has today. Every line names a part that is built and mounted in the app
 * (features/theme, profile, awareness, explore, presence, visual, chat, history, logs, todos):
 * keep it true when a part is removed.
 */
export const WHATS_NEW: readonly { id: string; vars?: () => Record<string, string | number> }[] = [
  { id: 'themes', vars: () => ({ count: THEMES.length }) },
  { id: 'profile' },
  { id: 'awareness' },
  { id: 'explore' },
  { id: 'desktop' },
  { id: 'gesture' },
  { id: 'chat' },
  { id: 'history' },
  { id: 'logs' },
  { id: 'todos' },
];

export function WhatsNewDialog({ version, onClose }: { version: string; onClose: () => void }) {
  return (
    <Dialog titleId="nx-whatsnew-title" title={version ? s('whatsnew.titleIn', { version }) : s('whatsnew.title')} kicker={version ? undefined : s('whatsnew.noVersion')} className="nx-whatsnew" onClose={onClose}>
      <ul className="nx-whatsnew-list">
        {WHATS_NEW.map((item) => (
          <li key={item.id}>
            <strong>{s(`whatsnew.${item.id}.t`, item.vars?.())}</strong>
            <span>{s(`whatsnew.${item.id}.b`, item.vars?.())}</span>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}

/** The app's version in the top bar (get-app-version); pressing it opens "What's new". */
export function VersionButton() {
  const deps = useContext(SessionDepsContext);
  const ipc = deps.ipc ?? sharedIpc();
  // '' until the app answers, and for good when it cannot say.
  const [version, setVersion] = useState('');
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let live = true;
    void ipc.invoke('get-app-version').then((v) => {
      if (live && typeof v === 'string' && v.trim()) setVersion(v.trim());
    });
    return () => {
      live = false;
    };
  }, [ipc]);

  return (
    <>
      <button type="button" className="nx-tag nx-version" aria-haspopup="dialog" onClick={() => setOpen(true)} title={version ? s('whatsnew.hintIn', { version }) : s('whatsnew.title')}>
        {version ? `v${version}` : s('whatsnew.title')}
      </button>
      {open && <WhatsNewDialog version={version} onClose={() => setOpen(false)} />}
    </>
  );
}
