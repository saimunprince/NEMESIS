import { useEffect, useId, useRef, useState } from 'react';
import type { MemoryRef, Message } from '../../state/chatMachine';
import { OPEN_PAGE_EVENT } from '../character/CharacterRow';
import { requestMemoryFocus } from './memoryFocus';
import { ax } from './strings';
import '../../styles/assist.css';

/**
 * Which saved memories each reply used: the memories of the `recall` results that came after the
 * previous user line or reply, given to the first reply that follows them (the one written with
 * them). A reply with none gets nothing — there is never a made-up count.
 */
export function memoriesByReply(messages: readonly Message[]): Map<string, MemoryRef[]> {
  const out = new Map<string, MemoryRef[]>();
  let pending: MemoryRef[] = [];
  for (const m of messages) {
    if (m.role === 'user') pending = [];
    else if (m.role === 'tool' && m.memories?.length && !m.failed) {
      for (const ref of m.memories) if (!pending.some((p) => p.id === ref.id)) pending = [...pending, ref];
    } else if (m.role === 'assistant' && !m.interp) {
      if (pending.length && !m.live) {
        out.set(m.id, pending);
        pending = [];
      }
    }
  }
  return out;
}

/** "Used N memories" under a reply; opens the list, each with a way to it on the Memory page. */
export function MemoriesChip({ memories }: { memories: MemoryRef[] }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // From inside the list, the focus goes back to the chip instead of falling out of the chat.
      if (box.current?.contains(document.activeElement)) box.current.querySelector<HTMLButtonElement>('.nx-memchip')?.focus();
      setOpen(false);
    };
    const onDown = (e: PointerEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onDown);
    };
  }, [open]);

  if (!memories.length) return null;
  const label = memories.length === 1 ? ax('mem.usedOne') : ax('mem.used', { n: memories.length });
  const openInMemory = (id: number) => {
    requestMemoryFocus(id);
    window.dispatchEvent(new CustomEvent(OPEN_PAGE_EVENT, { detail: 'memory' }));
    setOpen(false);
  };

  return (
    <div className="nx-memchip-box" ref={box}>
      <button type="button" className="nx-memchip" aria-expanded={open} aria-controls={panelId} onClick={() => setOpen((v) => !v)}>
        <span className="nx-memchip-dot" aria-hidden="true" />
        {label}
      </button>
      {open && (
        <div className="nx-memchip-panel" id={panelId} role="dialog" aria-label={ax('mem.listTitle')}>
          <div className="nx-memchip-head">
            <span className="nx-micro">{ax('mem.listTitle')}</span>
            <button
              type="button"
              className="nx-memchip-close"
              onClick={() => {
                box.current?.querySelector<HTMLButtonElement>('.nx-memchip')?.focus();
                setOpen(false);
              }}
              aria-label={ax('mem.close')}
              title={ax('mem.close')}
            >
              ×
            </button>
          </div>
          <ul className="nx-memchip-list">
            {memories.map((m) => (
              <li key={m.id} className="nx-memchip-item">
                <p className="nx-memchip-text">{m.text}</p>
                <button type="button" className="nx-memchip-link" onClick={() => openInMemory(m.id)}>
                  {ax('mem.open')}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
