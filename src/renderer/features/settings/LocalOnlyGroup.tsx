import { announceLocalOnly } from '../../services/localOnlyEvent';
import { useCallback, useEffect, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import { errorText, savedNote } from './logic';
import { Group, LoadError, Loading, SaveStatus, Toggle, useSaveState } from './ui';
import { lot } from './localOnlyStrings';

export { LOCAL_ONLY_BN, LOCAL_ONLY_EN, lot } from './localOnlyStrings';

export function LocalOnlyGroup({ ipc, conversationLive }: { ipc: IpcClient; conversationLive: boolean }) {
  const save = useSaveState();
  const [on, setOn] = useState<boolean | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    setFailed(false);
    const result = await ipc.invoke('local-only:get');
    if (result && result.ok === true && typeof result.on === 'boolean') setOn(result.on);
    else setFailed(true);
  }, [ipc]);

  useEffect(() => {
    void load();
  }, [load]);

  const change = async (next: boolean) => {
    save.saving();
    const result = await ipc.invoke('local-only:set', { on: next });
    if (result && result.ok === true) {
      setOn(result.on);
      announceLocalOnly(result.on);
      save.saved(savedNote(conversationLive));
    } else save.failed(errorText(result));
  };

  return (
    <Group title={lot('title')}>
      {on === null && !failed && <Loading />}
      {on === null && failed && <LoadError text={lot('failed')} onRetry={() => void load()} />}
      {on !== null && (
        <>
          <Toggle label={lot('label')} checked={on} onChange={(next) => void change(next)} disabled={save.busy} hint={lot('hint')} />
          <SaveStatus state={save.state} />
        </>
      )}
    </Group>
  );
}
