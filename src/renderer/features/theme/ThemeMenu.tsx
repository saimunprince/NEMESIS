import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { t, type MessageKey } from '../../i18n';
import { Icon } from '../../components/Icon';
import { THEMES, THEME_EVENT, setTheme, shownTheme, type ThemeId } from '../../services/theme';
import { useBrowserOverlay } from '../../services/browser/overlay';

// The theme strings are added to the tables by their keeper; until then the key type is cast here.
const tt = (key: string) => t(key as MessageKey);

/**
 * The colour theme, from the top bar: four themes, each with a round swatch of its own colours
 * (accent, with its second colour on the edge). The marked one is the theme the page really shows. Picking one changes the whole interface at once
 * and is remembered (services/theme.ts); the menu stays open so themes can be compared.
 */
export function ThemeMenu() {
  const [open, setOpen] = useState(false);
  useBrowserOverlay(open, 'theme-menu');
  const [shown, setShown] = useState<ThemeId>(shownTheme);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const items = useRef<(HTMLButtonElement | null)[]>([]);

  // Follows a change made anywhere: here, another window, or the classic interface.
  useEffect(() => {
    const sync = () => setShown(shownTheme());
    sync();
    window.addEventListener(THEME_EVENT, sync);
    return () => window.removeEventListener(THEME_EVENT, sync);
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    // Focus starts on the theme in use.
    items.current[Math.max(0, THEMES.findIndex((x) => x.id === shownTheme()))]?.focus();
    const onDown = (e: MouseEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const close = () => {
    setOpen(false);
    button.current?.focus();
  };

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!open) return;
    if (e.key === 'Escape') {
      e.stopPropagation();
      close();
      return;
    }
    const at = items.current.findIndex((el) => el === document.activeElement);
    const last = THEMES.length - 1;
    const to = e.key === 'ArrowDown' ? (at >= last ? 0 : at + 1) : e.key === 'ArrowUp' ? (at <= 0 ? last : at - 1) : e.key === 'Home' ? 0 : e.key === 'End' ? last : -1;
    if (to < 0) return;
    e.preventDefault();
    items.current[to]?.focus();
  };

  return (
    <div className="nx-theme" ref={wrap} onKeyDown={onKey}>
      <button
        type="button"
        ref={button}
        className="nx-icon-btn"
        aria-label={tt('theme.button')}
        title={tt('theme.button')}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          // Arrow down opens it, as menus do.
          if (e.key === 'ArrowDown' && !open) {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        <Icon name="palette" />
      </button>
      {open && (
        <div className="nx-theme-pop">
          <h2 className="nx-theme-title" id="nx-theme-title">
            <Icon name="palette" size={14} />
            {tt('theme.title')}
          </h2>
          <div className="nx-theme-list" role="menu" aria-labelledby="nx-theme-title">
            {THEMES.map((theme, i) => (
              <button
                key={theme.id}
                type="button"
                ref={(el) => {
                  items.current[i] = el;
                }}
                className="nx-theme-item"
                role="menuitemradio"
                aria-checked={shown === theme.id}
                tabIndex={shown === theme.id ? 0 : -1}
                title={tt(theme.hint)}
                onClick={() => setTheme(theme.id)}
              >
                <span className="nx-theme-swatch" aria-hidden="true" style={{ background: `linear-gradient(135deg, ${theme.swatch[1]} 0 64%, ${theme.swatch[2]} 64%)`, borderColor: theme.swatch[0] }} />
                <span className="nx-theme-name">{tt(theme.label)}</span>
                {shown === theme.id && (
                  <span className="nx-theme-check" aria-hidden="true">
                    <Icon name="check" size={12} />
                  </span>
                )}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
