import { errorText, savedNote } from './logic';
import { Group, SaveStatus, Toggle, useSaveState } from './ui';
import type { VoiceConfigApi } from './useVoiceConfig';
import { att } from './attachedStrings';

/**
 * Plan I11: one switch, off by default and saved on its own. On: the chat box also offers tables,
 * workbooks, slide decks and more sound kinds, and the engine reads them (jarvis_voice/attached.py).
 */
export function AttachedFilesGroup({ voice, conversationLive }: { voice: VoiceConfigApi; conversationLive: boolean }) {
  const state = useSaveState();
  const config = voice.config;

  const save = async (on: boolean) => {
    state.saving();
    const result = await voice.save({ attachedFiles: on });
    if (result.ok) state.saved(savedNote(conversationLive));
    else state.failed(errorText(result));
  };

  return (
    <Group title={att('title')}>
      <Toggle label={att('label')} checked={config?.attachedFiles === true} onChange={(on) => void save(on)} disabled={state.busy || !config} hint={att('hint')} />
      <SaveStatus state={state.state} />
    </Group>
  );
}
