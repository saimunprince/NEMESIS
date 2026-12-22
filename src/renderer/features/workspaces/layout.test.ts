import { describe, expect, it } from 'vitest';
import { EMPTY_LAYOUT, MIN_SIZE, dragDivider, layoutReducer, normalizeSizes, panelIds, parseLayout, reconcile, type Layout } from './layout';
import { templateDef, templateLayout } from './templates';
import { matchShortcut, movedTo, shifted } from './shortcuts';
import { pickVisualPanel } from './visualRouter';

const P = (n: number) => `p_${String(n).padStart(16, '0')}`;
const A = P(1);
const B = P(2);
const C = P(3);
const D = P(4);

const add = (l: Layout, id: string, target?: string, side?: 'left' | 'right' | 'top' | 'bottom') => layoutReducer(l, { type: 'add', id, target, side });

describe('layout: reading what was saved', () => {
  it('turns anything unreadable into an empty layout', () => {
    expect(parseLayout(null)).toEqual(EMPTY_LAYOUT);
    expect(parseLayout({})).toEqual(EMPTY_LAYOUT);
    expect(parseLayout({ root: { type: 'panel', id: 'nope' } })).toEqual(EMPTY_LAYOUT);
    expect(parseLayout({ root: { type: 'split', children: 'x' } }).root).toBeNull();
  });

  it('collapses splits with one child and merges same-direction splits', () => {
    const l = parseLayout({ root: { type: 'split', dir: 'row', sizes: [0.5, 0.5], children: [{ type: 'panel', id: A }, { type: 'split', dir: 'row', sizes: [0.5, 0.5], children: [{ type: 'panel', id: B }, { type: 'panel', id: C }] }] } });
    expect(l.root).toEqual({ type: 'split', dir: 'row', children: [{ type: 'panel', id: A }, { type: 'panel', id: B }, { type: 'panel', id: C }], sizes: [0.5, 0.25, 0.25] });
    expect(parseLayout({ root: { type: 'split', dir: 'column', children: [{ type: 'panel', id: A }, { type: 'panel', id: 'bad' }] } }).root).toEqual({ type: 'panel', id: A });
  });

  it('refuses a tree nested too deep instead of recursing forever', () => {
    let node: unknown = { type: 'panel', id: A };
    for (let i = 0; i < 50; i += 1) node = { type: 'split', dir: i % 2 ? 'row' : 'column', children: [node, { type: 'panel', id: B }] };
    expect(() => parseLayout({ root: node })).not.toThrow();
  });
});

describe('layout: reconcile with the panels that really exist', () => {
  it('drops ids of closed panels, adds missing panels and clears a gone maximised panel', () => {
    const saved = parseLayout({ root: { type: 'split', dir: 'row', sizes: [0.3, 0.7], children: [{ type: 'panel', id: A }, { type: 'panel', id: B }] }, maximized: B });
    const r = reconcile(saved, [A, C]);
    expect(panelIds(r.root)).toEqual([A, C]);
    expect(r.maximized).toBeNull();
    expect(reconcile(EMPTY_LAYOUT, [A]).root).toEqual({ type: 'panel', id: A });
    expect(reconcile(saved, []).root).toBeNull();
  });

  it('keeps one copy of a panel named twice', () => {
    const twice = parseLayout({ root: { type: 'split', dir: 'row', children: [{ type: 'panel', id: A }, { type: 'panel', id: A }, { type: 'panel', id: B }] } });
    expect(panelIds(reconcile(twice, [A, B]).root)).toEqual([A, B]);
  });
});

