import { useLane } from '../../services/lane';
import { providerName } from '../../hooks/useDashboard';
import type { IpcClient } from '../../services/ipc';
import { LaneSwitch } from './LaneSwitch';
import { DeskStatus } from './DeskStatus';
import { lx } from './strings';
import { withName } from '../../i18n/name';
import '../../styles/lane.css';

/** The part of the voice settings (voice-beta:get-config) this group shows. */
interface BrainConfig {
  mode?: string;
  provider?: string;
  models?: Record<string, string | undefined>;
}

/** Where PC jobs run, from the saved settings; null when they do not say. */
export function brainLine(config: BrainConfig | null | undefined): string | null {
  if (!config) return null;
  if (config.mode === 'cloud') return withName('Jarvis Cloud');
  const provider = typeof config.provider === 'string' ? config.provider : '';
  if (!provider) return null;
  const model = config.models?.[provider];
  return model ? `${providerName(provider)} · ${model}` : providerName(provider);
}

/**
 * Settings → Voice: the new / classic choice, what each lane does, and where PC jobs run.
 */
export function LaneSettings({ ipc, config }: { ipc: IpcClient; config?: BrainConfig | null }) {
  const lane = useLane();
  const brain = brainLine(config);
  return (
    <div className="nx-set-group nx-lane-set">
      <h4 className="nx-micro nx-set-group-title">{lx('lane.settingsTitle')}</h4>
      <p className="nx-set-hint">{lx('lane.settingsIntro')}</p>
      <LaneSwitch />
      <dl className="nx-lane-about">
        <div data-on={lane === 'new' ? 'true' : undefined}>
          <dt>{lx('lane.new')}</dt>
          <dd>
            {lx('lane.newHint')}
            <span className="nx-lane-here">{lx('lane.newHere')}</span>
          </dd>
        </div>
        <div data-on={lane === 'classic' ? 'true' : undefined}>
          <dt>{lx('lane.classic')}</dt>
          <dd>
            {lx('lane.classicHint')}
            <span className="nx-lane-here">{lx('lane.classicHere')}</span>
          </dd>
        </div>
      </dl>
      {lane === 'classic' && <DeskStatus ipc={ipc} />}
      <p className="nx-lane-brain">
        <span className="nx-set-label">{lx('lane.brain')}</span> <strong>{brain ?? lx('lane.brainUnknown')}</strong>
      </p>
      <p className="nx-set-hint">{lx('lane.brainHint')}</p>
    </div>
  );
}
