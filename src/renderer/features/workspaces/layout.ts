/**
 * The panel layout of one workspace: a split tree (docs/JARVIS_WORKSPACE_PLAN.md Phase C).
 *
 * The tree is stored as the workspace's `layout` JSON through the Workspace Controller
 * (workspaces:save). The controller does not rewrite it when a panel closes (decision 0011), so
 * every read goes through `reconcile()`: ids of panels that no longer exist are dropped, panels the
 * tree does not name yet are added, and splits left with one child collapse. Everything here is
 * pure, so the reducer is tested on its own (layout.test.ts).
 */

export type SplitDir = 'row' | 'column';
export type Side = 'left' | 'right' | 'top' | 'bottom' | 'center';

export type LayoutNode = { type: 'panel'; id: string } | { type: 'split'; dir: SplitDir; children: LayoutNode[]; sizes: number[] };

export interface Layout {
  v: 1;
  root: LayoutNode | null;
  /** The one panel shown over the whole area, or null. */
  maximized: string | null;
}

export const EMPTY_LAYOUT: Layout = Object.freeze({ v: 1, root: null, maximized: null }) as Layout;
/** No pane gets smaller than this share of its split. */
export const MIN_SIZE = 0.1;
/** Deeper trees than this are flattened on read (a saved file cannot make the page recurse forever). */
const MAX_DEPTH = 8;
const PANEL_ID = /^p_[0-9a-f]{16}$/;

const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** Sizes as shares that add up to 1, each at least MIN_SIZE (when that is possible). */
export function normalizeSizes(sizes: number[], count: number): number[] {
  if (count <= 0) return [];
  let s = Array.from({ length: count }, (_, i) => {
    const v = Number(sizes[i]);
    return Number.isFinite(v) && v > 0 ? v : 1 / count;
  });
  const min = Math.min(MIN_SIZE, 1 / count);
  for (let round = 0; round < 3; round += 1) {
    const sum = s.reduce((a, b) => a + b, 0) || 1;
    s = s.map((v) => Math.max(min, v / sum));
  }
  const sum = s.reduce((a, b) => a + b, 0) || 1;
  return s.map((v) => Math.round((v / sum) * 10000) / 10000);
}

function parseNode(raw: unknown, depth: number): LayoutNode | null {
  if (!isObj(raw) || depth > MAX_DEPTH) return null;
  if (raw.type === 'panel') return typeof raw.id === 'string' && PANEL_ID.test(raw.id) ? { type: 'panel', id: raw.id } : null;
  if (raw.type === 'split' && Array.isArray(raw.children)) {
    const dir: SplitDir = raw.dir === 'column' ? 'column' : 'row';
    const sizes = Array.isArray(raw.sizes) ? raw.sizes.map(Number) : [];
    const kept: { node: LayoutNode; size: number }[] = [];
    raw.children.slice(0, 32).forEach((c, i) => {
      const node = parseNode(c, depth + 1);
      if (node) kept.push({ node, size: sizes[i] });
    });
    return collapse({ type: 'split', dir, children: kept.map((k) => k.node), sizes: normalizeSizes(kept.map((k) => k.size), kept.length) });
  }
  return null;
}

/** A saved layout, whatever it holds, as a usable Layout (anything unreadable becomes empty). */
export function parseLayout(raw: unknown): Layout {
  if (!isObj(raw)) return EMPTY_LAYOUT;
  const root = parseNode(raw.root, 0);
  const maximized = typeof raw.maximized === 'string' && PANEL_ID.test(raw.maximized) ? raw.maximized : null;
  return { v: 1, root, maximized };
}

/** A split with no child is nothing; with one child it is that child; a child split in the same direction is merged in. */
function collapse(node: LayoutNode | null): LayoutNode | null {
  if (!node || node.type === 'panel') return node;
  const children: LayoutNode[] = [];
  const sizes: number[] = [];
  node.children.forEach((c, i) => {
    const child = collapse(c);
    if (!child) return;
    const share = node.sizes[i] ?? 1 / node.children.length;
    if (child.type === 'split' && child.dir === node.dir) {
      child.children.forEach((cc, j) => {
        children.push(cc);
        sizes.push(share * (child.sizes[j] ?? 1 / child.children.length));
      });
    } else {
      children.push(child);
      sizes.push(share);
    }
  });
  if (children.length === 0) return null;
  if (children.length === 1) return children[0];
  return { type: 'split', dir: node.dir, children, sizes: normalizeSizes(sizes, children.length) };
}

