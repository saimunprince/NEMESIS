import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { sp } from '../features/self/pageStrings';
import { language, t } from '../i18n';
import { Icon, type IconName } from './Icon';
import { VersionButton } from '../features/whatsnew/WhatsNew';
import { rx } from '../features/routines/strings';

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

export type PageId = 'visual' | 'world' | 'notes' | 'todos' | 'routines' | 'memory' | 'skills' | 'character' | 'status' | 'self';

const PAGES: readonly { id: PageId; icon: IconName; label: () => string }[] = [
  { id: 'visual', icon: 'visual', label: () => t('nav.visual') },
  { id: 'world', icon: 'globe', label: () => t('nav.world') },
  { id: 'notes', icon: 'note', label: () => t('nav.notes') },
  { id: 'todos', icon: 'todo', label: () => t('nav.todos') },
  { id: 'routines', icon: 'clock', label: () => rx('nav.routines') },
  { id: 'memory', icon: 'memory', label: () => t('nav.memory') },
  { id: 'skills', icon: 'skill', label: () => t('nav.skills') },
  { id: 'character', icon: 'person', label: () => t('nav.character') },
  { id: 'status', icon: 'pulse', label: () => t('nav.status') },
  // Beside Status, and only shown while self-awareness is on and the person may see it (`selfPage`).
  { id: 'self', icon: 'chip', label: () => sp('nav') },
];

/** How many things may step aside, in order: button names, page names, the brand's words, the buttons that are also in the launcher. */
const FIT_LEVELS = 5;

/**
 * Keeps the bar inside the window whatever its width, language or flags: it measures the bar and
 * sets data-fit to the lowest level at which the buttons end before the window's own buttons.
 * The privacy flags never step aside.
 */
function useFit() {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let busy = false;
    const fit = () => {
      if (busy) return;
      busy = true;
      const actions = el.querySelector<HTMLElement>('.nx-topbar-actions');
      const room = () => el.getBoundingClientRect().right - (parseFloat(getComputedStyle(el).paddingRight) || 0) + 0.5;
      let level = 0;
      el.dataset.fit = '0';
      while (actions && level < FIT_LEVELS && actions.getBoundingClientRect().right > room()) {
        level += 1;
        el.dataset.fit = String(level);
      }
      busy = false;
    };
    fit();
    // Text is measured again once the fonts are in: the stand-in font has other widths.
    void document.fonts?.ready.then(fit).catch(() => {});
    const sizes = new ResizeObserver(fit);
    sizes.observe(el);
    // A flag appearing or a label changing language changes the width too.
    const words = new MutationObserver(fit);
    words.observe(el, { childList: true, subtree: true, characterData: true });
    return () => {
      sizes.disconnect();
      words.disconnect();
    };
  }, []);
  return ref;
}

export function TopBar({ onSettings, page, onPage, status, extra, selfPage = false }: { onSettings: () => void; page?: PageId | null; onPage?: (page: PageId) => void; status?: React.ReactNode; extra?: React.ReactNode; /** Show the Self page's button (features/self). */ selfPage?: boolean }) {
  const [logoOk, setLogoOk] = useState(true);
  const bar = useFit();
  return (
    <header className="nx-topbar" ref={bar}>
      <div className="nx-brand">
        {logoOk && <img className="nx-brand-mark" src="../logo_withoutbackground.png" alt="" width={26} height={26} onError={() => setLogoOk(false)} />}
        <span className="nx-brand-name">{t('app.brand')}</span>
        <span className="nx-tag">{t('app.preview')}</span>
        {/* The app's version; pressing it opens "What's new". */}
        <VersionButton />
      </div>
      {onPage && (
        <nav className="nx-topnav" aria-label={t('nav.label')}>
          {PAGES.filter((p) => p.id !== 'self' || selfPage).map((p) => (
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
        <button type="button" className="nx-icon-btn" data-tour="settings" onClick={onSettings} aria-label={t('header.settings')} title={t('header.settings')}>
          <Icon name="gear" />
        </button>
        {extra}
      </div>
    </header>
  );
}
