import { Icon } from '../../components/Icon';
import { tx } from './Explore';
import '../../styles/explore.css';

/** The top bar's way into the Explore tour (and the control the tour's own "replay" stop points at). */
export function ExploreButton({ onOpen, open = false }: { onOpen: () => void; open?: boolean }) {
  return (
    <button type="button" className="nx-btn nx-btn-ghost nx-explore-btn" data-tour="explore" aria-label={tx('explore.button')} aria-haspopup="dialog" aria-expanded={open} title={tx('explore.buttonHint')} onClick={onOpen}>
      <Icon name="spark" size={15} />
      <span>{tx('explore.button')}</span>
    </button>
  );
}
