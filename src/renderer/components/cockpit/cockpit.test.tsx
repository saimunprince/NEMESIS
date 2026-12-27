import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { PANEL_CUE } from '../../services/motionKit';
import { setMotionPreference } from '../../services/motion';
import { readRoute } from '../../features/windows/route';
import { Glass, glassPoints } from './Glass';
import { PANEL_GONE, Panel, arrive, panelPose } from './Panel';
import { Meter, arcPath, onCircle, ticksPath } from './kit';

afterEach(() => {
  cleanup();
  setMotionPreference(false);
});

describe('glass outline', () => {
  it('cuts all four corners of a tall sheet', () => {
    const p = glassPoints(300, 200, 26);
    expect(p).toHaveLength(8);
    expect(p[0]).toEqual([26, 0]);
    expect(p[2]).toEqual([300, 26]);
    expect(p[6]).toEqual([0, 174]);
  });

  it('cuts one corner of a small sheet, the one away from its rail', () => {
    expect(glassPoints(120, 30, 8, 'left')).toEqual([[0, 0], [120, 0], [120, 22], [112, 30], [0, 30]]);
    expect(glassPoints(120, 30, 8, 'right')).toEqual([[0, 0], [120, 0], [120, 30], [8, 30], [0, 22]]);
  });

  it('never cuts more than half a side', () => {
    const p = glassPoints(100, 70, 60);
    expect(p[0]).toEqual([35, 0]);
  });

  it('renders its children as ordinary content', () => {
    render(<Glass>inside</Glass>);
    expect(screen.getByText('inside')).toBeTruthy();
  });
});

describe('drawing kit', () => {
  it('places points as on a clock', () => {
    const [x0, y0] = onCircle(100, 100, 50, 0);
    expect([Math.round(x0), Math.round(y0)]).toEqual([100, 50]);
    const [x1, y1] = onCircle(100, 100, 50, 0.25);
    expect([Math.round(x1), Math.round(y1)]).toEqual([150, 100]);
  });

  it('draws arcs clockwise for a positive sweep and takes the long way past half a turn', () => {
    expect(arcPath(0, 0, 10, 0, 0.25)).toBe('M0,-10 A10,10 0 0 1 10,0');
    expect(arcPath(0, 0, 10, 0, 0.75)).toContain(' 0 1 1 ');
    expect(arcPath(0, 0, 10, 0, -0.25)).toContain(' 0 0 0 ');
  });

  it('draws the asked number of ticks, leaving out the skipped ones', () => {
    expect(ticksPath(0, 0, 10, 2, 12).split('M')).toHaveLength(13);
    expect(ticksPath(0, 0, 10, 2, 60, 5).split('M')).toHaveLength(49);
  });

  it('lights the cells of a meter by its value and says the value to a screen reader', () => {
    render(<Meter value={0.5} cells={34} label="Memory" />);
    const meter = screen.getByRole('meter', { name: 'Memory' });
    expect(meter.getAttribute('aria-valuenow')).toBe('50');
    expect(meter.querySelectorAll('[data-on="true"]')).toHaveLength(17);
    expect(meter.querySelectorAll('i')).toHaveLength(34);
  });
});

describe('panel delivery', () => {
  it('starts at the centre it flies from and is seated at the lock cue', () => {
    expect(panelPose(0).away).toBe(1);
    expect(panelPose(0).glass).toBe(0);
    expect(panelPose(PANEL_CUE.lock).away).toBeCloseTo(0, 6);
    expect(panelPose(PANEL_CUE.lock).glass).toBe(0);
  });

  it('grows the glass after the lock, with a hot front that is gone when it has grown', () => {
    const mid = panelPose(0.4);
    expect(mid.glass).toBeGreaterThan(0);
    expect(mid.glass).toBeLessThan(1);
    expect(mid.front).toBeGreaterThan(0);
    const done = panelPose(5);
    expect(done.glass).toBe(1);
    expect(done.front).toBe(0);
    expect(done.knock).toBe(0);
    expect([done.away, done.rail, done.bar, done.contents, done.opacity]).toEqual([0, 1, 1, 1, 1]);
  });

  it('leaves in order: contents, glass, then the panel itself', () => {
    expect(panelPose(5, 0.16).contents).toBe(0);
    expect(panelPose(5, 0.16).glass).toBeGreaterThan(0);
    expect(panelPose(5, 0.24).glass).toBe(0);
    expect(panelPose(5, 0.3).gone).toBe(false);
    expect(panelPose(5, PANEL_GONE + 0.01).gone).toBe(true);
  });
});

describe('Panel', () => {
  const place = { x: 10, y: 20, width: 300, height: 200 };

  it('shows its title, its content and the demo tag in place of the note', () => {
    render(
      <Panel title="System status" place={place} note="8 threads" demo="Demo data" still closeLabel="Close">
        <p>rows</p>
      </Panel>,
    );
    expect(screen.getByRole('heading', { name: 'System status' })).toBeTruthy();
    expect(screen.getByText('rows')).toBeTruthy();
    expect(screen.getByText('Demo data')).toBeTruthy();
    expect(screen.queryByText('8 threads')).toBeNull();
  });

  it('mirrors on the right and carries its language', () => {
    render(<Panel title="অবস্থা" place={place} side="right" lang="bn" still closeLabel="বন্ধ" />);
    const panel = screen.getByRole('region', { name: 'অবস্থা' });
    expect(panel.dataset.side).toBe('right');
    expect(panel.getAttribute('lang')).toBe('bn');
  });

  it('under reduced motion simply appears, and closes at once', () => {
    setMotionPreference(true);
    const onClose = vi.fn();
    render(<Panel title="T" place={place} yaw={16} origin={{ x: 800, y: 400 }} closeLabel="Close T" onClose={onClose} />);
    const panel = screen.getByRole('region', { name: 'T' });
    expect(panel.style.getPropertyValue('--ck-reveal')).toBe('1.0000');
    expect(panel.style.transform).toBe('translate3d(0px, 0px, 0px) rotateX(0rad) rotateY(16deg)');
    fireEvent.click(screen.getByRole('button', { name: 'Close T' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('has no close mark when it cannot be closed', () => {
    render(<Panel title="T" place={place} still closeLabel="Close T" />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('orders arriving parts by a delay', () => {
    expect(arrive(0.2, 'row')).toEqual({ className: 'row ck-arrive', style: { '--ck-delay': '0.2s' } });
  });
});

describe('the sample page', () => {
  it('is reachable in a development build only', () => {
    expect(readRoute({ search: '?mode=cockpit-sample', hash: '' }, true)).toEqual({ kind: 'cockpit-sample' });
    expect(readRoute({ search: '?mode=cockpit-sample', hash: '' }, false)).toEqual({ kind: 'main' });
    expect(readRoute({ search: '?mode=cockpit-sample', hash: '' })).toEqual({ kind: 'main' });
  });
});
