import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { ViewSwitch } from './ViewSwitch';

function Harness({ onChange, showLabel }: { onChange?: (v: string) => void; showLabel?: boolean }) {
  const [v, setV] = useState<'a' | 'b' | 'c'>('a');
  return (
    <ViewSwitch
      label="Show"
      showLabel={showLabel}
      controls="panel"
      value={v}
      choices={[
        { value: 'a', label: 'Alpha' },
        { value: 'b', label: 'Beta' },
        { value: 'c', label: 'Gamma' },
      ]}
      onChange={(next) => {
        setV(next);
        onChange?.(next);
      }}
    />
  );
}

describe('ViewSwitch: the one view switch', () => {
  it('is a tab list named by its label, the chosen tab selected and the only Tab stop', () => {
    render(<Harness />);
    const list = screen.getByRole('tablist', { name: 'Show' });
    expect(list).toBeTruthy();
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((t) => t.getAttribute('aria-selected'))).toEqual(['true', 'false', 'false']);
    expect(tabs.map((t) => t.tabIndex)).toEqual([0, -1, -1]);
    expect(tabs[0].getAttribute('aria-controls')).toBe('panel');
  });

  it('a visible label names the list too', () => {
    render(<Harness showLabel />);
    expect(screen.getByText('Show')).toBeTruthy();
    expect(screen.getByRole('tablist', { name: 'Show' })).toBeTruthy();
  });

  it('click chooses; arrows, Home and End move, wrap and choose at once', () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Beta' }));
    expect(screen.getByRole('tab', { name: 'Beta' }).getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Beta' }), { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { name: 'Gamma' }).getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Gamma' }));
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Gamma' }), { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { name: 'Alpha' }).getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Alpha' }), { key: 'ArrowLeft' });
    expect(screen.getByRole('tab', { name: 'Gamma' }).getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Gamma' }), { key: 'Home' });
    expect(screen.getByRole('tab', { name: 'Alpha' }).getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Alpha' }), { key: 'End' });
    expect(screen.getByRole('tab', { name: 'Gamma' }).getAttribute('aria-selected')).toBe('true');
    expect(onChange.mock.calls.map((c) => c[0])).toEqual(['b', 'c', 'a', 'c', 'a', 'c']);
  });
});
