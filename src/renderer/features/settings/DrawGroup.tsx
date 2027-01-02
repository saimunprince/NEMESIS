import { useEffect, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import { t } from '../../i18n';
import { systemKind } from '../../i18n/system';
import { assistantName } from '../../i18n/name';
import { Group, Toggle } from './ui';

/**
 * Free drawing on the screen: the switch (Settings > Interface, beside "Show me how"). Off by default.
 * It lives in the voice config (`drawOnScreen`, voice-beta:get-config / save-config); the engine gets
 * the brain tool draw_on_screen from the next conversation on, only where screen control is on.
 * Turned off, the app draws nothing more at once (voice-beta/draw.js), also in a running conversation.
 * Hidden until main has answered (or when it cannot), and on Linux, whose overlay cannot draw it.
 */
export function DrawGroup({ ipc }: { ipc: IpcClient }) {
  const [on, setOn] = useState<boolean | null>(null);
  const [note, setNote] = useState<'saved' | 'savedOff' | 'failed' | null>(null);
  useEffect(() => {
    let live = true;
    void ipc.invoke('voice-beta:get-config').then((r) => {
      if (live && r && r.ok === true) setOn(r.drawOnScreen === true);
    });
    return () => {
      live = false;
    };
  }, [ipc]);
  if (on === null || systemKind() !== 'windows') return null;
  const name = assistantName();
  return (
    <Group title={t('draw.title')} hint={note === 'saved' ? t('draw.saved') : note === 'savedOff' ? t('draw.savedOff') : note === 'failed' ? t('draw.failed') : undefined}>
      <Toggle
        label={t('draw.label')}
        checked={on}
        hint={t('draw.hint', { name })}
        fold
        onChange={(next) => {
          setOn(next);
          setNote(null);
          void ipc.invoke('voice-beta:save-config', { drawOnScreen: next }).then((r) => {
            if (r && r.ok === true) {
              setOn(r.drawOnScreen === true);
              setNote(r.drawOnScreen === true ? 'saved' : 'savedOff');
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
