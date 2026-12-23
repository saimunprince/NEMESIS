import { useEffect, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import { t } from '../../i18n';
import { assistantName } from '../../i18n/name';
import { Group, Toggle } from './ui';

/**
 * Roamies plan R4: the "Show me how" guided walkthrough switch (Settings > Interface). Off by default.
 * It lives in the voice config (`walkthrough`, voice-beta:get-config / save-config); the engine gets
 * the brain tool guide_walkthrough from the next conversation on, only where screen control is on.
 * Hidden until main has answered (or when it cannot).
 */
export function WalkthroughGroup({ ipc }: { ipc: IpcClient }) {
  const [on, setOn] = useState<boolean | null>(null);
  const [note, setNote] = useState<'saved' | 'failed' | null>(null);
  useEffect(() => {
    let live = true;
    void ipc.invoke('voice-beta:get-config').then((r) => {
      if (live && r && r.ok === true) setOn(r.walkthrough === true);
    });
    return () => {
      live = false;
    };
  }, [ipc]);
  if (on === null) return null;
  const name = assistantName();
  return (
    <Group title={t('walk.title')} hint={note === 'saved' ? t('walk.saved') : note === 'failed' ? t('walk.failed') : undefined}>
      <Toggle
        label={t('walk.label')}
        checked={on}
        hint={t('walk.hint', { name })}
        fold
        onChange={(next) => {
          setOn(next);
          setNote(null);
          void ipc.invoke('voice-beta:save-config', { walkthrough: next }).then((r) => {
            if (r && r.ok === true) {
              setOn(r.walkthrough === true);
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
