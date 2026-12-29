// the cockpit draws its icons with Windows' own "Segoe Fluent Icons" face. That face is Microsoft's and cannot be bundled, so where it is
// missing (Linux) the same symbols are drawn here as plain line art on a 24-unit grid, keyed by the same code points.

const P: Record<string, string> = {
  '\uE8BD': 'M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v7a2.5 2.5 0 0 1-2.5 2.5H11l-4.5 4V16A2.5 2.5 0 0 1 4 13.5z M8 8.7h8 M8 11.7h5',   // chat
  '\uEA8F': 'M6 10a6 6 0 0 1 12 0c0 5 2 6.5 2 6.5H4S6 15 6 10z M10 19.5a2.2 2.2 0 0 0 4 0',   // bell
  '\uE720': 'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z M18.5 11a6.5 6.5 0 0 1-13 0 M12 17.5V21 M9 21h6',            // microphone
  '\uE765': 'M2.5 7.5a1.5 1.5 0 0 1 1.5-1.5h16a1.5 1.5 0 0 1 1.5 1.5v9a1.5 1.5 0 0 1-1.5 1.5H4a1.5 1.5 0 0 1-1.5-1.5z M6 10h.01 M9.3 10h.01 M12.6 10h.01 M15.9 10h.01 M18 10h.01 M6.5 14.2h11', // keyboard
  '\uE787': 'M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v11a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 17.5z M4 8.5h16 M8 12h.01 M12 12h.01 M16 12h.01 M8 15.5h.01 M12 15.5h.01', // calendar
  '\uE9D9': 'M3.5 6A2.5 2.5 0 0 1 6 3.5h12A2.5 2.5 0 0 1 20.5 6v12a2.5 2.5 0 0 1-2.5 2.5H6A2.5 2.5 0 0 1 3.5 18z M6.5 13.5l2.5-4 3 6 2.5-7 2 5h1.5', // diagnostic
  '\uEDA2': 'M2.5 10a2.5 2.5 0 0 1 2.5-2.5h14a2.5 2.5 0 0 1 2.5 2.5v4a2.5 2.5 0 0 1-2.5 2.5H5A2.5 2.5 0 0 1 2.5 14z M6 12h7',  // drive
  '\uE71B': 'M9.5 7.5H7a4.5 4.5 0 0 0 0 9h2.5 M14.5 7.5H17a4.5 4.5 0 0 1 0 9h-2.5 M8 12h8',                                   // link
  '\uE7B3': 'M3 15.5a9.5 9.5 0 0 1 18 0 M12 11.5a3 3 0 1 1 0 6 3 3 0 0 1 0-6z',                                                   // eye
  '\uE916': 'M12 4.5a8.5 8.5 0 1 1 0 17 8.5 8.5 0 0 1 0-17z M12 8.5V13l3 2 M9.5 2h5',
  '\uE721': 'M10.5 4.5a6 6 0 1 0 0 12a6 6 0 0 0 0-12z M15 15l5 5',   // search
  '\uE711': 'M5.5 5.5l13 13 M18.5 5.5l-13 13',                                                                                    // close
  '\uE950': 'M7 7h10v10H7z M10 3.5V7 M14 3.5V7 M10 17v3.5 M14 17v3.5 M3.5 10H7 M3.5 14H7 M17 10h3.5 M17 14h3.5',                 // processor
  '\uEEA0': 'M2.5 8h19v7.5h-19z M6 15.5V19 M10 15.5V19 M14 15.5V19 M18 15.5V19 M6 11h2 M11 11h2 M16 11h2',                         // memory
  '\uE7F1': 'M2.5 8h19v7.5h-19z M6 15.5V19 M10 15.5V19 M14 15.5V19 M18 15.5V19 M6 11h2 M11 11h2 M16 11h2',
  '\uE7F4': 'M3 5h18v11.5H3z M8.5 20.5h7 M12 16.5v4',                                                                              // display
  '\uE968': 'M4 4.5h16v11H4z M12 15.5v4 M7.5 19.5h9',                                                                              // network
  '\uE83E': 'M2.5 8h16v8h-16z M21 10.5v3 M11.5 9.5l-2.5 3h4l-2.5 3',                                                               // charging
  '\uE83F': 'M2.5 8h16v8h-16z M21 10.5v3 M5 10.5h8v3H5z',                                                                          // battery
  '\uE701': 'M2.5 9a14 14 0 0 1 19 0 M5.5 12.3a9.5 9.5 0 0 1 13 0 M8.7 15.6a5 5 0 0 1 6.6 0 M12 19h.01',                           // connected
  '\uEB55': 'M9 2.5v4.5 M15 2.5v4.5 M6.5 7h11v4a5.5 5.5 0 0 1-11 0z M12 16.5v5',                                                   // unplugged
  '\uE753': 'M7.5 18.5a4.5 4.5 0 1 1 .9-8.9 6 6 0 0 1 11.1 1.9 3.5 3.5 0 0 1-.5 7z',                                               // cloud
  '\uE943': 'M8.5 7l-5 5 5 5 M15.5 7l5 5-5 5',                                                                                     // code
  '\uE715': 'M3 6h18v12H3z M3 7l9 6.5L21 7',                                                                                       // mail
  '\uE8EA': 'M8 2.5h8A1.5 1.5 0 0 1 17.5 4v16a1.5 1.5 0 0 1-1.5 1.5H8A1.5 1.5 0 0 1 6.5 20V4A1.5 1.5 0 0 1 8 2.5z M11 18.5h2',     // phone
  '\uE80A': 'M4 4h16v16H4z M4 9.5h16 M4 15h16 M10 4v16',                                                                           // sheet
  '\uE714': 'M3 6.5h12v11H3z M15 10.5l6-3.5v10l-6-3.5',                                                                            // video
  '\uE8B7': 'M3 6.5A1.5 1.5 0 0 1 4.5 5h5l2 2.5h8A1.5 1.5 0 0 1 21 9v8.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z',              // folder
  '\uE8A5': 'M6 3h8l4 4v14H6z M14 3v4h4 M9 11.5h6 M9 14.5h6 M9 17.5h4',                                                            // document
  '\uEB9F': 'M3 5h18v14H3z M3 16l5-5 4 4 3-3 6 5 M15.5 9h.01',                                                                     // picture
  '\uE8D6': 'M9 17.5V5l10-2v12.5 M6.5 15a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5z M16.5 13a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5z',     // music
  '\uE7B8': 'M4 7.5L12 3.5l8 4v9l-8 4-8-4z M4 7.5l8 4 8-4 M12 11.5v9',                                                             // package
  '\uECAA': 'M4 4h7v7H4z M13 4h7v7h-7z M4 13h7v7H4z M13 13h7v7h-7z',                                                               // program
  '\uE8D2': 'M5 19L12 4l7 15 M7.8 13.5h8.4',                                                                                       // text
  '\uE790': 'M12 3.5a8.5 8.5 0 1 0 0 17c1.5 0 2-1 1.5-2-.6-1.4.2-2.5 1.8-2.5H18a2.5 2.5 0 0 0 2.5-2.7A8.6 8.6 0 0 0 12 3.5z M8 10h.01 M12 7.5h.01 M16 10h.01', // colour
  '\uE8EF': 'M6 3h12v18H6z M9 6.5h6 M9 11h.01 M12 11h.01 M15 11h.01 M9 14.5h.01 M12 14.5h.01 M15 14.5h.01 M9 18h.01 M12 18h3',     // number
  '\uE9D5': 'M4 6.5l1.5 1.5L8 5 M11 6.5h9 M4 12.5L5.5 14 8 11 M11 12.5h9 M4 18.5l1.5 1.5L8 17 M11 18.5h9',                         // list with ticks
  '\uE8A9': 'M3.5 4.5h7v6h-7z M13.5 4.5h7v6h-7z M3.5 13.5h7v6h-7z M13.5 13.5h7v6h-7z',                                              // arrangement
  '\uE7C3': 'M6 3h8l4 4v14H6z M14 3v4h4',                                                                                          // page
  '\uE945': 'M13 3L5.5 13.5H11L10 21l8-10.5h-5.5z',                                                                                // action
  '\uE768': 'M7 4.5l12 7.5-12 7.5z',                                                                                             // play
  '\uE769': 'M8 5v14 M16 5v14',                                                                                                    // pause
  '\uE892': 'M18 5.5l-9.5 6.5 9.5 6.5z M6 5.5v13',                                                                               // back
  '\uE893': 'M6 5.5l9.5 6.5L6 18.5z M18 5.5v13',                                                                                 // next
  '\uE767': 'M4 9.5v5h3.5l4.5 4V5.5l-4.5 4z M15.5 9a4 4 0 0 1 0 6 M18 6.5a7.5 7.5 0 0 1 0 11',                                    // sound
  '\uE74F': 'M4 9.5v5h3.5l4.5 4V5.5l-4.5 4z M15.5 9.5l5 5 M20.5 9.5l-5 5',                                                      // no sound
  '\uE77F': 'M7 5h10v15H7z M9.5 3.5h5v3h-5z M9.5 11h5 M9.5 14.5h5',                                                                 // clipboard
  '\uE737': 'M3.5 5h17v14h-17z M3.5 9h17',                                                                                          // window
  '\uE897': 'M12 3.5a8.5 8.5 0 1 1 0 17 8.5 8.5 0 0 1 0-17z M9.5 9.7a2.5 2.5 0 1 1 3.6 2.3c-.8.4-1.1.9-1.1 1.8 M12 16.7h.01',       // question
  '\uE73E': 'M4.5 12.5l5 5L19.5 7',                                                                                               // tick
  '\uEA3A': 'M12 4a8 8 0 1 1 0 16 8 8 0 0 1 0-16z',   // ring
  '\uF272': 'M12 3.5a8.5 8.5 0 1 1 0 17 8.5 8.5 0 0 1 0-17z M12 7.5a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9z M12 12h.01',   // target
};
/** The names a window's rows may ask for. Anything else is drawn as its first letter. */
export const ICONS: Record<string, string> = { memory: '\uEEA0', ring: '\uEA3A', target: '\uF272', folder: '\uE8B7', file: '\uE8A5', picture: '\uEB9F', music: '\uE8D6', video: '\uE714', package: '\uE7B8', app: '\uECAA', code: '\uE943', sheet: '\uE80A', text: '\uE8D2', colour: '\uE790', number: '\uE8EF', link: '\uE71B', list: '\uE9D5', layout: '\uE8A9', page: '\uE7C3', action: '\uE945',
  bell: '\uEA8F', question: '\uE897', clipboard: '\uE77F', window: '\uE737', calendar: '\uE787', mail: '\uE715', phone: '\uE8EA', mic: '\uE720', chat: '\uE8BD', drive: '\uEDA2', network: '\uE968', processor: '\uE950', clock: '\uE916', tick: '\uE73E', sound: '\uE767', eye: '\uE7B3', cloud: '\uE753', settings: '\uE713' };
