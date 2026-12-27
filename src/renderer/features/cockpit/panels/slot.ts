import type { PanelPlace } from '../../../components/cockpit/Panel';

/** Where the cockpit puts a panel; every panel kind takes it as is. */
export interface Slot {
  place: PanelPlace;
  side?: 'left' | 'right';
  yaw?: number;
  pitch?: number;
  origin?: { x: number; y: number };
  still?: boolean;
  onClose?: () => void;
  /** The content is not real: the amber tag with this text is shown (plan row U25). */
  demo?: string;
}
