import { useState } from 'react';
import { readLane, saveLane, useLane, type Lane } from '../../services/lane';
import { lx } from './strings';
import '../../styles/lane.css';

const LANES: readonly { id: Lane; label: 'lane.new' | 'lane.classic'; hint: 'lane.newHint' | 'lane.classicHint' }[] = [
  { id: 'new', label: 'lane.new', hint: 'lane.newHint' },
  { id: 'classic', label: 'lane.classic', hint: 'lane.classicHint' },
];

/**
 * The new / classic voice switch. It reads and saves the same value as the switch of the classic
 * interface (services/lane.ts), so the two always agree. What each lane does in this interface is
 * said next to it by the caller (the home screen's status line, the Settings group).
 */
export function LaneSwitch({ disabled = false }: { disabled?: boolean }) {
  const lane = useLane();
  const [error, setError] = useState('');

  const pick = (next: Lane) => {
    if (next === readLane()) return;
    setError(saveLane(next) ? '' : lx('lane.notSaved'));
  };

  return (
    <div className="nx-lane">
      <div className="nx-lane-switch" role="radiogroup" aria-label={lx('lane.group')} data-lane={lane} data-tour="voice-lane">
        {LANES.map((item, index) => (
          <button
            key={item.id}
            type="button"
            role="radio"
            aria-checked={lane === item.id}
            tabIndex={lane === item.id ? 0 : -1}
            data-tour={item.id === 'new' ? 'lane-new' : 'lane-classic'}
            title={lx(item.hint)}
            disabled={disabled}
            onClick={() => pick(item.id)}
            onKeyDown={(e) => {
              // Arrow keys move the choice, as in any radio group.
              if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
              e.preventDefault();
              const other = LANES[(index + 1) % LANES.length];
              pick(other.id);
              (e.currentTarget.parentElement?.querySelector(`[data-tour="lane-${other.id}"]`) as HTMLElement | null)?.focus();
            }}
          >
            <span className="nx-lane-dot" aria-hidden="true" />
            {lx(item.label)}
          </button>
        ))}
      </div>
      {error && (
        <p className="nx-lane-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
