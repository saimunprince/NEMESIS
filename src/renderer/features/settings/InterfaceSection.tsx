import { useState } from 'react';
import { motionPreference, setMotionPreference, systemReducedMotion } from '../../services/motion';
import { Group, Section, Toggle } from './ui';

interface Props {
  onClassic: () => void;
  switching: boolean;
  switchError: string | null;
}

/** Which interface to use, and calmer motion. */
export function InterfaceSection({ onClassic, switching, switchError }: Props) {
  const [reduce, setReduce] = useState(motionPreference);
  const system = systemReducedMotion();
  return (
    <Section id="nx-set-interface" title="Interface" intro="How Jarvis looks on this PC.">
      <Group title="Interface" hint="Everything you set up stays the same in both interfaces.">
        <p className="nx-set-current">
          <span className="nx-micro">In use</span> New interface <span className="nx-tag">Preview</span>
        </p>
        <button type="button" className="nx-btn" onClick={onClassic} disabled={switching}>
          {switching ? 'Switching…' : 'Switch to the classic interface'}
        </button>
        {switchError && (
          <p className="nx-set-status" data-kind="error" role="alert">
            Could not switch: {switchError}
          </p>
        )}
      </Group>
      <Group title="Motion">
        <Toggle
          label="Reduce motion"
          checked={reduce || system}
          disabled={system}
          onChange={(on) => {
            setReduce(on);
            setMotionPreference(on);
          }}
          hint={system ? 'Windows already asks apps for less animation, so motion stays reduced.' : 'The core holds still and panels stop sliding. Works right away.'}
        />
      </Group>
    </Section>
  );
}
