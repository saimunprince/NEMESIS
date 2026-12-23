import { useCallback, useEffect, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import type { OsPermission, OsPermissionId, OsPermissionState } from '../../types/ipc';
import { Group, LoadError } from './ui';
import { mpt, type MacPermissionKey } from './macPermissionStrings';

export { MAC_PERMISSIONS_BN, MAC_PERMISSIONS_EN, mpt } from './macPermissionStrings';

const ORDER: readonly OsPermissionId[] = ['microphone', 'screen', 'accessibility', 'camera', 'automation', 'inputMonitoring'];
const STATES: readonly OsPermissionState[] = ['granted', 'denied', 'not-determined', 'not-granted', 'restricted', 'unknown', 'cannot-check'];

type Loaded = { applies: false } | { applies: true; permissions: Partial<Record<OsPermissionId, OsPermission>> };

/** The answer of `platform:permissions` when it is one; null when it cannot be read. */
export function readOsPermissions(raw: unknown): Loaded | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as { ok?: unknown; applies?: unknown; permissions?: unknown };
  if (r.ok !== true || typeof r.applies !== 'boolean') return null;
  if (!r.applies) return { applies: false };
  const src = r.permissions && typeof r.permissions === 'object' ? (r.permissions as Record<string, Partial<OsPermission>>) : {};
  const permissions: Partial<Record<OsPermissionId, OsPermission>> = {};
  for (const id of ORDER) {
    const p = src[id];
    if (!p || typeof p !== 'object') continue;
    const state = STATES.includes(p.state as OsPermissionState) ? (p.state as OsPermissionState) : 'unknown';
    permissions[id] = { state, label: String(p.label ?? ''), neededFor: String(p.neededFor ?? ''), fix: String(p.fix ?? ''), canRead: p.canRead === true, canAsk: p.canAsk === true };
  }
  return { applies: true, permissions };
}

/**
 * Settings → Safety: each macOS privacy permission, its state as macOS reports it, and the two
 * things the user can do: Ask (macOS shows its own prompt; nothing is granted from here) and
 * Open System Settings. Shows nothing off macOS. Nothing is asked until the user presses Ask.
 */
export function MacPermissionsGroup({ ipc }: { ipc: IpcClient }) {
  const [state, setState] = useState<Loaded | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<OsPermissionId | null>(null);
  const [note, setNote] = useState<{ id: OsPermissionId; text: string; error: boolean } | null>(null);

  const load = useCallback(async () => {
    setFailed(false);
    const raw: unknown = await ipc.invoke('platform:permissions').catch(() => null);
    const result = readOsPermissions(raw);
    setState(result);
    // Only a failure the main process reported (a platform contract code such as
    // PLATFORM_RESTRICTION) is shown. With no answer at all (no bridge, no handler) there is no
    // sign that this is a Mac, so nothing is shown.
    const code = raw && typeof raw === 'object' ? (raw as { ok?: unknown; code?: unknown }) : null;
    setFailed(result === null && code?.ok === false && typeof code.code === 'string' && /^[A-Z_]+$/.test(code.code));
  }, [ipc]);

  useEffect(() => {
    void load();
  }, [load]);

  const name = (id: OsPermissionId) => mpt(`name.${id}` as MacPermissionKey);

  const ask = async (id: OsPermissionId) => {
    setBusy(id);
    setNote(null);
    const r = await ipc.invoke('platform:permission-request', { id }).catch(() => null);
    if (r && r.ok === true) setNote({ id, text: mpt('nowGranted', { name: name(id) }), error: false });
    else if (r && r.code === 'PLATFORM_RESTRICTION') setNote({ id, text: mpt('cannotAsk', { name: name(id) }), error: true });
    else setNote({ id, text: mpt('stillDenied', { name: name(id) }), error: true });
    setBusy(null);
    await load();
  };

  const open = async (id: OsPermissionId) => {
    setNote(null);
    const r = await ipc.invoke('platform:permission-settings', { id }).catch(() => null);
    if (!r || r.ok !== true) setNote({ id, text: mpt('openFailed'), error: true });
  };

  // Off macOS, and while the first answer is on its way: nothing (no flash of a group that does not apply).
  if (state && !state.applies) return null;
  if (!state && !failed) return null;
  return (
    <Group title={mpt('title')} hint={mpt('intro')}>
      {!state && failed && <LoadError text={mpt('failed')} onRetry={() => void load()} />}
      {state?.applies &&
        ORDER.filter((id) => state.permissions[id]).map((id) => {
          const p = state.permissions[id] as OsPermission;
          return (
            <div key={id} className="nx-set-row" data-mac-permission={id} data-state={p.state}>
              <p className="nx-set-current">
                <span className="nx-micro">{name(id)}</span> <span data-kind={p.state === 'granted' ? undefined : 'error'}>{mpt(`state.${p.state}` as MacPermissionKey)}</span>
              </p>
              <p className="nx-set-hint">{mpt(`for.${id}` as MacPermissionKey)}</p>
              {p.state !== 'granted' && (
                <p>
                  {p.canAsk && (
                    <button type="button" className="nx-btn" onClick={() => void ask(id)} disabled={busy !== null}>
                      {busy === id ? mpt('asking') : mpt('ask')}
                    </button>
                  )}{' '}
                  <button type="button" className="nx-btn" onClick={() => void open(id)} disabled={busy !== null}>
                    {mpt('open')}
                  </button>
                </p>
              )}
              {note?.id === id && (
                <p className="nx-set-hint" data-kind={note.error ? 'error' : undefined} role="status">
                  {note.text}
                </p>
              )}
            </div>
          );
        })}
    </Group>
  );
}
