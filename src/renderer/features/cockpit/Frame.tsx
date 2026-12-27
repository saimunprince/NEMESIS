/**
 * Parts adapted from ITACHI (https://github.com/techgptoffical/ITACHI, commit 63225c2), MIT License,
 * Copyright (c) 2026 the ITACHI project. The frame's parts (top and bottom bars with cut corners,
 * a hairline inside, dashes and lamps, side scales, connector lines) follow its cockpit; drawn
 * fresh as SVG.
 */
import { Line } from '../../components/cockpit/kit';

interface Props {
  w: number;
  h: number;
  /** The dial: where the connector lines start. */
  centre: { x: number; y: number };
  reach: number;
  /** Stage x of the inner edge of each column, when that column has a panel. */
  leftEdge?: number;
  rightEdge?: number;
}

const TOP = 21;
const BOTTOM = 32;
const INSET = 9;

/** The machined frame round the stage (plan row U12). Decoration only: nothing here is a reading. */
export function Frame({ w, h, centre, reach, leftEdge, rightEdge }: Props) {
  const cut = 26;
  // The top bar leaves a notch for the crown; the bottom bar is whole.
  const notch = { x0: w / 2 - 190, x1: w / 2 + 190 };
  const top = `M0,0 H${w} V${TOP} H${notch.x1 + 16} L${notch.x1},${TOP - 13} H${notch.x0} L${notch.x0 - 16},${TOP} H0 Z`;
  const bottom = `M0,${h} H${w} V${h - BOTTOM} H${w - 300} L${w - 316},${h - BOTTOM + 12} H316 L300,${h - BOTTOM} H0 Z`;
  const hair = `M${INSET + cut},${TOP + INSET} H${w - INSET - cut} L${w - INSET},${TOP + INSET + cut} V${h - BOTTOM - INSET - cut} L${w - INSET - cut},${h - BOTTOM - INSET} H${INSET + cut} L${INSET},${h - BOTTOM - INSET - cut} V${TOP + INSET + cut} Z`;
  let dashes = '';
  for (let x = 60; x < w - 40; x += 44) {
    if (x > notch.x0 - 40 && x < notch.x1 + 40) continue;
    dashes += `M${x},${TOP - 7} h16 `;
  }
  let scale = '';
  for (let i = 0; i <= 24; i += 1) {
    const y = h / 2 - 150 + i * 12.5;
    const len = i % 6 === 0 ? 9 : 4;
    scale += `M${INSET + 5},${y} h${len} M${w - INSET - 5},${y} h${-len} `;
  }
  return (
    <g className="ck-frame" aria-hidden="true">
      <path className="ck-frame-plate" d={top} />
      <path className="ck-frame-plate" d={bottom} />
      <path className="ck-frame-hair" d={hair} />
      <path className="ck-frame-dash" d={dashes} />
      <path className="ck-frame-dash" d={scale} />
      {[70, 96, 122].map((x) => (
        <circle key={x} className="ck-frame-lamp" cx={x} cy={h - BOTTOM / 2} r={2.2} />
      ))}
      {[70, 96, 122].map((x) => (
        <circle key={`r${x}`} className="ck-frame-lamp" cx={w - x} cy={h - BOTTOM / 2} r={2.2} />
      ))}
      {leftEdge != null && (
        <>
          <Line x0={centre.x - reach} y0={centre.y} x1={leftEdge + 26} y1={centre.y} width={1} opacity={0.32} />
          <circle className="ck-frame-node" cx={leftEdge + 26} cy={centre.y} r={2.6} />
        </>
      )}
      {rightEdge != null && (
        <>
          <Line x0={centre.x + reach} y0={centre.y} x1={rightEdge - 26} y1={centre.y} width={1} opacity={0.32} />
          <circle className="ck-frame-node" cx={rightEdge - 26} cy={centre.y} r={2.6} />
        </>
      )}
    </g>
  );
}
