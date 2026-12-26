import { useCallback, useEffect, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import type { DeviceList, DevicePermission, PhoneDevice, TrustedDevice } from '../../types/ipc';
import { deviceError, dx, type DeviceKey } from './deviceStrings';
import { Group, LoadError, Toggle } from './ui';
import './devices.css';

/**
 * Settings > Jarvis Remote > Linked devices (S03 / S04, docs/DEVICE_PROTOCOL.md): the phone that
 * waits for its code to be compared, the enrolled phones with their permissions and Revoke, and,
 * apart from them, the phones that get notifications with "Stop notifications" (today's behaviour).
 */

const isList = (v: unknown): v is DeviceList => Boolean(v && typeof v === 'object' && (v as DeviceList).ok === true && Array.isArray((v as DeviceList).devices));

const PERMISSION_ORDER: DevicePermission[] = ['talk', 'progress', 'send_photo', 'approve', 'settings', 'computer'];

function platformName(platform: string): string {
  return platform === 'web' || platform === 'android' || platform === 'ios' ? dx(`dev.platform.${platform}`) : platform;
}

/** "123 456": easier to read aloud and compare. */
export const spacedCode = (code: string) => (/^\d{6}$/.test(code) ? `${code.slice(0, 3)} ${code.slice(3)}` : code);

function when(at: number): string {
  if (!at) return '';
  try {
    return new Date(at).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  } catch {
    return '';
  }
}

function DeviceRow({ device, onChanged, onError, ipc }: { device: TrustedDevice; onChanged: () => void; onError: (text: string) => void; ipc: IpcClient }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);

  const setPermission = async (permission: DevicePermission, on: boolean) => {
    setBusy(true);
    const next = on ? [...device.permissions, permission] : device.permissions.filter((p) => p !== permission);
    const r = await ipc.invoke('devices:set-permissions', { deviceId: device.deviceId, permissions: next });
    setBusy(false);
    if (!r.ok) onError(deviceError(r as { code?: string }));
    onChanged();
  };

  const revoke = async () => {
    setBusy(true);
    const r = await ipc.invoke('devices:revoke', device.deviceId);
    setBusy(false);
    setAsking(false);
    if (!r.ok) onError(deviceError(r as { code?: string; revokedForNow?: boolean }));
    onChanged();
  };

  const seen = device.live ? dx('dev.live') : device.lastSeen && device.lastSeen > device.createdAt ? dx('dev.lastSeen', { when: when(device.lastSeen) }) : dx('dev.never');
  return (
    <li className="nx-device" data-device={device.deviceId}>
      <div className="nx-device-head">
        <strong className="nx-device-name">{device.name}</strong>
        <span className="nx-set-hint">
          {platformName(device.platform)} · {seen}
        </span>
      </div>
      <div className="nx-device-perms">
        {PERMISSION_ORDER.map((permission) => (
          <Toggle
            key={permission}
            label={dx(`dev.perm.${permission}` as DeviceKey)}
            checked={device.permissions.includes(permission)}
            // computer actions from a phone are reserved in v1: the switch stays off.
            disabled={busy || (permission === 'computer' && !device.permissions.includes('computer'))}
            hint={permission === 'computer' ? dx('dev.perm.computerNote') : undefined}
            onChange={(on) => void setPermission(permission, on)}
          />
        ))}
      </div>
      {!asking ? (
        <div className="nx-row-buttons">
          <button type="button" className="nx-btn nx-btn-small nx-btn-danger" disabled={busy} onClick={() => setAsking(true)}>
            {dx('dev.revoke')}
          </button>
        </div>
      ) : (
        <div className="nx-device-confirm" role="group">
          <p>{dx('dev.revokeAsk', { name: device.name })}</p>
          <div className="nx-row-buttons">
            <button type="button" className="nx-btn nx-btn-small nx-btn-danger" disabled={busy} onClick={() => void revoke()}>
              {dx('dev.revokeYes')}
            </button>
            <button type="button" className="nx-btn nx-btn-small" disabled={busy} onClick={() => setAsking(false)}>
              {dx('dev.cancel')}
            </button>
          </div>
        </div>
      )}
    </li>
  );
}

