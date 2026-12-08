import { useEffect, useId, useState } from 'react';
import { listCameras, readSavedCamera, saveCamera, type CameraDevice, type SavedCamera } from '../../services/camera';
import { ft } from './faceStrings';

/**
 * Which camera to use, saved under the key the classic interface uses for the same choice.
 * "Automatic" means the first real webcam; a phone, virtual or infrared camera is used only when
 * it is chosen here. Listing cameras does not turn one on.
 */
export function CameraSelect({ storageKey, label, onChange }: { storageKey: string; label: string; onChange?: (saved: SavedCamera | null) => void }) {
  const id = useId();
  const [devices, setDevices] = useState<CameraDevice[] | null>(null);
  const [saved, setSaved] = useState<SavedCamera | null>(() => readSavedCamera(storageKey));

  useEffect(() => {
    let alive = true;
    const read = () => void listCameras().then((list) => alive && setDevices(list));
    read();
    const media = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
    media?.addEventListener?.('devicechange', read);
    return () => {
      alive = false;
      media?.removeEventListener?.('devicechange', read);
    };
  }, []);

  const list = devices ?? [];
  const hit = saved ? list.find((d) => d.id === saved.id) || list.find((d) => Boolean(saved.label) && d.label === saved.label) : null;
  const name = (d: CameraDevice) => (d.kind === 'virtual' ? ft('cam.virtual', { name: d.label }) : d.kind === 'infrared' ? ft('cam.infrared', { name: d.label }) : d.label);

  const choose = (value: string) => {
    const device = list.find((d) => d.id === value);
    const next = device ? { id: device.id, label: device.label } : null;
    saveCamera(storageKey, next);
    setSaved(next);
    onChange?.(next);
  };

  return (
    <label className="nx-field nx-cam-select" htmlFor={id}>
      <span className="nx-set-label">{label}</span>
      <select id={id} className="nx-input" value={hit ? hit.id : saved ? '__gone' : ''} onChange={(e) => choose(e.target.value)}>
        <option value="">{ft('cam.auto')}</option>
        {saved && !hit && (
          <option value="__gone" disabled>
            {ft('cam.gone', { name: saved.label || ft('cam.unnamed') })}
          </option>
        )}
        {list
          .filter((d) => d.id)
          .map((d) => (
            <option key={d.id} value={d.id}>
              {name(d)}
            </option>
          ))}
      </select>
      {devices !== null && list.length === 0 && <span className="nx-set-hint">{ft('cam.none')}</span>}
    </label>
  );
}
