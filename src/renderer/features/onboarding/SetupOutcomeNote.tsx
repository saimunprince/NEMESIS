import { t, type MessageKey } from '../../i18n';
import type { SetupOutcome } from './logic';

/**
 * D7: setup ended with a new language, so the window loaded again before the setup screen could
 * say which parts were not saved. The app says it here, once, on the page that came next.
 */
export function SetupOutcomeNote({ failed, onClose }: { failed: SetupOutcome['failed']; onClose: () => void }) {
  if (!failed.length) return null;
  return (
    <div className="nx-safe-mode nx-setup-outcome" role="alert">
      <p className="nx-safe-mode-text">{t('onb.partFailed', { parts: failed.map((p) => t(`onb.part.${p}` as MessageKey)).join(', ') })}</p>
      <div className="nx-safe-mode-actions">
        <button type="button" className="nx-btn" onClick={onClose}>
          {t('memRecover.ok')}
        </button>
      </div>
    </div>
  );
}
