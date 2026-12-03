import { useEffect, useState } from 'react';
import { t } from '../i18n';
import { Icon } from './Icon';

const clockFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

/** The local time, refreshed every 20 s. */
function Clock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 20_000);
    return () => clearInterval(timer);
  }, []);
  return (
    <time className="nx-clock" dateTime={now.toISOString()}>
      {clockFmt.format(now)}
    </time>
  );
}

export function TopBar({ onSettings, onClassic, switching }: { onSettings: () => void; onClassic: () => void; switching: boolean }) {
  const [logoOk, setLogoOk] = useState(true);
  return (
    <header className="nx-topbar">
      <div className="nx-brand">
        {logoOk && <img className="nx-brand-mark" src="../logo_withoutbackground.png" alt="" width={26} height={26} onError={() => setLogoOk(false)} />}
        <span className="nx-brand-name">{t('app.name')}</span>
        <span className="nx-tag">{t('app.preview')}</span>
      </div>
      <Clock />
      <div className="nx-topbar-actions">
        <button type="button" className="nx-btn nx-btn-ghost" onClick={onClassic} disabled={switching} title={t('header.classicHint')}>
          <Icon name="back" size={16} />
          <span>{t('header.classic')}</span>
        </button>
        <button type="button" className="nx-icon-btn" onClick={onSettings} aria-label={t('header.settings')} title={t('header.settings')}>
          <Icon name="gear" />
        </button>
      </div>
    </header>
  );
}
