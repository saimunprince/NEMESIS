import { useCallback, useEffect, useState } from 'react';
import type { IpcClient } from '../../services/ipc';
import type { ConfigPatch, ConfigResult, VoiceConfig } from '../../types/ipc';
import { errorText } from './logic';

/** The voice settings (voice-beta:get-config), shared by the keys, brain, voice and safety sections. */
export function useVoiceConfig(ipc: IpcClient) {
  const [config, setConfig] = useState<VoiceConfig | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setError(null);
    const result = await ipc.invoke('voice-beta:get-config');
    if (result && result.ok === true) setConfig(result);
    else setError(errorText(result));
    return result;
  }, [ipc]);

  useEffect(() => {
    void reload();
  }, [reload]);

  /** Save a patch; on success the screen shows what the main process now holds. */
  const save = useCallback(
    async (patch: ConfigPatch): Promise<ConfigResult> => {
      const result = await ipc.invoke('voice-beta:save-config', patch);
      if (result && result.ok === true) setConfig(result);
      return result;
    },
    [ipc],
  );

  return { config, error, reload, save };
}

export type VoiceConfigApi = ReturnType<typeof useVoiceConfig>;
