import { useImagesRunning } from '../../services/imageActivity';
import { imagesText } from './strings';

/**
 * The privacy strip's "Sending a picture request to Google" flag: on for exactly as long as the
 * engine's make_image / edit_image runs (services/imageActivity.ts), off otherwise (not drawn).
 */
export function ImageFlag() {
  const running = useImagesRunning();
  if (running === 0) return null;
  return (
    <span className="nx-flag" data-on="true" data-tone="warn" title={imagesText('images.flagHint')} data-testid="image-flag">
      <span className="nx-flag-dot" aria-hidden="true" />
      {imagesText('images.flag')}
    </span>
  );
}