/** The panel ids in the tree, in reading order. */
export function panelIds(node: LayoutNode | null): string[] {
  if (!node) return [];
  if (node.type === 'panel') return [node.id];
  return node.children.flatMap(panelIds);
}

function without(node: LayoutNode | null, drop: (id: string) => boolean): LayoutNode | null {
  if (!node) return null;
  if (node.type === 'panel') return drop(node.id) ? null : node;
  const children: LayoutNode[] = [];
  const sizes: number[] = [];
  node.children.forEach((c, i) => {
    const next = without(c, drop);
    if (next) {
      children.push(next);
      sizes.push(node.sizes[i]);
    }
  });
  return collapse({ ...node, children, sizes });
}

/** Adds `id` beside `target` on `side` (default: to the right of everything). */
function insert(root: LayoutNode | null, id: string, target?: string | null, side: Side = 'right'): LayoutNode {
  const leaf: LayoutNode = { type: 'panel', id };
  if (!root) return leaf;
  const dir: SplitDir = side === 'top' || side === 'bottom' ? 'column' : 'row';
  const before = side === 'left' || side === 'top';
  if (!target || !panelIds(root).includes(target)) {
    // Beside the whole area: the root grows by one, the new pane gets an equal share.
    if (root.type === 'split' && root.dir === dir) {
      const n = root.children.length + 1;
      const sizes = root.sizes.map((s) => s * (1 - 1 / n));
      return collapse({ ...root, children: before ? [leaf, ...root.children] : [...root.children, leaf], sizes: before ? [1 / n, ...sizes] : [...sizes, 1 / n] })!;
    }
    return { type: 'split', dir, children: before ? [leaf, root] : [root, leaf], sizes: [0.5, 0.5] };
  }
  const walk = (node: LayoutNode): LayoutNode => {
    if (node.type === 'panel') {
      if (node.id !== target) return node;
      return { type: 'split', dir, children: before ? [leaf, node] : [node, leaf], sizes: [0.5, 0.5] };
    }
    // The target is a direct child of a split in the same direction: the new pane shares its size.
    const at = node.children.findIndex((c) => c.type === 'panel' && c.id === target);
    if (at >= 0 && node.dir === dir) {
      const half = node.sizes[at] / 2;
      const children = [...node.children];
      const sizes = [...node.sizes];
      children.splice(before ? at : at + 1, 0, leaf);
      sizes.splice(at, 1, half, half);
      return { ...node, children, sizes: normalizeSizes(sizes, children.length) };
    }
    return { ...node, children: node.children.map(walk) };
  };
  return collapse(walk(root))!;
}

/** Puts `a` where `b` is and `b` where `a` is. */
function swap(node: LayoutNode | null, a: string, b: string): LayoutNode | null {
  if (!node) return null;
  if (node.type === 'panel') return node.id === a ? { type: 'panel', id: b } : node.id === b ? { type: 'panel', id: a } : node;
  return { ...node, children: node.children.map((c) => swap(c, a, b)!) };
}

function setSizesAt(node: LayoutNode | null, path: number[], sizes: number[]): LayoutNode | null {
  if (!node || node.type === 'panel') return node;
  if (path.length === 0) return { ...node, sizes: normalizeSizes(sizes, node.children.length) };
  const [head, ...rest] = path;
  if (head < 0 || head >= node.children.length) return node;
  return { ...node, children: node.children.map((c, i) => (i === head ? setSizesAt(c, rest, sizes)! : c)) };
}

/** The split at `path` (child indexes from the root), or null. */
export function splitAt(node: LayoutNode | null, path: number[]): Extract<LayoutNode, { type: 'split' }> | null {
  let at = node;
  for (const i of path) {
    if (!at || at.type !== 'split') return null;
    at = at.children[i] ?? null;
  }
  return at && at.type === 'split' ? at : null;
}

