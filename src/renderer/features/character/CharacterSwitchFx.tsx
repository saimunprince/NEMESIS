import { useEffect, useState } from 'react';
import { RECAST_FOLD_MS, RECAST_OPEN_MS, onRecast, onRecastDone, type RecastDetail } from '../../services/recast';
import { t } from '../../i18n';
import '../../styles/character-switch.css';

type Phase = 'fold' | 'open';

/**
 * The switch on screen when a character is changed in the conversation (services/recast.ts). It is
 * the orb's own: the orb folds into a point of light, the new character is put in while it is folded
 * (the orb is rebuilt in the new look), and it opens out again. The phase is set on the root
 * (data-recast) for the stylesheet; one small line says who is coming. Works for every character.
 * If the switch fails, the same orb opens out again.
 */
export function CharacterSwitchFx() {
  const [shown, setShown] = useState<{ detail: RecastDetail; phase: Phase; key: number } | null>(null);

  useEffect(() => {
    const root = document.documentElement;
    let n = 0;
    let openTimer: ReturnType<typeof setTimeout> | null = null;
    let endTimer: ReturnType<typeof setTimeout> | null = null;
    const clear = () => {
      if (openTimer) clearTimeout(openTimer);
      if (endTimer) clearTimeout(endTimer);
      openTimer = endTimer = null;
    };
    const open = (detail: RecastDetail, key: number) => {
      if (key !== n) return;
      clear();
      root.dataset.recast = 'open';
      setShown({ detail, phase: 'open', key });
      endTimer = setTimeout(() => {
        if (key !== n) return;
        delete root.dataset.recast;
        setShown(null);
      }, RECAST_OPEN_MS + 150);
    };
    const offStart = onRecast((detail) => {
      const key = ++n;
      clear();
      root.dataset.recast = 'fold';
      setShown({ detail, phase: 'fold', key });
      // The switch did not finish (refused, or slow): the orb opens out again anyway.
      openTimer = setTimeout(() => open(detail, key), RECAST_FOLD_MS + 1500);
    });
    const offDone = onRecastDone((detail) => open(detail, n));
    return () => {
      offStart();
      offDone();
      clear();
      delete root.dataset.recast;
    };
  }, []);

  if (!shown) return null;
  return (
    <div key={shown.key} className="nx-recast" data-phase={shown.phase} data-to={shown.detail.toGender} role="status" aria-live="polite">
      <span className="nx-recast-dot" aria-hidden="true" />
      {t('recast.caption', { name: shown.detail.toName })}
    </div>
  );
}
