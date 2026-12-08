import { useEffect, useRef } from 'react';
import { reducedMotion } from '../../services/motion';
import { pushLevel } from './logic';
import { THEME_EVENT, cssColour, shownTheme } from '../../services/theme';

const BARS = 72;
const EVERY_MS = 50;

/**
 * The audio the call really carries: the microphone level to the left of centre, Jarvis's voice
 * to the right, the newest sample in the middle. It reads the same `levels()` the core does (the
 * microphone's and the voice track's analysers). With no audio the line is flat.
 */
export function Waveform({ levels, active, label }: { levels: () => { mic: number; bot: number }; active: boolean; label: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const levelsRef = useRef(levels);
  levelsRef.current = levels;

  useEffect(() => {
    const el = canvas.current;
    const ctx = el?.getContext('2d');
    if (!el || !ctx) return;
    let mic: number[] = [];
    let bot: number[] = [];
    // The bars take the theme's colours: the microphone the light shade, the voice the accent.
    let micColour = '';
    let botColour = '';
    let lineColour = '';
    const colours = () => {
      micColour = `rgba(${cssColour('--nx-ice-rgb', '140, 234, 255')}, 0.85)`;
      botColour = `rgba(${cssColour('--nx-accent-rgb', '0, 217, 255')}, 0.85)`;
      // The default theme keeps the grey it always had.
      lineColour = shownTheme() === 'default' ? 'rgba(114,150,168,0.35)' : `rgba(${cssColour('--nx-line-rgb', '114, 150, 168')}, 0.3)`;
    };
    colours();
    const paint = () => {
      const box = el.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (el.width !== Math.round(box.width * dpr)) {
        el.width = Math.round(box.width * dpr);
        el.height = Math.round(box.height * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, box.width, box.height);
      const mid = box.height / 2;
      const step = box.width / 2 / BARS;
      ctx.fillStyle = lineColour;
      ctx.fillRect(0, mid - 0.5, box.width, 1);
      const bar = (x: number, v: number, colour: string) => {
        const h = Math.max(1, v * (box.height - 4));
        ctx.fillStyle = colour;
        ctx.fillRect(x, mid - h / 2, Math.max(1, step - 1.5), h);
      };
      // Oldest at the edges, newest at the centre.
      mic.forEach((v, i) => v > 0.01 && bar(box.width / 2 - (mic.length - i) * step, v, micColour));
      bot.forEach((v, i) => v > 0.01 && bar(box.width / 2 + (bot.length - 1 - i) * step, v, botColour));
    };
    const retheme = () => {
      colours();
      paint();
    };
    window.addEventListener(THEME_EVENT, retheme);
    if (!active) {
      paint();
      return () => window.removeEventListener(THEME_EVENT, retheme);
    }
    // Reduced motion: the strip still reports the level, four times a second.
    const timer = setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      const lv = levelsRef.current();
      mic = pushLevel(mic, lv.mic * 2.2, BARS);
      bot = pushLevel(bot, lv.bot * 2.2, BARS);
      paint();
    }, reducedMotion() ? 250 : EVERY_MS);
    return () => {
      clearInterval(timer);
      window.removeEventListener(THEME_EVENT, retheme);
    };
  }, [active]);

  return <canvas ref={canvas} className="nx-wave" role="img" aria-label={label} data-active={active ? 'true' : undefined} />;
}