describe('layout reducer', () => {
  it('adds panels beside the whole area or beside a target, on any side', () => {
    let l = add(EMPTY_LAYOUT, A);
    expect(l.root).toEqual({ type: 'panel', id: A });
    l = add(l, B);
    expect(l.root).toMatchObject({ type: 'split', dir: 'row', sizes: [0.5, 0.5] });
    l = add(l, C, B, 'bottom');
    expect(l.root).toMatchObject({ type: 'split', dir: 'row', children: [{ id: A }, { type: 'split', dir: 'column', children: [{ id: B }, { id: C }] }] });
    l = add(l, D, A, 'left');
    expect(panelIds(l.root)).toEqual([D, A, B, C]);
    // The new pane shares the target's size; the others keep theirs.
    expect((l.root as { sizes: number[] }).sizes).toEqual([0.25, 0.25, 0.5]);
    expect(add(l, A)).toBe(l);
    expect(add(l, 'bad')).toBe(l);
  });

  it('removes a panel and collapses what is left', () => {
    let l = add(add(add(EMPTY_LAYOUT, A), B), C, B, 'bottom');
    l = layoutReducer(l, { type: 'remove', id: C });
    expect(panelIds(l.root)).toEqual([A, B]);
    l = layoutReducer(l, { type: 'remove', id: A });
    expect(l.root).toEqual({ type: 'panel', id: B });
    expect(layoutReducer(l, { type: 'remove', id: D })).toBe(l);
  });

  it('moves a panel to another panel’s side, or swaps on the middle', () => {
    const l = add(add(add(EMPTY_LAYOUT, A), B), C);
    const swapped = layoutReducer(l, { type: 'move', id: A, target: C, side: 'center' });
    expect(panelIds(swapped.root)).toEqual([C, B, A]);
    const below = layoutReducer(l, { type: 'move', id: A, target: B, side: 'bottom' });
    expect(below.root).toMatchObject({ dir: 'row', children: [{ type: 'split', dir: 'column', children: [{ id: B }, { id: A }] }, { id: C }] });
    expect(layoutReducer(l, { type: 'move', id: A, target: A, side: 'left' })).toBe(l);
    expect(layoutReducer(l, { type: 'move', id: A, target: D, side: 'left' })).toBe(l);
  });

  it('moves a panel to one side of the whole area (the keyboard), and ignores what cannot move', () => {
    const l = add(add(add(EMPTY_LAYOUT, A), B), C);
    expect(panelIds(layoutReducer(l, { type: 'edge', id: C, side: 'left' }).root)).toEqual([C, A, B]);
    const top = layoutReducer(l, { type: 'edge', id: B, side: 'top' });
    expect(top.root).toMatchObject({ dir: 'column', children: [{ id: B }, { dir: 'row', children: [{ id: A }, { id: C }] }] });
    expect(layoutReducer(l, { type: 'edge', id: C, side: 'right' })).toBe(l);
    expect(layoutReducer(l, { type: 'edge', id: D, side: 'left' })).toBe(l);
    const one = add(EMPTY_LAYOUT, A);
    expect(layoutReducer(one, { type: 'edge', id: A, side: 'left' })).toBe(one);
  });

  it('resizes a split, never below the minimum, and ignores a wrong path', () => {
    const l = add(add(add(EMPTY_LAYOUT, A), B), C, B, 'bottom');
    const r = layoutReducer(l, { type: 'resize', path: [1], sizes: [0.99, 0.01] });
    const inner = (r.root as { children: { sizes: number[] }[] }).children[1].sizes;
    expect(Math.min(...inner)).toBeGreaterThanOrEqual(MIN_SIZE - 0.001);
    expect(inner.reduce((a, b) => a + b, 0)).toBeCloseTo(1);
    expect(layoutReducer(l, { type: 'resize', path: [0], sizes: [0.5, 0.5] })).toBe(l);
    expect(layoutReducer(l, { type: 'resize', path: [], sizes: [1] })).toBe(l);
  });

  it('maximises one panel, toggles it back, and restores', () => {
    const l = add(add(EMPTY_LAYOUT, A), B);
    const m = layoutReducer(l, { type: 'maximize', id: B });
    expect(m.maximized).toBe(B);
    expect(layoutReducer(m, { type: 'maximize', id: B }).maximized).toBeNull();
    expect(layoutReducer(m, { type: 'restore' }).maximized).toBeNull();
    expect(layoutReducer(l, { type: 'restore' })).toBe(l);
    expect(layoutReducer(l, { type: 'maximize', id: C })).toBe(l);
    // Removing the maximised panel clears it.
    expect(layoutReducer(m, { type: 'remove', id: B }).maximized).toBeNull();
  });

  it('survives a JSON round trip (what the controller stores)', () => {
    const l = add(add(add(EMPTY_LAYOUT, A), B), C, A, 'top');
    expect(parseLayout(JSON.parse(JSON.stringify(l)))).toEqual(l);
  });
});

