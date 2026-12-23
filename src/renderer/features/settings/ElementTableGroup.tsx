import { useEffect, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import { Group, Toggle } from './ui';
import { ett } from './elementTableStrings';

/**
 * Numbered controls (FREEFALL_AUDIT.md F11): the switch (Settings > Interface, beside the pointer preview). Off by
 * default. It lives in the voice config (`elementTable`, voice-beta:get-config / save-config); the engine gets
 * `[screen] element_table` from the next conversation on, only where screen control is on
 * (voice-beta/element-table.js). Hidden until main has answered (or when it cannot). No new IPC channel.
 */
export function ElementTableGroup({ ipc }: { ipc: IpcClient }) {
  const [on, setOn] = useState<boolean | null>(null);
  const [note, setNote] = useState<'saved' | 'failed' | null>(null);
  useEffect(() => {
    let live = true;
    void ipc.invoke('voice-beta:get-config').then((r) => {
      if (live && r && r.ok === true) setOn(r.elementTable === true);
    });
    return () => {
      live = false;
    };
  }, [ipc]);
  if (on === null) return null;
  return (
    <Group title={ett('title')} hint={note === 'saved' ? ett('saved') : note === 'failed' ? ett('failed') : undefined}>
      <Toggle
        label={ett('label')}
        checked={on}
        hint={ett('hint')}
        onChange={(next) => {
          setOn(next);
          setNote(null);
          void ipc.invoke('voice-beta:save-config', { elementTable: next }).then((r) => {
            if (r && r.ok === true) {
              setOn(r.elementTable === true);
              setNote('saved');
            } else {
              setOn(!next);
              setNote('failed');
            }
          });
        }}
      />
    </Group>
  );
}
