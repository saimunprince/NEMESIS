import { describe, expect, it, vi, afterEach, beforeEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { WeatherCard } from './WeatherCard';
import { makePlace, pickPoints, savedPlace, savePlace, skyOf, zonePlace, type WeatherPoint } from '../../services/weather/place';
import type { IpcClient } from '../../services/ipc';

const point = (t: number, temp: number, sym = 'clearsky_day'): WeatherPoint => ({ t, temp, rh: 60, wind: 3.2, dir: 90, cloud: 10, sym, p1: 0, p6: 0 });
const H = 3_600_000;

describe('weather: place and points', () => {
  it('takes a typed place only when it is usable, rounded to two decimals', () => {
    expect(makePlace('Patuakhali', '22.3596', '90.3299')).toEqual({ name: 'Patuakhali', lat: 22.36, lon: 90.33 });
    expect(makePlace('', '1', '1')).toBeNull();
    expect(makePlace('X', '', '1')).toBeNull();
    expect(makePlace('X', '91', '1')).toBeNull();
    expect(makePlace('X', 'abc', '1')).toBeNull();
    expect(makePlace('X', '10', '-181')).toBeNull();
  });

  it('falls back to the time zone city, marked approximate; unknown zones give nothing', () => {
    expect(zonePlace('Asia/Dhaka')).toMatchObject({ name: 'Dhaka', approximate: true });
    expect(zonePlace('Mars/Olympus')).toBeNull();
    expect(zonePlace(undefined)).toBeNull();
  });

  it('names the sky from the forecast symbol and admits what it does not know', () => {
    expect(skyOf('clearsky_night')).toBe('clear');
    expect(skyOf('lightrainshowers_day')).toBe('lightRain');
    expect(skyOf('heavyrainandthunder')).toBe('thunder');
    expect(skyOf('partlycloudy_day')).toBe('partly');
    expect(skyOf('')).toBeNull();
    expect(skyOf('somethingnew')).toBeNull();
  });

  it('picks the point for now and later ones three hours apart', () => {
    const series = [0, 1, 2, 3, 4, 5, 6, 7].map((h) => point(h * H, 20 + h));
    const got = pickPoints(series, 1.5 * H, 2);
    expect(got.current?.temp).toBe(21);
    expect(got.later.map((p) => p.temp)).toEqual([24, 27]);
    expect(pickPoints([], 0)).toEqual({ current: null, later: [] });
  });
});

describe('weather card', () => {
  beforeEach(() => savePlace({ name: 'Patuakhali', lat: 22.36, lon: 90.33 }));
  afterEach(() => {
    cleanup();
    savePlace(null);
  });

  it('shows the forecast for the saved place with its source', async () => {
    const now = Date.now();
    const invoke = vi.fn(async () => ({ ok: true, updatedAt: now, fetchedAt: now, series: [point(now - H, 24.4), point(now + 3 * H, 22)] }));
    render(<WeatherCard ipc={{ invoke } as unknown as IpcClient} />);
    await act(async () => {});
    expect(invoke).toHaveBeenCalledWith('weather:get', { lat: 22.36, lon: 90.33 });
    expect(screen.getByText('24°')).toBeTruthy();
    expect(screen.getAllByText('Clear').length).toBeGreaterThan(0);
    expect(screen.getByText('Patuakhali')).toBeTruthy();
    expect(screen.getByText('Weather: MET Norway')).toBeTruthy();
  });

  it('says the forecast is unavailable instead of showing numbers', async () => {
    render(<WeatherCard ipc={{ invoke: vi.fn(async () => ({ ok: false, error: 'retry_later' })) } as unknown as IpcClient} />);
    await act(async () => {});
    expect(screen.getByText(/unavailable right now/)).toBeTruthy();
    expect(screen.queryByText(/°/)).toBeNull();
  });

  it('refuses a bad place and keeps a good one', async () => {
    const invoke = vi.fn(async () => ({ ok: false, error: 'x' }));
    render(<WeatherCard ipc={{ invoke } as unknown as IpcClient} />);
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: 'Change place' }));
    fireEvent.change(screen.getByLabelText('Latitude'), { target: { value: '200' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByRole('alert')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Place name'), { target: { value: 'Barishal' } });
    fireEvent.change(screen.getByLabelText('Latitude'), { target: { value: '22.70' } });
    fireEvent.change(screen.getByLabelText('Longitude'), { target: { value: '90.37' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await act(async () => {});
    expect(savedPlace()).toEqual({ name: 'Barishal', lat: 22.7, lon: 90.37 });
    expect(invoke).toHaveBeenLastCalledWith('weather:get', { lat: 22.7, lon: 90.37 });
  });
});
