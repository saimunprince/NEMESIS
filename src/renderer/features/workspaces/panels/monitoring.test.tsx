import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { monitoringPanel } from './MonitoringPanel';
import type { PanelContext, PanelProps } from '../registry';

const Panel = monitoringPanel.component;

describe('monitoring panel', () => {
  it('a failed reading says so instead of waiting for ever', () => {
    const ctx = { metrics: null, metricsError: 'unavailable' } as unknown as PanelContext;
    const { container } = render(<Panel panel={{} as PanelProps["panel"]} active state={{ hidden: [] }} save={() => {}} ctx={ctx} />);
    expect(screen.getByText('The PC numbers could not be read right now.')).toBeTruthy();
    expect(container.querySelector('.nx-spinner')).toBeNull();
  });

  it('before the first answer it waits', () => {
    const ctx = { metrics: null } as unknown as PanelContext;
    const { container } = render(<Panel panel={{} as PanelProps["panel"]} active state={{ hidden: [] }} save={() => {}} ctx={ctx} />);
    expect(container.querySelector('.nx-spinner')).not.toBeNull();
  });
});
