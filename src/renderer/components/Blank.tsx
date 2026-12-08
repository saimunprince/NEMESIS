import type { ReactNode } from 'react';
import { Icon, type IconName } from './Icon';

/** An empty place on a page: a quiet mark and one line saying what goes here and how to start. */
export function Blank({ icon, children, compact }: { icon: IconName; children: ReactNode; compact?: boolean }) {
  return (
    <div className="nx-blank" data-compact={compact ? 'true' : undefined}>
      <span className="nx-blank-mark" aria-hidden="true">
        <Icon name={icon} size={compact ? 18 : 24} />
      </span>
      <p className="nx-set-empty">{children}</p>
    </div>
  );
}
