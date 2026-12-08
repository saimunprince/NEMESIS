import { useEffect, useState } from 'react';
import { language, t } from '../i18n';
import { Icon, type IconName } from './Icon';
import { VersionButton } from '../features/whatsnew/WhatsNew';

const clockFmt = new Intl.DateTimeFormat(language() === 'bn' ? 'bn-BD' : undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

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

export type PageId = 'visual' | 'world' | 'notes' | 'todos' | 'memory' | 'skills' | 'character' | 'status';

const PAGES: readonly { id: PageId; icon: IconName; label: () => string }[] = [
  { id: 'visual', icon: 'visual', label: () => t('nav.visual') },
  { id: 'world', icon: 'globe', label: () => t('nav.world') },
  { id: 'notes', icon: 'note', label: () => t('nav.notes') },
  { id: 'todos', icon: 'todo', label: () => t('nav.todos') },
  { id: 'memory', icon: 'memory', label: () => t('nav.memory') },
  { id: 'skills', icon: 'skill', label: () => t('nav.skills') },
  { id: 'character', icon: 'person', label: () => t('nav.character') },
  { id: 'status', icon: 'pulse', label: () => t('nav.status') },
];

export function TopBar({ onSettings, onClassic, switching, page, onPage, status, extra }: { onSettings: () => void; onClassic: () => void; switching: boolean; page?: PageId | null; onPage?: (page: PageId) => void; status?: React.ReactNode; extra?: React.ReactNode }) {
  const [logoOk, setLogoOk] = useState(true);
  return (
    <header className="nx-topbar">
      <div className="nx-brand">
        {logoOk && <img className="nx-brand-mark" src="../logo_withoutbackground.png" alt="" width={26} height={26} onError={() => setLogoOk(false)} />}
        <span className="nx-brand-name">{t('app.brand')}</span>
        <span className="nx-tag">{t('app.preview')}</span>
        {/* The app's version; pressing it opens "What's new". */}
        <VersionButton />
      </div>
      {onPage && (
        <nav className="nx-topnav" aria-label={t('nav.label')}>
          {PAGES.map((p) => (
            <button key={p.id} type="button" className="nx-topnav-item" data-page={p.id} aria-current={page === p.id ? 'page' : undefined} onClick={() => onPage(p.id)} title={p.label()}>
              <Icon name={p.icon} size={15} />
              <span>{p.label()}</span>
            </button>
          ))}
        </nav>
      )}
      {status}
      <Clock />
      <div className="nx-topbar-actions">
        <button type="button" className="nx-btn nx-btn-ghost" data-tour="classic" onClick={onClassic} disabled={switching} title={t('header.classicHint')}>
          <Icon name="back" size={16} />
          <span>{t('header.classic')}</span>
        </button>
        <button type="button" className="nx-icon-btn" data-tour="settings" onClick={onSettings} aria-label={t('header.settings')} title={t('header.settings')}>
          <Icon name="gear" />
        </button>
        {extra}
      </div>
    </header>
  );
}
