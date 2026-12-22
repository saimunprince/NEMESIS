import { useEffect, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import { Group, Toggle } from '../settings/ui';
import type { AskFeatureStatus } from './protocol';
import { ax, keysLabel, type AskKey } from './strings';

type Which = 'area' | 'cursor';

/** What the row says under its switch: the shortcut, or why it is not held. */
export function shortcutLine(status: AskFeatureStatus | null): string {
  if (!status || !status.on) return '';
  const keys = keysLabel(status.shortcut.accelerator);
  const conflict = status.shortcut.conflict;
  if (conflict) return ax(`set.conflict.${conflict}` as AskKey, keys);
  return status.shortcut.registered ? ax('set.keys', keys) : '';
}

function useFeature(ipc: IpcClient, which: Which) {
  const [status, setStatus] = useState<AskFeatureStatus | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    void ipc.invoke(which === 'area' ? 'ask-area:get' : 'ask-cursor:get').then((r) => {
      if (live && r && r.ok && 'shortcut' in r) setStatus(r);
    });
    return () => {
      live = false;
    };
  }, [ipc, which]);
  const set = async (on: boolean) => {
    setError('');
    const r = await ipc.invoke(which === 'area' ? 'ask-area:set' : 'ask-cursor:set', { on });
    if (r && r.ok && 'shortcut' in r) setStatus(r);
    else setError(r && !r.ok && r.code === 'locked' ? ax('set.locked') : ax('set.failed'));
  };
  return { status, error, set };
}

/**
 * Settings > Interface > Ask from anywhere: plan R2 (ask about an area of the screen) and plan R8
 * (ask beside the mouse), each its own switch, off by default. Hidden until main answers.
 */
export function AskSettingsGroup({ ipc }: { ipc: IpcClient }) {
  const area = useFeature(ipc, 'area');
  const cursor = useFeature(ipc, 'cursor');
  if (!area.status && !cursor.status) return null;
  const areaKeys = keysLabel(area.status?.shortcut.accelerator ?? '');
  const cursorKeys = keysLabel(cursor.status?.shortcut.accelerator ?? '');
  return (
    <Group title={ax('set.title')}>
      {area.status && (
        <>
          <Toggle label={ax('set.areaLabel')} checked={area.status.on} onChange={(on) => void area.set(on)} hint={ax('set.areaHint', areaKeys)} />
          {shortcutLine(area.status) && <p className="nx-set-hint" role="status">{shortcutLine(area.status)}</p>}
          {area.error && (
            <p className="nx-set-status" data-kind="error" role="alert">
              {area.error}
            </p>
          )}
        </>
      )}
      {cursor.status && (
        <>
          <Toggle label={ax('set.cursorLabel')} checked={cursor.status.on} onChange={(on) => void cursor.set(on)} hint={ax('set.cursorHint', cursorKeys)} />
          {shortcutLine(cursor.status) && <p className="nx-set-hint" role="status">{shortcutLine(cursor.status)}</p>}
          {cursor.error && (
            <p className="nx-set-status" data-kind="error" role="alert">
              {cursor.error}
            </p>
          )}
        </>
      )}
    </Group>
  );
}
