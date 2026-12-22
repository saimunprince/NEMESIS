import { t } from '../../../i18n';
import { Icon } from '../../../components/Icon';

/** A saved panel whose type this build does not know: shown, never dropped. */
export function UnknownPanel({ type }: { type: string }) {
  return (
    <div className="nx-ws-emptybox">
      <Icon name="alert" size={24} />
      <p>{t('ws.unknownPanel', { type })}</p>
    </div>
  );
}
