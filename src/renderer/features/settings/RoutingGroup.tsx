import { Select } from '../../components/Select';
import { t } from '../../i18n';
import { brainLabel, errorText, savedNote } from './logic';
import { Group, SaveStatus, Toggle, useSaveState } from './ui';
import type { VoiceConfigApi } from './useVoiceConfig';

/**
 * Plan I10: which brain does which kind of work. Two settings, both off by default, each saved on
 * its own:
 *  - the strong brain: one of the saved spare brains, tried first for planning and research work
 *    (engine brain_ladder.route("research")); '' = the usual order;
 *  - meeting summaries on the local brain first (engine route "summary").
 * Only the saved ladder is offered, so a brain that is not set up can never be picked.
 */
export function RoutingGroup({ voice, conversationLive }: { voice: VoiceConfigApi; conversationLive: boolean }) {
  const strong = useSaveState();
  const summary = useSaveState();
  const config = voice.config;
  const spares = config?.fallback ?? [];
  const chosen = config?.strongBrain && spares.includes(config.strongBrain) ? config.strongBrain : '';

  const saveStrong = async (name: string) => {
    strong.saving();
    const result = await voice.save({ strongBrain: name });
    if (result.ok) strong.saved(savedNote(conversationLive));
    else strong.failed(errorText(result));
  };
  const saveSummary = async (on: boolean) => {
    summary.saving();
    const result = await voice.save({ summaryLocal: on });
    if (result.ok) summary.saved(savedNote(conversationLive));
    else summary.failed(errorText(result));
  };

  return (
    <Group title={t('route.title')}>
      <label className="nx-set-label" htmlFor="nx-brain-strong">
        {t('route.strong.label')}
      </label>
      <Select
        id="nx-brain-strong"
        value={chosen}
        onChange={(name) => void saveStrong(name)}
        disabled={strong.busy || !config || spares.length === 0}
        aria-describedby="nx-brain-strong-hint"
        options={[{ value: '', label: t('route.strong.none') }, ...spares.map((name) => ({ value: name, label: brainLabel(name) }))]}
      />
      <p id="nx-brain-strong-hint" className="nx-set-hint">
        {spares.length === 0 ? t('route.strong.noSpares') : t('route.strong.hint')}
      </p>
      <SaveStatus state={strong.state} />
      <Toggle
        label={t('route.summary.label')}
        checked={config?.summaryLocal === true}
        onChange={(on) => void saveSummary(on)}
        disabled={summary.busy || !config}
        hint={t('route.summary.hint')}
        fold
      />
      <SaveStatus state={summary.state} />
    </Group>
  );
}
