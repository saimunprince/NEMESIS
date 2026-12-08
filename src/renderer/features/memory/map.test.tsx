import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryMap } from './MemoryMap';
import { MAP_SIZE, memoryMap } from './map';
import type { MemoryView } from './logic';

const mem = (id: number, extra: Partial<MemoryView> = {}): MemoryView => ({ id, text: `memory ${id}`, type: 'fact', source: 'user_said', confidence: 1, status: 'active', pinned: false, createdAt: null, updatedAt: null, replacedBy: null, ...extra });

describe('memory map layout', () => {
  const items = [mem(1), mem(2, { type: 'preference' }), mem(3), mem(4, { status: 'superseded', replacedBy: 3 }), mem(5, { status: 'superseded', replacedBy: 99 }), mem(6, { status: 'candidate', confidence: 0.2, pinned: true })];

  it('groups by the stored type and links only stored replacements that are on the map', () => {
    const map = memoryMap(items);
    expect(map.hubs.map((h) => [h.type, h.count])).toEqual([['fact', 5], ['preference', 1]]);
    expect(map.nodes).toHaveLength(6);
    expect(map.replacements).toEqual([{ from: 4, to: 3 }]);
    expect(map.left).toBe(0);
    const six = map.nodes.find((n) => n.id === 6)!;
    expect(six).toMatchObject({ maybe: true, pinned: true, replaced: false });
    expect(six.r).toBeLessThan(map.nodes.find((n) => n.id === 1)!.r);
  });

  it('is the same for the same memories in any order, and stays inside the picture', () => {
    const a = memoryMap(items);
    const b = memoryMap([...items].reverse());
    const pos = (m: typeof a) => [...m.nodes].sort((x, y) => x.id - y.id).map((n) => [n.id, n.x, n.y]);
    expect(pos(b)).toEqual(pos(a));
    const many = memoryMap(Array.from({ length: 300 }, (_, i) => mem(i + 1, { type: `t${i % 7}` })));
    expect(many.nodes).toHaveLength(240);
    expect(many.left).toBe(60);
    for (const n of many.nodes) {
      expect(n.x).toBeGreaterThan(0);
      expect(n.x).toBeLessThan(MAP_SIZE);
      expect(n.y).toBeGreaterThan(0);
      expect(n.y).toBeLessThan(MAP_SIZE);
    }
  });
});

describe('memory map view', () => {
  it('opens a memory by click or keyboard and says so when there is nothing', () => {
    const onSelect = vi.fn();
    const { rerender } = render(<MemoryMap items={[mem(1), mem(2, { type: 'preference' })]} selected={2} onSelect={onSelect} empty="Nothing here" />);
    const nodes = screen.getAllByRole('button');
    expect(nodes).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'memory 1' }));
    fireEvent.keyDown(screen.getByRole('button', { name: 'memory 2' }), { key: 'Enter' });
    expect(onSelect.mock.calls).toEqual([[1], [2]]);
    expect(screen.getByRole('button', { name: 'memory 2' }).getAttribute('aria-current')).toBe('true');
    rerender(<MemoryMap items={[]} selected={null} onSelect={onSelect} empty="Nothing here" />);
    expect(screen.getByText('Nothing here')).toBeTruthy();
  });
});
