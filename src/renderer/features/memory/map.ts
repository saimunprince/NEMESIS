/**
 * The memory map's layout. Only stored facts make a link:
 *   a memory → its type (the `type` column)
 *   a replaced memory → the one that replaced it (`superseded_by`), when both are on the map
 * No link is drawn for likeness or meaning: the store keeps no such relation between memories.
 * The layout is a fixed function of the list, so the same memories always sit in the same place.
 */
import type { MemoryView } from './logic';

export const MAP_SIZE = 720;
/** More nodes than this cannot be told apart at this size; the page says how many are left out. */
export const MAP_MAX = 240;

export interface MapHub {
  type: string;
  x: number;
  y: number;
  count: number;
}

export interface MapNode {
  id: number;
  type: string;
  x: number;
  y: number;
  r: number;
  text: string;
  pinned: boolean;
  maybe: boolean;
  replaced: boolean;
}

export interface MemoryMap {
  hubs: MapHub[];
  nodes: MapNode[];
  /** Replaced → replacement, by memory id. */
  replacements: { from: number; to: number }[];
  /** Memories in the list that did not fit on the map. */
  left: number;
}

const GOLDEN = Math.PI * (3 - Math.sqrt(5));
const round = (n: number) => Math.round(n * 10) / 10;

export function memoryMap(items: readonly MemoryView[], size = MAP_SIZE, max = MAP_MAX): MemoryMap {
  const shown = items.slice(0, max);
  const byType = new Map<string, MemoryView[]>();
  for (const m of shown) {
    const list = byType.get(m.type);
    if (list) list.push(m);
    else byType.set(m.type, [m]);
  }
  // Largest group first; ties by name, so the order never depends on the list's order.
  const types = [...byType.keys()].sort((a, b) => byType.get(b)!.length - byType.get(a)!.length || a.localeCompare(b));
  const centre = size / 2;
  const ring = types.length > 1 ? size * 0.29 : 0;
  // Room for one group: half the distance between neighbouring hubs (or the whole map for one).
  const room = types.length > 1 ? Math.min(size * 0.2, ring * Math.sin(Math.PI / types.length) * 0.95) : size * 0.42;

  const hubs: MapHub[] = [];
  const nodes: MapNode[] = [];
  types.forEach((type, i) => {
    const angle = -Math.PI / 2 + (i / types.length) * Math.PI * 2;
    const hx = centre + Math.cos(angle) * ring;
    const hy = centre + Math.sin(angle) * ring;
    const group = [...byType.get(type)!].sort((a, b) => a.id - b.id);
    hubs.push({ type, x: round(hx), y: round(hy), count: group.length });
    group.forEach((m, k) => {
      // A sunflower spread: even spacing for any count, the same for the same ids.
      const d = 26 + (room - 26) * Math.sqrt((k + 0.5) / group.length);
      const a = k * GOLDEN + angle;
      nodes.push({
        id: m.id,
        type,
        x: round(hx + Math.cos(a) * d),
        y: round(hy + Math.sin(a) * d),
        r: round(3.5 + Math.max(0, Math.min(1, m.confidence)) * 3.5),
        text: m.text,
        pinned: m.pinned,
        maybe: m.status === 'candidate' || m.source === 'inferred',
        replaced: m.status === 'superseded',
      });
    });
  });

  const onMap = new Set(nodes.map((n) => n.id));
  const replacements = shown.filter((m) => m.replacedBy != null && onMap.has(m.replacedBy)).map((m) => ({ from: m.id, to: m.replacedBy as number }));
  return { hubs, nodes, replacements, left: items.length - shown.length };
}

export interface MapBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Hub label: 11px mono capitals with 0.08em spacing (about 8px a letter), its baseline 19 above the hub. */
const LABEL_CHAR = 8;
const LABEL_RISE = 19 + 12;
const PAD = 24;
/** A drawing of a few memories still gets a box this wide, so it is not blown up or squeezed. */
const MIN_BOX = 280;

/**
 * The part of the picture that holds something: every memory, every hub and its label, with a
 * margin. The page draws only this part, so a few memories sit in the middle of the space instead
 * of in one corner of a mostly empty square.
 */
export function mapBox(map: MemoryMap, label: (hub: MapHub) => string = (h) => `${h.type} · ${h.count}`): MapBox {
  if (!map.hubs.length) return { x: 0, y: 0, width: MAP_SIZE, height: MAP_SIZE };
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  const take = (ax: number, ay: number, bx: number, by: number) => {
    x0 = Math.min(x0, ax);
    y0 = Math.min(y0, ay);
    x1 = Math.max(x1, bx);
    y1 = Math.max(y1, by);
  };
  for (const n of map.nodes) take(n.x - n.r, n.y - n.r, n.x + n.r, n.y + n.r);
  for (const h of map.hubs) {
    const half = Math.max(13, (label(h).length * LABEL_CHAR) / 2);
    take(h.x - half, h.y - LABEL_RISE, h.x + half, h.y + 13);
  }
  const width = Math.max(x1 - x0 + PAD * 2, MIN_BOX);
  const height = Math.max(y1 - y0 + PAD * 2, MIN_BOX * 0.75);
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  return { x: round(cx - width / 2), y: round(cy - height / 2), width: round(width), height: round(height) };
}