const cache = new Map<string, Path2D>();

function gear(): Path2D {
  const p = new Path2D(); const n = 8, ro = 9.5, ri = 7.4;
  for (let i = 0; i < n * 4; i++) { const a = (i / (n * 4)) * Math.PI * 2 - Math.PI / 2 + Math.PI / (n * 4); const r = (i % 4 < 2) ? ro : ri; const x = 12 + Math.cos(a) * r, y = 12 + Math.sin(a) * r; i === 0 ? p.moveTo(x, y) : p.lineTo(x, y); }
  p.closePath(); p.moveTo(15, 12); p.arc(12, 12, 3, 0, Math.PI * 2); return p;
}

/** Draws one icon in the em box at (x, top) of `size` pixels, in the current fill colour. */
export function drawIcon(g: CanvasRenderingContext2D, ch: string, x: number, top: number, size: number) {
  let path = cache.get(ch);
  if (!path) { path = ch === '\uE713' ? gear() : P[ch] ? new Path2D(P[ch]) : new Path2D('M6 6h12v12H6z'); cache.set(ch, path); }
  g.save(); g.translate(x, top); g.scale(size / 24, size / 24); g.lineWidth = 1.6; g.lineCap = 'round'; g.lineJoin = 'round'; g.strokeStyle = g.fillStyle; g.stroke(path); g.restore();
}