/**
 * Moves the divider between child `index` and `index + 1` of a split by `delta` (a share of the
 * split). Only those two panes change; neither goes below MIN_SIZE.
 */
export function dragDivider(sizes: number[], index: number, delta: number): number[] {
  if (index < 0 || index >= sizes.length - 1) return sizes;
  const pair = sizes[index] + sizes[index + 1];
  const min = Math.min(MIN_SIZE, pair / 2);
  const a = Math.min(pair - min, Math.max(min, sizes[index] + delta));
  const next = [...sizes];
  next[index] = Math.round(a * 10000) / 10000;
  next[index + 1] = Math.round((pair - a) * 10000) / 10000;
  return next;
}

/** The tree for exactly these panels: unknown ids out, missing ones added on the right, maximised cleared when gone. */
export function reconcile(layout: Layout, ids: string[]): Layout {
  const known = new Set(ids);
  const seen = new Set<string>();
  // Unknown and repeated ids go (a hand-edited or old file can name a panel twice).
  let root = without(layout.root, (id) => {
    if (!known.has(id) || seen.has(id)) return true;
    seen.add(id);
    return false;
  });
  for (const id of ids) if (!seen.has(id)) root = insert(root, id);
  const maximized = layout.maximized && known.has(layout.maximized) ? layout.maximized : null;
  return { v: 1, root, maximized };
}

export type LayoutAction =
  | { type: 'add'; id: string; target?: string | null; side?: Side }
  | { type: 'remove'; id: string }
  | { type: 'move'; id: string; target: string; side: Side }
  /** The panel to one side of the whole area (the keyboard's Ctrl+Alt+arrow). */
  | { type: 'edge'; id: string; side: Exclude<Side, 'center'> }
  | { type: 'resize'; path: number[]; sizes: number[] }
  | { type: 'maximize'; id: string }
  | { type: 'restore' }
  | { type: 'reconcile'; ids: string[] };

/** One change to a layout. A change that makes no sense (unknown id, a panel onto itself) returns the same object. */
export function layoutReducer(layout: Layout, action: LayoutAction): Layout {
  switch (action.type) {
    case 'add': {
      if (!PANEL_ID.test(action.id) || panelIds(layout.root).includes(action.id)) return layout;
      return { ...layout, root: insert(layout.root, action.id, action.target, action.side), maximized: null };
    }
    case 'remove': {
      if (!panelIds(layout.root).includes(action.id)) return layout;
      return { v: 1, root: without(layout.root, (id) => id === action.id), maximized: layout.maximized === action.id ? null : layout.maximized };
    }
    case 'move': {
      const ids = panelIds(layout.root);
      if (action.id === action.target || !ids.includes(action.id) || !ids.includes(action.target)) return layout;
      if (action.side === 'center') return { ...layout, root: swap(layout.root, action.id, action.target) };
      const rest = without(layout.root, (id) => id === action.id);
      return { ...layout, root: insert(rest, action.id, action.target, action.side) };
    }
    case 'edge': {
      const ids = panelIds(layout.root);
      if (!ids.includes(action.id) || ids.length < 2) return layout;
      const next = insert(without(layout.root, (id) => id === action.id), action.id, null, action.side);
      return JSON.stringify(next) === JSON.stringify(layout.root) ? layout : { ...layout, root: next, maximized: null };
    }
    case 'resize': {
      const split = splitAt(layout.root, action.path);
      if (!split || action.sizes.length !== split.children.length) return layout;
      return { ...layout, root: setSizesAt(layout.root, action.path, action.sizes) };
    }
    case 'maximize':
      if (!panelIds(layout.root).includes(action.id)) return layout;
      return { ...layout, maximized: layout.maximized === action.id ? null : action.id };
    case 'restore':
      return layout.maximized ? { ...layout, maximized: null } : layout;
    case 'reconcile':
      return reconcile(layout, action.ids);
  }
}

/** A plain object for workspaces:save (the controller stores it as JSON). */
export function layoutJson(layout: Layout): Record<string, unknown> {
  return { v: 1, root: layout.root, maximized: layout.maximized };
}