export function DevicesGroup({ ipc }: { ipc: IpcClient }) {
  const [list, setList] = useState<DeviceList | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [phones, setPhones] = useState<PhoneDevice[] | null>(null);
  // A read that failed is said, with a retry; signed out is not a failure (the phone section says to sign in).
  const [listFailed, setListFailed] = useState(false);
  const [phonesFailed, setPhonesFailed] = useState(false);

  const load = useCallback(async () => {
    const r = await ipc.invoke('devices:list');
    if (isList(r)) { setList(r); setListFailed(false); } else setListFailed(true);
  }, [ipc]);

  const loadPhones = useCallback(async () => {
    const r = await ipc.invoke('phone:devices');
    setPhones(r && r.ok === true && Array.isArray(r.devices) ? r.devices.filter((d) => d && typeof d.id === 'string' && d.id) : null);
    setPhonesFailed(Boolean(r && r.ok === false && (r as { code?: string }).code !== 'signed_out'));
  }, [ipc]);

  useEffect(() => {
    void load();
    void loadPhones();
    // A phone asked to link, or something changed elsewhere (revoke from another window, expiry).
    const off = ipc.on('devices:changed', () => void load());
    // A waiting enrolment expires on its own: look again now and then while this is open.
    const timer = setInterval(() => void load(), 15_000);
    return () => {
      off();
      clearInterval(timer);
    };
  }, [ipc, load, loadPhones]);

  const answer = async (yes: boolean) => {
    const pending = list?.pending;
    if (!pending) return;
    setBusy(true);
    setError('');
    const r = yes ? await ipc.invoke('devices:enrol-confirm', pending.deviceId) : await ipc.invoke('devices:enrol-reject', pending.deviceId);
    setBusy(false);
    if (!r.ok) setError(deviceError(r as { code?: string }));
    void load();
  };

  const stopNotifications = async (phone: PhoneDevice) => {
    setError('');
    const r = await ipc.invoke('phone:revoke', phone.id);
    if (!r.ok) setError(deviceError(r));
    void loadPhones();
  };

  const pending = list?.pending ?? null;
  const devices = list?.devices ?? [];
  return (
    <>
      <Group title={dx('dev.title')} hint={dx('dev.intro')} fold>
        {pending && (
          <div className="nx-device-pending" role="alert">
            <strong>{dx('dev.pending.title')}</strong>
            <p>
              {pending.name} ({platformName(pending.platform)})
            </p>
            {pending.replaces && <p className="nx-set-hint">{dx('dev.pending.replaces')}</p>}
            <p className="nx-device-code-row">
              <span>{dx('dev.pending.code')}</span>
              <strong className="nx-device-code" aria-label={pending.code.split('').join(' ')}>
                {spacedCode(pending.code)}
              </strong>
            </p>
            <p>{dx('dev.pending.ask')}</p>
            <div className="nx-row-buttons">
              <button type="button" className="nx-btn nx-btn-primary" disabled={busy} onClick={() => void answer(true)}>
                {dx('dev.pending.yes')}
              </button>
              <button type="button" className="nx-btn" disabled={busy} onClick={() => void answer(false)}>
                {dx('dev.pending.no')}
              </button>
            </div>
          </div>
        )}
        {!list && listFailed && <LoadError text={dx('dev.loadFailed')} onRetry={() => void load()} />}
        {list && !list.readable && <p className="nx-set-empty">{dx('dev.unreadable')}</p>}
        {list && list.readable && !list.protected && <p className="nx-set-empty">{dx('dev.unprotected')}</p>}
        {list && list.readable && !devices.length && (
          <>
            <p className="nx-set-empty">{dx('dev.none')}</p>
            <p className="nx-set-hint" data-relink="1">
              {dx('dev.relink')}
            </p>
          </>
        )}
        {devices.length > 0 && (
          <ul className="nx-device-list">
            {devices.map((device) => (
              <DeviceRow key={device.deviceId} device={device} ipc={ipc} onChanged={() => void load()} onError={setError} />
            ))}
          </ul>
        )}
        {error && (
          <p className="nx-set-hint" data-kind="error" role="alert">
            {error}
          </p>
        )}
      </Group>
      <Group title={dx('dev.notifyTitle')} hint={dx('dev.notifyHint')}>
        {!phones && phonesFailed && <LoadError text={dx('dev.notifyFailed')} onRetry={() => void loadPhones()} />}
        {phones && !phones.length && <p className="nx-set-empty">{dx('dev.notifyNone')}</p>}
        {phones && phones.length > 0 && (
          <ul className="nx-device-list">
            {phones.map((phone) => (
              <li key={phone.id} className="nx-set-inline" data-notify={phone.id}>
                <span>{phone.label || phone.name || phone.id}</span>
                <button type="button" className="nx-btn nx-btn-small" onClick={() => void stopNotifications(phone)}>
                  {dx('dev.notifyStop')}
                </button>
              </li>
            ))}
          </ul>
        )}
      </Group>
    </>
  );
}
