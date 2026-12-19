import { useEffect, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import { Group, Toggle } from '../settings/ui';
import { kx } from './strings';

/**
 * Plan R5: the answer cards switch (Settings > Interface). Off by default; the setting lives in
 * main (answer-cards.json), which also leaves the `show_card` tool out of the brain's list while
 * it is off. Hidden until main has answered (or when it cannot).
 */
export function AnswerCardsGroup({ ipc }: { ipc: IpcClient }) {
  const [on, setOn] = useState<boolean | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    void ipc.invoke('cards:get-settings').then((r) => {
      if (live && r && r.ok === true && typeof r.enabled === 'boolean') setOn(r.enabled);
    });
    return () => {
      live = false;
    };
  }, [ipc]);
  if (on === null) return null;
  return (
    <Group title={kx('cards.settingsTitle')} hint={failed ? kx('cards.settingsFailed') : undefined}>
      <Toggle
        label={kx('cards.settingsOn')}
        checked={on}
        onChange={(next) => {
          setOn(next);
          setFailed(false);
          void ipc.invoke('cards:set-settings', { enabled: next }).then((r) => {
            if (r && r.ok === true && typeof r.enabled === 'boolean') setOn(r.enabled);
            else {
              setOn(!next);
              setFailed(true);
            }
          });
        }}
        hint={kx('cards.settingsHint')}
      />
    </Group>
  );
}
