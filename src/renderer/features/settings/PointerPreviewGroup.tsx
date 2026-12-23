import { useEffect, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import { t } from '../../i18n';
import { assistantName } from '../../i18n/name';
import { Group, Toggle } from './ui';

/**
 * Pointer preview (FREEFALL_AUDIT.md F15): the switch (Settings > Interface, beside "Drawing on the screen").
 * Off by default. It lives in the voice config (`pointerPreview`, voice-beta:get-config / save-config); the
 * engine gets `[screen] pointer_preview` from the next conversation on, only where screen control is on.
 * Turned off, the app shows no more status lines at once (voice-beta/screen.js), also in a running conversation.
 * Hidden until main has answered (or when it cannot). No new IPC channel.
 */
export function PointerPreviewGroup({ ipc }: { ipc: IpcClient }) {
  const [on, setOn] = useState<boolean | null>(null);
  const [note, setNote] = useState<'saved' | 'savedOff' | 'failed' | null>(null);
  useEffect(() => {
    let live = true;
    void ipc.invoke('voice-beta:get-config').then((r) => {
      if (live && r && r.ok === true) setOn(r.pointerPreview === true);
    });
    return () => {
      live = false;
    };
  }, [ipc]);
  if (on === null) return null;
  const name = assistantName();
  return (
    <Group title={t('pointerPreview.title')} hint={note === 'saved' ? t('pointerPreview.saved') : note === 'savedOff' ? t('pointerPreview.savedOff') : note === 'failed' ? t('pointerPreview.failed') : undefined}>
      <Toggle
        label={t('pointerPreview.label')}
        checked={on}
        hint={t('pointerPreview.hint', { name })}
        fold
        onChange={(next) => {
          setOn(next);
          setNote(null);
          void ipc.invoke('voice-beta:save-config', { pointerPreview: next }).then((r) => {
            if (r && r.ok === true) {
              setOn(r.pointerPreview === true);
              setNote(r.pointerPreview === true ? 'saved' : 'savedOff');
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
