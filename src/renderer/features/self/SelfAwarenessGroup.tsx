import { useCallback, useEffect, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import { clearSelfRecords, getSelfState, setSelfEnabled, type SelfFail } from '../../services/selfAwareness';
import { errorText, savedNote } from '../settings/logic';
import { Group, LoadError, Loading, SaveStatus, Toggle, useSaveState } from '../settings/ui';
import { st } from './strings';
import '../../styles/mydocs.css';

export { SELF_BN, SELF_EN, st } from './strings';

/**
 * Settings → AI brain → Self-awareness: the master switch (electron/services/self). Off by default.
 * The switch is shown only after its saved state was read; a failed read offers a retry and never
 * shows a guessed state. "Clear records" deletes what self-awareness kept on this PC (the daily
 * counts and its own audit trail); it works while the switch is off too, and it asks first.
 */
export function SelfAwarenessGroup({ ipc, conversationLive }: { ipc: IpcClient; conversationLive: boolean }) {
  const save = useSaveState();
  const [on, setOn] = useState<boolean | null>(null);
  const [failed, setFailed] = useState<SelfFail | null>(null);
  const [asking, setAsking] = useState(false);

  const load = useCallback(async () => {
    setFailed(null);
    const result = await getSelfState(ipc);
    if (result.ok) setOn(result.enabled);
    else setFailed(result);
  }, [ipc]);

  useEffect(() => {
    void load();
  }, [load]);

  const change = async (next: boolean) => {
    save.saving();
    const result = await setSelfEnabled(ipc, next);
    if (result.ok) {
      setOn(result.enabled);
      save.saved(savedNote(conversationLive));
    } else save.failed(result.code === 'not_allowed' ? st('notAllowed') : errorText(result));
  };

  const clear = async () => {
    setAsking(false);
    save.saving();
    const result = await clearSelfRecords(ipc, 'all');
    // The number comes from the delete itself; nothing kept is said as that, not as a guess.
    if (result.ok) save.saved(result.total > 0 ? st('cleared').replace('{count}', String(result.total)) : st('clearedNone'));
    else save.failed(result.code === 'not_allowed' ? st('notAllowed') : result.code === 'locked' ? st('locked') : st('clearFailed'));
  };

  return (
    <Group title={st('title')}>
      {on === null && !failed && <Loading />}
      {on === null && failed?.code === 'locked' && <p className="nx-set-hint">{st('locked')}</p>}
      {on === null && failed?.code === 'not_allowed' && <p className="nx-set-hint">{st('notAllowedSee')}</p>}
      {on === null && failed && failed.code !== 'locked' && failed.code !== 'not_allowed' && <LoadError text={st('failed')} onRetry={() => void load()} />}
      {on !== null && (
        <>
          <Toggle label={st('label')} checked={on} onChange={(next) => void change(next)} disabled={save.busy} hint={st('hint')} />
          <p className="nx-set-hint">{st('clearHint')}</p>
          <div className="nx-mydocs-actions">
            {!asking && (
              <button type="button" className="nx-btn nx-btn-small" disabled={save.busy} onClick={() => setAsking(true)}>
                {st('clear')}
              </button>
            )}
            {asking && (
              <>
                <span className="nx-set-hint">{st('clearAsk')}</span>
                <button type="button" className="nx-btn nx-btn-small" onClick={() => void clear()}>
                  {st('clearYes')}
                </button>
                <button type="button" className="nx-btn nx-btn-small" onClick={() => setAsking(false)}>
                  {st('clearNo')}
                </button>
              </>
            )}
          </div>
          <SaveStatus state={save.state} />
        </>
      )}
    </Group>
  );
}
