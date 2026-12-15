import { useEffect, useId, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import { t } from '../../i18n';
import { cleanName, DEFAULT_NAME } from '../../i18n/name';
import { SaveStatus, useSaveState } from './ui';

/** Plan R9: the assistant's name, one setting. Saving a new name reloads the window (like a new language). */
export function AssistantNameControl({ ipc }: { ipc: IpcClient }) {
  const inputId = useId();
  const [saved, setSaved] = useState('');
  const [value, setValue] = useState('');
  const save = useSaveState();

  useEffect(() => {
    let live = true;
    void ipc.invoke('assistant-name:get').then((res) => {
      if (live && res && res.ok) {
        setSaved(res.name);
        setValue(res.name);
      }
    });
    return () => {
      live = false;
    };
  }, [ipc]);

  const wanted = value.trim() === '' ? DEFAULT_NAME : cleanName(value);
  const submit = async (next: string) => {
    if (!next) {
      save.failed(t('iface.nameBad'));
      return;
    }
    save.saving();
    const res = await ipc.invoke('assistant-name:set', { name: next });
    if (!res.ok) {
      save.failed(res.code === 'bad_name' ? t('iface.nameBad') : t('iface.nameNotSaved'));
      return;
    }
    setSaved(res.name);
    setValue(res.name);
    save.saved(res.changed ? t('iface.nameSaved') : t('iface.nameSame'));
  };

  return (
    <form
      className="nx-name-row"
      onSubmit={(e) => {
        e.preventDefault();
        void submit(wanted);
      }}
    >
      <label htmlFor={inputId} className="nx-visually-hidden">
        {t('iface.name')}
      </label>
      <input id={inputId} className="nx-input" value={value} maxLength={24} spellCheck={false} onChange={(e) => setValue(e.target.value)} placeholder={DEFAULT_NAME} />
      <button type="submit" className="nx-btn nx-btn-primary nx-btn-small" disabled={save.busy || !saved || wanted === saved}>
        {t('iface.nameSave')}
      </button>
      {saved && saved !== DEFAULT_NAME && (
        <button type="button" className="nx-btn nx-btn-small" disabled={save.busy} onClick={() => void submit(DEFAULT_NAME)}>
          {t('iface.nameReset', { factory: DEFAULT_NAME })}
        </button>
      )}
      <SaveStatus state={save.state} />
    </form>
  );
}
