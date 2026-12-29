// The look of the DOM parts (palette, tooltip, toast): the cockpit's blue glass, with the caption's lit edge. Sizes follow the
// stage through --ix-k (CSS pixels per design pixel). No backdrop blur: it would make the browser recompose the canvas under it.
import { themeCss } from '../theme/css';
let done = false;
export function installStyle() {
  if (done) return; done = true;
  const css = `
:root { --ix-k: 1; --ix-ice: rgb(245,251,255); --ix-mist: rgba(204,235,255,.88); --ix-faint: rgba(173,219,255,.78); --ix-cyan: rgb(36,148,255); --ix-ink: rgb(117,209,255); }
.ix-glass { position: fixed; box-sizing: border-box; color: var(--ix-ice); font-family: var(--ix-font, Oxanium, 'Anek Bangla', 'Nirmala UI', sans-serif); font-weight: 500;
  background: linear-gradient(180deg, rgba(18,52,100,.95), rgba(5,17,40,.975));
  border: 1px solid rgba(150,205,255,.34); border-radius: calc(9px * var(--ix-k));
  box-shadow: inset 0 1px 0 rgba(220,240,255,.16), inset 0 0 calc(18px * var(--ix-k)) rgba(40,140,255,.10), 0 0 calc(22px * var(--ix-k)) rgba(20,110,255,.20); }
.ix-glass.ix-edge::before { content: ''; position: absolute; left: calc(-6px * var(--ix-k)); top: 18%; bottom: 18%; width: calc(2.4px * var(--ix-k)); border-radius: 2px;
  background: var(--ix-cyan); box-shadow: 0 0 calc(8px * var(--ix-k)) var(--ix-cyan), 0 0 calc(2px * var(--ix-k)) #fff; }

[data-era='2077'] .ix-glass { border-radius: calc(16px * var(--ix-k)); border-color: rgba(150,205,255,.16); background: linear-gradient(180deg, rgba(12,38,78,.93), rgba(3,11,27,.965)); box-shadow: inset 0 1px 0 rgba(220,240,255,.38), inset 0 -1px 0 rgba(150,205,255,.14), inset 0 0 calc(22px * var(--ix-k)) rgba(40,140,255,.12), 0 calc(10px * var(--ix-k)) calc(34px * var(--ix-k)) rgba(0,0,0,.45), 0 0 calc(26px * var(--ix-k)) rgba(20,110,255,.20); } [data-era='2077'] .ix-glass.ix-edge::before { display: none; }
.ix-edit { position: fixed; z-index: 24; box-sizing: border-box; padding: 0 calc(9px * var(--ix-k)); color: #f5fbff; caret-color: #fff; background: rgb(4,16,36); border: 1px solid rgb(117,209,255); border-radius: calc(6px * var(--ix-k)); outline: none; resize: none; font-family: var(--ix-font, Oxanium, 'Anek Bangla', 'Nirmala UI', sans-serif); font-weight: 500; color-scheme: dark; box-shadow: 0 0 calc(14px * var(--ix-k)) rgba(36,148,255,.35); }
textarea.ix-edit { padding-top: calc(6px * var(--ix-k)); line-height: 1.35; }
.ix-tip { z-index: 25; pointer-events: none; white-space: nowrap; padding: calc(5px * var(--ix-k)) calc(12px * var(--ix-k)); font-size: calc(14px * var(--ix-k));
  letter-spacing: .02em; opacity: 0; visibility: hidden; transform: translate(-50%, calc(-100% + 6px * var(--ix-k))); transition: opacity .14s ease-out, transform .18s ease-out, visibility 0s linear .18s; }
.ix-tip.ix-below { transform: translate(-50%, calc(-6px * var(--ix-k))); }
.ix-tip.ix-on { opacity: 1; visibility: visible; transform: translate(-50%, -100%); transition: opacity .14s ease-out, transform .18s ease-out, visibility 0s; }
.ix-tip.ix-below.ix-on { transform: translate(-50%, 0); }
.ix-tip kbd { font: inherit; color: var(--ix-faint); margin-left: calc(10px * var(--ix-k)); font-size: .92em; }

.ix-toast { z-index: 30; pointer-events: none; left: 50%; top: calc(var(--ix-toast-top, 132px) * var(--ix-k)); padding: calc(6px * var(--ix-k)) calc(18px * var(--ix-k));
  font-size: calc(15px * var(--ix-k)); width: max-content; min-width: calc(250px * var(--ix-k)); /* wide enough to cover the date it stands on */ text-align: center; max-width: min(92vw, calc(620px * var(--ix-k))); text-wrap: balance; overflow-wrap: anywhere; opacity: 0; visibility: hidden; transform: translate(-50%, calc(-8px * var(--ix-k)));
  transition: opacity .2s ease-out, transform .25s ease-out, visibility 0s linear .25s; }
.ix-toast.ix-on { opacity: 1; visibility: visible; transform: translate(-50%, 0); transition: opacity .2s ease-out, transform .25s ease-out, visibility 0s; }
.ix-toast .ix-dot { display: inline-block; width: calc(7px * var(--ix-k)); height: calc(7px * var(--ix-k)); border-radius: 50%; margin-right: calc(9px * var(--ix-k)); vertical-align: middle;
  background: var(--ix-ink); box-shadow: 0 0 calc(6px * var(--ix-k)) var(--ix-ink); }
.ix-toast::after { content: ''; position: absolute; left: calc(10px * var(--ix-k)); right: calc(10px * var(--ix-k)); bottom: 0; height: 1.5px; background: var(--ix-ink); opacity: .7; transform: scaleX(0); transform-origin: 0 50%; }
.ix-toast.ix-on.ix-a::after { animation: ix-left var(--ix-stay, 2s) linear; } .ix-toast.ix-on.ix-b::after { animation: ix-left2 var(--ix-stay, 2s) linear; }
@keyframes ix-left { from { transform: scaleX(1); } } @keyframes ix-left2 { from { transform: scaleX(1); } }
.ix-toast.ix-on .ix-dot { animation: ix-blip .5s ease-out; } @keyframes ix-blip { 0% { transform: scale(.2); } 45% { transform: scale(1.9); } }
.ix-toast.ix-acts.ix-on { pointer-events: auto; }
.ix-toast button { margin-left: calc(10px * var(--ix-k)); padding: calc(3px * var(--ix-k)) calc(12px * var(--ix-k)); border-radius: calc(5px * var(--ix-k)); border: 1px solid rgba(117,209,255,.55); background: rgba(36,148,255,.18); color: var(--ix-ice); font: inherit; cursor: pointer; }
.ix-toast button:hover, .ix-toast button:focus-visible { background: rgba(36,148,255,.38); outline: none; border-color: var(--ix-ink); }
.ix-toast.ix-good .ix-dot { background: rgb(117,245,204); box-shadow: 0 0 calc(6px * var(--ix-k)) rgb(117,245,204); }
.ix-toast.ix-warn .ix-dot { background: rgb(255,199,92); box-shadow: 0 0 calc(6px * var(--ix-k)) rgb(255,199,92); }

.ix-palette { position: fixed; inset: 0; z-index: 20; background: rgba(2,6,16,.38); animation: ix-fade .18s ease-out; }
.ix-pal { animation: ix-drop .34s cubic-bezier(.16,1,.3,1); }
.ix-palette.ix-out { opacity: 0; transition: opacity .15s ease-in; pointer-events: none; } .ix-palette.ix-out .ix-pal { transform: translate(-50%, calc(-8px * var(--ix-k))) scale(.985); transition: transform .15s ease-in; }
@keyframes ix-fade { from { opacity: 0; } }
@keyframes ix-drop { from { opacity: 0; transform: translate(-50%, calc(-18px * var(--ix-k))) scale(.97); } }
@keyframes ix-row { from { opacity: 0; transform: translateX(calc(-14px * var(--ix-k))); } }
.ix-first > .ix-item, .ix-first > .ix-group { animation: ix-row .32s cubic-bezier(.16,1,.3,1) backwards; }
.ix-pal::after { content: ''; position: absolute; left: 12%; right: 12%; top: -1px; height: 1px; background: linear-gradient(90deg, transparent, #fff, transparent); animation: ix-line .5s .05s cubic-bezier(.16,1,.3,1) backwards; } @keyframes ix-line { from { transform: scaleX(0); } }
.ix-pal { left: 50%; top: 15%; transform: translateX(-50%); width: min(calc(620px * var(--ix-k)), calc(100vw - 32px)); padding: calc(10px * var(--ix-k)); }
.ix-pal input { width: 100%; box-sizing: border-box; border: 0; outline: 0; background: rgba(2,10,26,.55); color: var(--ix-ice); font: 500 calc(19px * var(--ix-k)) var(--ix-font, Oxanium, 'Anek Bangla', 'Nirmala UI', sans-serif);
  padding: calc(11px * var(--ix-k)) calc(14px * var(--ix-k)); border-radius: calc(7px * var(--ix-k)); border-bottom: 1px solid rgba(117,209,255,.45); caret-color: var(--ix-ink); }
.ix-pal input::placeholder { color: var(--ix-faint); opacity: .75; }
.ix-list { position: relative; max-height: min(calc(440px * var(--ix-k)), 60vh); overflow-y: auto; margin-top: calc(8px * var(--ix-k)); scrollbar-width: thin; scrollbar-color: rgba(117,209,255,.4) transparent; }
.ix-group { color: var(--ix-faint); font-size: calc(12.5px * var(--ix-k)); letter-spacing: .08em; text-transform: uppercase; padding: calc(8px * var(--ix-k)) calc(12px * var(--ix-k)) calc(3px * var(--ix-k)); }
.ix-item { position: relative; transition: color .14s; display: flex; align-items: center; gap: calc(10px * var(--ix-k)); padding: calc(7px * var(--ix-k)) calc(12px * var(--ix-k)); border-radius: calc(6px * var(--ix-k)); cursor: default;
  color: var(--ix-mist); font-size: calc(15.5px * var(--ix-k)); border: 1px solid transparent; }
.ix-item b { color: var(--ix-ice); font-weight: 700; }
.ix-item .ix-kind { margin-left: auto; color: var(--ix-faint); font-size: calc(12.5px * var(--ix-k)); }
.ix-item .ix-keys { color: var(--ix-faint); font-size: calc(12.5px * var(--ix-k)); border: 1px solid rgba(117,209,255,.3); border-radius: 4px; padding: 0 calc(5px * var(--ix-k)); }
.ix-item.ix-sel { color: var(--ix-ice); }
/* the one light behind the chosen row, gliding from row to row */
.ix-bar { position: absolute; left: 0; right: 0; top: 0; box-sizing: border-box; border-radius: calc(6px * var(--ix-k)); background: linear-gradient(90deg, rgba(36,148,255,.30), rgba(36,148,255,.08)); border: 1px solid rgba(150,205,255,.40); box-shadow: inset 2px 0 0 var(--ix-ink); transition: transform .16s cubic-bezier(.2,.9,.3,1); }
.ix-none { color: var(--ix-faint); padding: calc(14px * var(--ix-k)); font-size: calc(15px * var(--ix-k)); }
.ix-foot { color: var(--ix-faint); font-size: calc(12px * var(--ix-k)); padding: calc(8px * var(--ix-k)) calc(12px * var(--ix-k)) calc(2px * var(--ix-k)); letter-spacing: .03em; }
/* Bangla: no wide-spaced capitals, a little more line height so vowel signs above and below are never cut */
:lang(bn) .ix-glass { line-height: 1.55; }
:lang(bn) .ix-group, :lang(bn) .ix-foot, :lang(bn) .ix-tip { letter-spacing: 0; text-transform: none; }
:lang(bn) .ix-group { font-size: calc(13.5px * var(--ix-k)); font-weight: 600; }
@media (prefers-reduced-motion: reduce) { .ix-tip, .ix-toast, .ix-tip.ix-on, .ix-toast.ix-on { transition: none; } .ix-palette, .ix-palette *, .ix-pal::after, .ix-toast::after, .ix-toast .ix-dot { animation: none !important; transition: none !important; } }
`;
  const st = document.createElement('style'); st.dataset.ix = '1'; st.textContent = themeCss(css); document.head.appendChild(st);
}
