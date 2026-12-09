import { useMemo } from 'react';
import { t } from '../../i18n';
import { Blank } from '../../components/Blank';
import { typeLabel, type MemoryView } from './logic';
import { mapBox, memoryMap } from './map';

const clip = (text: string, max = 90) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/**
 * The memories of the current list as a map: one group per type, a line from each memory to its
 * type, and an arrow from a replaced memory to its replacement. Click or press Enter on a memory
 * to open it beside the map.
 */
export function MemoryMap({ items, selected, onSelect, empty }: { items: MemoryView[]; selected: number | null; onSelect: (id: number) => void; empty: string }) {
  const map = useMemo(() => memoryMap(items), [items]);
  const at = useMemo(() => new Map(map.nodes.map((n) => [n.id, n])), [map]);
  const hubAt = useMemo(() => new Map(map.hubs.map((h) => [h.type, h])), [map]);
  const box = useMemo(() => mapBox(map, (h) => `${typeLabel(h.type)} · ${h.count}`), [map]);
  // The same empty mark as the list, so switching List / Map on an empty filter does not jump.
  if (!items.length) return <Blank icon="memory">{empty}</Blank>;

  return (
    <div className="nx-mem-map">
      <p className="nx-set-hint">
        {t('memory.map.note', { n: map.nodes.length, types: map.hubs.length })}
        {map.left > 0 && ` ${t('memory.map.left', { n: map.left })}`}
      </p>
      {/* Only the part of the picture that holds something is drawn, at its own size (never wider
          than the column), in the middle of the room between the note and the key. */}
      <div className="nx-mem-map-stage">
        <svg
          viewBox={`${box.x} ${box.y} ${box.width} ${box.height}`}
          style={{ width: `min(100%, ${box.width}px)`, aspectRatio: `${box.width} / ${box.height}` }}
          role="group"
          aria-label={t('memory.map.label')}
        >
          <defs>
            <marker id="nx-mem-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0 0 10 5 0 10z" className="nx-mem-map-arrow" />
            </marker>
          </defs>
          {map.nodes.map((n) => {
            const hub = hubAt.get(n.type)!;
            return <line key={`l${n.id}`} x1={hub.x} y1={hub.y} x2={n.x} y2={n.y} className="nx-mem-map-link" />;
          })}
          {map.replacements.map(({ from, to }) => {
            const a = at.get(from)!;
            const b = at.get(to)!;
            return <line key={`r${from}`} x1={a.x} y1={a.y} x2={b.x} y2={b.y} className="nx-mem-map-replace" markerEnd="url(#nx-mem-arrow)" />;
          })}
          {map.hubs.map((h) => (
            <g key={h.type} className="nx-mem-map-hub">
              <circle cx={h.x} cy={h.y} r={13} />
              <text x={h.x} y={h.y - 19} textAnchor="middle">
                {typeLabel(h.type)} · {h.count}
              </text>
            </g>
          ))}
          {map.nodes.map((n) => (
            <circle
              key={n.id}
              cx={n.x}
              cy={n.y}
              r={n.r}
              className="nx-mem-map-node"
              data-pinned={n.pinned ? 'true' : undefined}
              data-maybe={n.maybe ? 'true' : undefined}
              data-replaced={n.replaced ? 'true' : undefined}
              aria-current={selected === n.id ? 'true' : undefined}
              role="button"
              tabIndex={0}
              aria-label={clip(n.text)}
              onClick={() => onSelect(n.id)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onSelect(n.id);
                }
              }}
            >
              <title>{clip(n.text, 160)}</title>
            </circle>
          ))}
        </svg>
      </div>
      <ul className="nx-mem-map-key" aria-label={t('memory.map.key')}>
        <li data-k="sure">{t('memory.map.kSize')}</li>
        <li data-k="pinned">{t('memory.filter.pinned')}</li>
        <li data-k="maybe">{t('memory.filter.maybe')}</li>
        <li data-k="replaced">{t('memory.map.kReplaced')}</li>
      </ul>
    </div>
  );
}
