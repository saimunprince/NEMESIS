import { useEffect, useMemo, useRef, useState } from 'react';
import { t } from '../../i18n';

export interface LauncherCommand {
  id: string;
  label: string;
  /** The small word on the right: what kind of command it is. */
  group: string;
  run: () => void;
}

/** Commands whose label holds every word typed, in any order. */
export function filterCommands(commands: readonly LauncherCommand[], query: string): LauncherCommand[] {
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  return commands.filter((c) => words.every((w) => `${c.label} ${c.group}`.toLowerCase().includes(w)));
}

/** The command launcher (Ctrl + K): type to filter, arrows to choose, Enter to run. */
export function Launcher({ commands, onClose }: { commands: readonly LauncherCommand[]; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const found = useMemo(() => filterCommands(commands, query), [commands, query]);
  const at = Math.min(selected, Math.max(0, found.length - 1));

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    input.current?.focus();
    return () => before?.focus?.();
  }, []);
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' });
  }, [at]);

  const run = (command: LauncherCommand | undefined) => {
    if (!command) return;
    onClose();
    command.run();
  };

  return (
    <div
      className="nx-launch"
      role="dialog"
      aria-modal="true"
      aria-label={t('launch.label')}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="nx-launch-box">
        <input
          ref={input}
          value={query}
          placeholder={t('launch.placeholder')}
          aria-label={t('launch.input')}
          role="combobox"
          aria-expanded="true"
          aria-controls="nx-launch-list"
          aria-activedescendant={found[at] ? `nx-launch-${found[at].id}` : undefined}
          onChange={(e) => {
            setQuery(e.target.value);
            setSelected(0);
          }}
          onKeyDown={(e) => {
            // The box is the launcher's only stop: Tab stays in it.
            if (e.key === 'Tab') e.preventDefault();
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setSelected(Math.min(found.length - 1, at + 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setSelected(Math.max(0, at - 1));
            } else if (e.key === 'Enter') {
              e.preventDefault();
              run(found[at]);
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              onClose();
            }
          }}
        />
        <ul id="nx-launch-list" ref={list} role="listbox" aria-label={t('launch.label')}>
          {found.map((c, i) => (
            <li key={c.id} id={`nx-launch-${c.id}`} role="option" aria-selected={i === at} onMouseMove={() => setSelected(i)} onClick={() => run(c)}>
              <span>{c.label}</span>
              <small>{c.group}</small>
            </li>
          ))}
          {found.length === 0 && (
            <li role="option" aria-selected="false" aria-disabled="true">
              <span>{t('launch.none')}</span>
            </li>
          )}
        </ul>
        <p className="nx-launch-foot">{t('launch.keys')}</p>
      </div>
    </div>
  );
}
