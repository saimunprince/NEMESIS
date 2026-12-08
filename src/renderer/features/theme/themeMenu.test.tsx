import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ThemeMenu } from './ThemeMenu';
import { t, type MessageKey } from '../../i18n';
import { THEMES, THEME_KEY, setTheme } from '../../services/theme';

// The words on screen, whichever table they come from.
const word = (key: string) => t(key as MessageKey);
const open = () => fireEvent.click(screen.getByRole('button', { name: word('theme.button') }));
const checked = () => screen.getAllByRole('menuitemradio').map((el) => el.getAttribute('aria-checked'));

afterEach(() => {
  cleanup();
  delete document.documentElement.dataset.theme;
});

describe('Theme menu', () => {
  it('opens from the top bar with the four themes and marks the one in use', () => {
    render(<ThemeMenu />);
    expect(screen.queryByRole('menu')).toBeNull();
    open();
    expect(screen.getByRole('menu', { name: word('theme.title') })).toBeTruthy();
    const items = screen.getAllByRole('menuitemradio');
    expect(items.map((el) => el.textContent)).toEqual(THEMES.map((x) => word(x.label)));
    expect(checked()).toEqual(['true', 'false', 'false', 'false']);
    // Focus starts on the theme in use.
    expect(document.activeElement).toBe(items[0]);
    // Every row carries a swatch of its own colours.
    expect(items.every((el) => el.querySelector('.nx-theme-swatch'))).toBe(true);
  });

  it('changes the whole page at once, remembers it and stays open', () => {
    render(<ThemeMenu />);
    open();
    fireEvent.click(screen.getByRole('menuitemradio', { name: word('theme.danger') }));
    expect(document.documentElement.dataset.theme).toBe('danger');
    expect(localStorage.getItem(THEME_KEY)).toBe('danger');
    expect(checked()).toEqual(['false', 'false', 'false', 'true']);
    fireEvent.click(screen.getByRole('menuitemradio', { name: word('theme.default') }));
    expect(document.documentElement.hasAttribute('data-theme')).toBe(false);
    expect(screen.getByRole('menu')).toBeTruthy();
  });

  it('starts from the saved theme and follows a change made elsewhere', () => {
    setTheme('cyberpunk');
    render(<ThemeMenu />);
    open();
    expect(checked()).toEqual(['false', 'false', 'true', 'false']);
    act(() => setTheme('hacker'));
    expect(checked()).toEqual(['false', 'true', 'false', 'false']);
  });

  it('moves with the arrow keys, Home and End', () => {
    render(<ThemeMenu />);
    const button = screen.getByRole('button', { name: word('theme.button') });
    fireEvent.keyDown(button, { key: 'ArrowDown' });
    const items = screen.getAllByRole('menuitemradio');
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(items[0], { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items[1]);
    fireEvent.keyDown(items[1], { key: 'ArrowUp' });
    fireEvent.keyDown(items[0], { key: 'ArrowUp' });
    expect(document.activeElement).toBe(items[3]);
    fireEvent.keyDown(items[3], { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(items[0], { key: 'End' });
    expect(document.activeElement).toBe(items[3]);
    fireEvent.keyDown(items[3], { key: 'Home' });
    expect(document.activeElement).toBe(items[0]);
  });

  it('closes on Escape (focus back on the button) and on a click outside', () => {
    render(<ThemeMenu />);
    const button = screen.getByRole('button', { name: word('theme.button') });
    open();
    expect(button.getAttribute('aria-expanded')).toBe('true');
    fireEvent.keyDown(screen.getAllByRole('menuitemradio')[0], { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(button);
    open();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(button.getAttribute('aria-expanded')).toBe('false');
  });
});