describe('dividers and sizes', () => {
  it('moves only the two panes beside the divider and keeps both above the minimum', () => {
    expect(dragDivider([0.5, 0.5], 0, 0.1)).toEqual([0.6, 0.4]);
    expect(dragDivider([0.5, 0.5], 0, 0.9)).toEqual([0.9, 0.1]);
    expect(dragDivider([0.2, 0.3, 0.5], 1, -0.5)).toEqual([0.2, 0.1, 0.7]);
    expect(dragDivider([0.5, 0.5], 3, 0.1)).toEqual([0.5, 0.5]);
  });

  it('normalises any sizes to shares that add up to one', () => {
    expect(normalizeSizes([2, 2], 2)).toEqual([0.5, 0.5]);
    expect(normalizeSizes([], 4)).toEqual([0.25, 0.25, 0.25, 0.25]);
    expect(normalizeSizes([NaN, -1, 1 / 3], 3)).toEqual([0.3333, 0.3333, 0.3333]);
  });
});

describe('templates, shortcuts and routing', () => {
  it('lays a template out in its own direction and shares', () => {
    expect(templateLayout(templateDef('research'), [A, B]).root).toEqual({ type: 'split', dir: 'row', children: [{ type: 'panel', id: A }, { type: 'panel', id: B }], sizes: [0.4, 0.6] });
    expect(templateLayout(templateDef('general'), [A]).root).toEqual({ type: 'panel', id: A });
    expect(templateDef('nope').id).toBe('general');
  });

  it('reads the workspace keys', () => {
    const k = (o: Partial<KeyboardEvent>) => matchShortcut({ key: '', code: '', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...o });
    expect(k({ key: 't', code: 'KeyT', ctrlKey: true, altKey: true })).toEqual({ id: 'new' });
    expect(k({ key: 'Tab', ctrlKey: true })).toEqual({ id: 'next' });
    expect(k({ key: 'ArrowLeft', ctrlKey: true, altKey: true })).toEqual({ id: 'panelLeft' });
    expect(k({ key: 'ArrowDown', ctrlKey: true, altKey: true })).toEqual({ id: 'panelDown' });
    expect(k({ key: 'ArrowLeft', altKey: true, shiftKey: true })).toEqual({ id: 'moveTabLeft' });
    expect(k({ key: 'Tab', ctrlKey: true, shiftKey: true })).toEqual({ id: 'prev' });
    expect(k({ key: '3', code: 'Digit3', ctrlKey: true, altKey: true })).toEqual({ id: 'goto', n: 3 });
    expect(k({ key: 'm', code: 'KeyM', ctrlKey: true, altKey: true })).toEqual({ id: 'maximize' });
    expect(k({ key: 'ArrowLeft', altKey: true, shiftKey: true })).toEqual({ id: 'moveTabLeft' });
    expect(k({ key: '+' })).toBeNull();
    expect(k({ key: 't', ctrlKey: true })).toBeNull();
  });

  it('reorders tab ids by a step or by a drop', () => {
    expect(shifted(['a', 'b', 'c'], 'b', -1)).toEqual(['b', 'a', 'c']);
    const same = ['a', 'b'];
    expect(shifted(same, 'a', -1)).toBe(same);
    expect(movedTo(['a', 'b', 'c'], 'c', 'a')).toEqual(['c', 'a', 'b']);
    expect(movedTo(['a', 'b', 'c'], 'a', 'c')).toEqual(['b', 'c', 'a']);
  });

  it('sends a drawing to the preferred, then the focused, then the first visual panel', () => {
    const panels = [{ id: A, type: 'tasks' }, { id: B, type: 'visual' }, { id: C, type: 'visual' }];
    expect(pickVisualPanel(panels, [A, C, B], null, null)).toBe(C);
    expect(pickVisualPanel(panels, [A, C, B], B, null)).toBe(B);
    expect(pickVisualPanel(panels, [A, C, B], B, C)).toBe(C);
    expect(pickVisualPanel(panels, [A, C, B], A, A)).toBe(C);
    expect(pickVisualPanel([{ id: A, type: 'tasks' }], [A], A, null)).toBeNull();
  });
});
