import { useEffect, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import { t } from '../../i18n';
import { assistantName } from '../../i18n/name';
import { Group, Toggle } from './ui';

/**
 * Screen control (QA-INV-06): the switch that gives the brain its screen hands (see, click, type, press keys).
 * OFF by default; a choice saved before stays. It lives in the voice config (`screen`: 'claude' = on,
 * 'off' = off; voice-beta:get-config / save-config) and applies from the next conversation. The other
 * screen switches below it (walkthrough, drawing, pointer preview, control table, text lane) work only
 * while this one is on. Hidden until main has answered (or when it cannot).
 */
export function ScreenControlGroup({ ipc }: { ipc: IpcClient }) {
  const [on, setOn] = useState<boolean | null>(null);
  const [note, setNote] = useState<'saved' | 'failed' | null>(null);
  // What the platform layer says about the screen hands here (capabilities.js 'screen.hands'); '' = works or unknown.
  const [where, setWhere] = useState<'' | 'unavailable' | 'needsProgram'>('');
  useEffect(() => {
    let live = true;
    void ipc.invoke('voice-beta:get-config').then((r) => {
      if (live && r && r.ok === true) setOn(r.screen?.aim === 'claude');
    });
    void Promise.resolve(ipc.invoke('platform:capabilities'))
      .then((caps) => {
        const status = caps && caps.ok === true ? caps.capabilities?.['screen.hands']?.status : undefined;
        if (!live) return;
        if (status === 'Pending' || status === 'Unsupported by platform') setWhere('unavailable');
        else if (status === 'Requires dependency') setWhere('needsProgram');
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [ipc]);
  if (on === null) return null;
  const name = assistantName();
  return (
    <Group
      title={t('screenCtl.title')}
      hint={note === 'saved' ? t('screenCtl.saved') : note === 'failed' ? t('screenCtl.failed') : on ? undefined : t('screenCtl.off', { name })}
    >
      {where && (
        <p className="nx-set-hint" data-kind="warn">
          {t(where === 'unavailable' ? 'screenCtl.unavailable' : 'screenCtl.needsProgram')}
        </p>
      )}
      <Toggle
        label={t('screenCtl.label', { name })}
        checked={on}
        hint={t('screenCtl.hint', { name })}
        fold
        onChange={(next) => {
          setOn(next);
          setNote(null);
          void ipc.invoke('voice-beta:save-config', { screen: next ? 'claude' : 'off' }).then((r) => {
            if (r && r.ok === true) {
              setOn(r.screen?.aim === 'claude');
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
