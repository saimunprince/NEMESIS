import { useEffect, useState } from 'react';
import { t } from '../../i18n';
import type { IpcClient } from '../../services/ipc';
import { SaveStatus, Segmented, useSaveState } from './ui';

type Mode = 'auto' | 'en' | 'bn';

/**
 * The language of Jarvis and of this interface (`language:get` / `language:set`, the setting the
 * classic interface uses too). A real change makes the main process reload the window.
 * Used by Settings → Interface and by the profile panel.
 */
export function LanguageControl({ ipc }: { ipc: IpcClient }) {
  const [lang, setLang] = useState<Mode | undefined>(undefined);
  const save = useSaveState();

  useEffect(() => {
    let live = true;
    void ipc.invoke('language:get').then((r) => {
      if (live) setLang(r && (r.mode === 'en' || r.mode === 'bn' || r.mode === 'auto') ? (r.mode as Mode) : 'auto');
    });
    return () => {
      live = false;
    };
  }, [ipc]);

  const pick = async (mode: Mode) => {
    const before = lang;
    setLang(mode);
    save.saving();
    const r = await ipc.invoke('language:set', { mode });
    if (!r || r.success !== true) {
      setLang(before);
      return save.failed(t('iface.langNotSaved'));
    }
    save.saved(r.changed ? t('iface.langReloading') : t('common.saved'));
  };

  return (
    <>
      <Segmented
        label={t('iface.languageLabel')}
        value={lang}
        disabled={lang === undefined || save.busy}
        onChange={(v) => void pick(v)}
        choices={[
          { value: 'en', label: t('onb.langEn'), hint: t('onb.langEnHint') },
          { value: 'bn', label: t('onb.langBn'), hint: t('onb.langBnHint') },
          { value: 'auto', label: t('onb.langAuto'), hint: t('onb.langAutoHint') },
        ]}
      />
      <SaveStatus state={save.state} />
    </>
  );
}
