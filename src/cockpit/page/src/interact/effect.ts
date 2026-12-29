// One short effect over the whole screen, for a moment that earns it. Only moves and fades, which the graphics card does by itself:
// a colour filter over a full screen would cost a slow computer its frames.
import { lessMotion } from '../prefs';
export const EFFECTS = ['scan', 'pulse', 'glitch', 'shake', 'flash'] as const;
export type Effect = typeof EFFECTS[number];
export const isEffect = (v: unknown): v is Effect => EFFECTS.includes(v as Effect);
let last = -1e9;

/** Jumps from one keyframe to the next instead of gliding. */
const jump = (k: Keyframe[]) => k.map(x => ({ ...x, easing: 'steps(1, end)' }));
/** False when nothing was shown: motion is off, or one has only just been. */
export function effect(name: Effect): boolean {
  const now = performance.now(); if (lessMotion() || now - last < 1500) return false; last = now;
  if (name === 'shake' || name === 'glitch') {
    const to = name === 'shake' ? ['none', 'translateX(-8px)', 'translateX(8px)', 'translateX(-5px)', 'translateX(5px)', 'none'] : ['none', 'translate(-9px, 2px) skewX(-1.2deg)', 'translate(7px, -2px)', 'translate(-3px, 3px) skewX(.8deg)', 'translate(5px, 0)', 'none'];
    document.getElementById('stage')!.animate(name === 'shake' ? to.map(transform => ({ transform })) : jump(to.map(transform => ({ transform }))), name === 'shake' ? 480 : 420); if (name === 'shake') return true;
  }
  const d = document.createElement('div'), tint = 'var(--ix-cyan, #2494ff)', ink = 'var(--ix-ink, #75d1ff)'; d.setAttribute('aria-hidden', 'true');
  d.style.cssText = `position:fixed;left:0;right:0;pointer-events:none;z-index:40;opacity:0;${name === 'scan' ? `top:0;height:34vh;border-bottom:2px solid ${ink};background:linear-gradient(transparent, color-mix(in srgb, ${tint} 30%, transparent))` : name === 'glitch' ? `top:0;bottom:0;background:repeating-linear-gradient(transparent 0 5px, color-mix(in srgb, ${ink} 22%, transparent) 5px 6px)` : name === 'flash' ? `top:0;bottom:0;background:${ink}` : `top:0;bottom:0;background:radial-gradient(ellipse at center, transparent 45%, color-mix(in srgb, ${tint} 60%, transparent))`}`;
  document.body.appendChild(d);
  const a = name === 'scan' ? d.animate([{ transform: 'translateY(-34vh)', opacity: .9 }, { transform: 'translateY(100vh)', opacity: .9 }], { duration: 900, easing: 'cubic-bezier(.4,0,.5,1)' })
    : name === 'glitch' ? d.animate(jump([{ opacity: 0 }, { opacity: .9 }, { opacity: .2 }, { opacity: .8 }, { opacity: 0 }]), 420) : d.animate(name === 'flash' ? [{ opacity: .4 }, { opacity: 0 }] : [{ opacity: 0 }, { opacity: .8, offset: .3 }, { opacity: 0 }], { duration: name === 'flash' ? 600 : 900, easing: 'ease-out' });
  a.onfinish = a.oncancel = () => d.remove(); return true;
}
/** A ring of the colour now chosen that runs from `x`, `y` over the whole screen. One small picture, only made larger. */
export function wave(x: number, y: number) {
  if (lessMotion()) return; const R = 450, far = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y)), to = far * 1.25 / (R * .9), d = document.createElement('div'), ink = 'var(--ix-ink, #75d1ff)', tint = 'var(--ix-cyan, #2494ff)'; d.setAttribute('aria-hidden', 'true');
  d.style.cssText = `position:fixed;left:${x - R}px;top:${y - R}px;width:${2 * R}px;height:${2 * R}px;pointer-events:none;z-index:39;border-radius:50%;opacity:0;background:radial-gradient(closest-side, transparent 52%, color-mix(in srgb, ${tint} 26%, transparent) 78%, color-mix(in srgb, ${ink} 85%, transparent) 89%, color-mix(in srgb, ${ink} 40%, transparent) 90.5%, transparent 93%)`;
  document.body.appendChild(d); const a = d.animate([{ transform: 'scale(.08)', opacity: .95 }, { opacity: .75, offset: .45 }, { transform: `scale(${to})`, opacity: 0 }], { duration: 1100, easing: 'cubic-bezier(.22,.6,.35,1)' }); a.onfinish = a.oncancel = () => d.remove();
}
