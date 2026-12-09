import { useEffect, useState } from 'react';
import { t } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import { CHARACTER_EVENT, currentPersona, shownName, touchFor, type Store } from '../../services/persona';
import { tc } from './strings';
import { taglineText } from './presetStrings';
import '../../styles/character.css';

/** Fired on `window` to ask the app to open one of its pages (detail: the page id). */
export const OPEN_PAGE_EVENT = 'jarvis-next:open-page';

/**
 * Settings → Voice: who is in use (name, voice, one line about them) and "Change", which opens the
 * Character page. Without `onChange` it asks the app to open the page by a window event.
 */
export function CharacterRow({ ipc, onChange, storage }: { ipc: IpcClient; onChange?: () => void; storage?: Store | null }) {
  const [line, setLine] = useState<{ name: string; about: string } | null>(null);

  useEffect(() => {
    let live = true;
    const read = () =>
      // Never fails: with no answer from the main process the stored choice (or Jarvis) stands.
      void currentPersona(ipc, storage).then(({ entry }) => {
        if (!live) return;
        const voice = entry.gender === 'female' ? t('character.femaleVoice') : t('character.maleVoice');
        setLine({ name: shownName(entry, touchFor(entry.id, storage)), about: `${voice} · ${entry.builtIn ? taglineText(entry) : tc('char.custom')}` });
      });
    read();
    window.addEventListener(CHARACTER_EVENT, read);
    return () => {
      live = false;
      window.removeEventListener(CHARACTER_EVENT, read);
    };
  }, [ipc, storage]);

  const open = () => (onChange ? onChange() : window.dispatchEvent(new CustomEvent(OPEN_PAGE_EVENT, { detail: 'character' })));

  return (
    <div className="nx-chr-row">
      <div className="nx-chr-row-text">
        <span className="nx-set-label">{tc('char.rowTitle')}</span>
        <span className="nx-chr-row-name">{line ? line.name : '…'}</span>
        {line && <span className="nx-set-hint">{line.about}</span>}
      </div>
      <button type="button" className="nx-btn" onClick={open}>
        {tc('char.change')}
      </button>
    </div>
  );
}
