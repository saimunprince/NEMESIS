import { useEffect, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import { Group, Toggle } from './ui';
import { tlt } from './textLaneStrings';

/**
 * Plain-text screen lane for a local model (FREEFALL_AUDIT.md F17): the switch (Settings > Interface, beside the
 * numbered controls). Off by default. It lives in the voice config (`textLane`, voice-beta:get-config /
 * save-config); the engine gets `[screen] text_lane` from the next conversation on, only where screen control is
 * on and the brain is the user's Ollama (voice-beta/text-lane.js). Hidden until main has answered (or when it
 * cannot). No new IPC channel.
 */
export function TextLaneGroup({ ipc }: { ipc: IpcClient }) {
  const [on, setOn] = useState<boolean | null>(null);
  const [note, setNote] = useState<'saved' | 'failed' | null>(null);
  useEffect(() => {
    let live = true;
    void ipc.invoke('voice-beta:get-config').then((r) => {
      if (live && r && r.ok === true) setOn(r.textLane === true);
    });
    return () => {
      live = false;
    };
  }, [ipc]);
  if (on === null) return null;
  return (
    <Group title={tlt('title')} hint={note === 'saved' ? tlt('saved') : note === 'failed' ? tlt('failed') : undefined}>
      <Toggle
        label={tlt('label')}
        checked={on}
        hint={tlt('hint')}
        onChange={(next) => {
          setOn(next);
          setNote(null);
          void ipc.invoke('voice-beta:save-config', { textLane: next }).then((r) => {
            if (r && r.ok === true) {
              setOn(r.textLane === true);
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
