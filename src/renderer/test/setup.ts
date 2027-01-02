import { afterEach, beforeEach } from 'vitest';
import { cleanup } from '@testing-library/react';
import { registerTable } from '../i18n';
import { bangla } from '../i18n/bangla';

// The app loads the Bangla strings on demand (i18n loadLanguage); tests switch language at once, so both are in place.
registerTable('bn', bangla);

// jsdom has no layout: scrolling and media elements need small stand-ins.
if (typeof window !== 'undefined') {
  // No canvas in jsdom: the core visual simply draws nothing.
  window.HTMLCanvasElement.prototype.getContext = (() => null) as never;
  window.HTMLMediaElement.prototype.play = function play() {
    return Promise.resolve();
  };
  if (typeof window.MediaStream === 'undefined') {
    (window as unknown as { MediaStream: unknown }).MediaStream = class {
      constructor(public tracks: unknown[] = []) {}
    };
  }
}

// The app shows first-run setup until this flag is set; tests that need setup remove it.
// The opening fade hides the shell for a moment; tests of the shell switch it off.
beforeEach(() => {
  localStorage.setItem('jarvis_onboarding_seen', 'true');
  localStorage.setItem('jarvis-next:boot', 'off');
  // Settings opens in its short form; tests of single settings see the whole page.
  localStorage.setItem('jarvis-next:settings-advanced', '1');
});

afterEach(() => {
  cleanup();
  delete window.electronAPI;
  sessionStorage.clear();
  localStorage.clear();
});
