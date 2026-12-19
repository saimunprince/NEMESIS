import { Icon } from '../../components/Icon';
import { chipView, type IdentityStatus } from './logic';
import { pt } from './strings';
import '../../styles/people.css';

/**
 * Who Jarvis is dealing with, beside the privacy flags. Shown only while People is on, and it says
 * only what the main process last reported: a name when someone is recognised at the screen, else
 * "Not sure who", "Unknown" or "Guest"; a tick when they are proven; after a microphone, who is
 * speaking when that is someone else (the spoken side, `status.heard`); a warning colour on a
 * conflict, a voice nobody can tell or an unknown face. Pressing it opens Settings → People.
 */
export function IdentityChip({ status, onOpen }: { status: IdentityStatus | null; onOpen: () => void }) {
  const view = chipView(status);
  if (!view) return null;
  return (
    <button type="button" className="nx-flag nx-idchip" data-on="true" data-tone={view.warn ? 'warn' : view.proven ? 'good' : undefined} title={view.title} aria-label={view.title} onClick={onOpen}>
      <Icon name="person" size={12} />
      <span>{view.text}</span>
      {view.speaking && (
        <span className="nx-idchip-voice">
          <Icon name="mic" size={12} />
          <span>{view.speaking}</span>
        </span>
      )}
      {view.proven && (
        <span className="nx-idchip-proven" title={pt('people.proven')}>
          <Icon name="check" size={12} />
        </span>
      )}
    </button>
  );
}
