import { useEffect, useState } from 'react';
import { t } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import { Group, LoadError, Loading, SaveStatus, useSaveState } from './ui';

/**
 * Plan A4: the user's own "never run" list. One phrase per line; a command that contains one is
 * refused before any approval prompt (main user-blocked.js, the engine's safety.py).
 */
export function BlockedCommandsGroup({ ipc }: { ipc: IpcClient }) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const save = useSaveState();

  const load = async () => {
    setError(false);
    const result = await ipc.invoke('user-blocked:get').catch(() => null);
    if (result && result.ok === true && Array.isArray(result.phrases)) setText(result.phrases.join('\n'));
    else setError(true);
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const apply = async () => {
    if (text === null) return;
    save.saving();
    const result = await ipc.invoke('user-blocked:set', text.split('\n')).catch(() => null);
    if (result && result.ok === true && Array.isArray(result.phrases)) {
      setText(result.phrases.join('\n'));
      save.saved(t('blocked.saved', { n: result.phrases.length }));
    } else save.failed(t('blocked.notSaved'));
  };

  return (
    <Group title={t('blocked.title')} hint={t('blocked.hint')}>
      {text === null && !error && <Loading />}
      {error && <LoadError text={t('blocked.failed')} onRetry={() => void load()} />}
      {text !== null && (
        <>
          <textarea
            className="nx-input nx-blocked-text"
            rows={4}
            value={text}
            spellCheck={false}
            aria-label={t('blocked.title')}
            placeholder={t('blocked.placeholder')}
            onChange={(event) => setText(event.target.value)}
          />
          <div className="nx-row-buttons">
            <button type="button" className="nx-btn nx-btn-small" disabled={save.busy} onClick={() => void apply()}>
              {t('blocked.save')}
            </button>
          </div>
          <SaveStatus state={save.state} />
        </>
      )}
    </Group>
  );
}
