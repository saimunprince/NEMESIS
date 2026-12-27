// Parts adapted from ITACHI (https://github.com/techgptoffical/ITACHI, commit 63225c2), MIT License, Copyright (c) 2026 the ITACHI project.
import { Arc, Brackets, Line, Ticks, onCircle } from './kit';

interface Props {
  /** The centre and the outer radius of the tick band, in the pixels of the surrounding `<svg>`. */
  cx: number;
  cy: number;
  r: number;
  /** The time it shows. */
  now: Date;
}

/**
 * The dial round the orb, which is a real clock (plan row U15): 144 fine ticks, 60 minute ticks,
 * 12 hour ticks, an arc for the minutes passed, an hour and a minute marker, two slow arc sets
 * turning against each other, four cardinal ticks with dots and four corner brackets.
 */
export function Dial({ cx, cy, r, now }: Props) {
  const minutes = now.getMinutes() + now.getSeconds() / 60;
  const minuteTurn = minutes / 60;
  const hourTurn = ((now.getHours() % 12) + minutes / 60) / 12;
  const marker = (turn: number, key: string) => {
    const [x0, y0] = onCircle(cx, cy, r - 13, turn);
    const [x1, y1] = onCircle(cx, cy, r + 3, turn);
    return <Line key={key} x0={x0} y0={y0} x1={x1} y1={y1} width={4.5} tone="ice" glow />;
  };
  const box = r + 10;
  return (
    <g className="ck-dial">
      <Ticks cx={cx} cy={cy} r={r - 5} length={5} count={144} width={1} opacity={0.5} />
      <Ticks cx={cx} cy={cy} r={r - 9} length={9} count={60} skipEvery={5} width={1.2} tone="ink" opacity={0.75} />
      <Ticks cx={cx} cy={cy} r={r - 13} length={13} count={12} width={2} tone="ice" opacity={0.9} />
      <circle className="ck-arc" cx={cx} cy={cy} r={r - 18} strokeWidth={1} opacity={0.28} />
      <Arc cx={cx} cy={cy} r={r - 18} start={0} sweep={minuteTurn} width={2.4} tone="ink" glow />
      {marker(hourTurn, 'h')}
      {marker(minuteTurn, 'm')}
      {/* Two arc sets turning slowly against each other. */}
      <g className="ck-dial-turn" style={{ transformOrigin: `${cx}px ${cy}px` }}>
        <Arc cx={cx} cy={cy} r={r * 0.83} start={0.04} sweep={0.2} width={2.2} glow />
        <Arc cx={cx} cy={cy} r={r * 0.83} start={0.4} sweep={0.09} width={2.2} tone="ink" />
        <Arc cx={cx} cy={cy} r={r * 0.83} start={0.62} sweep={0.27} width={2.2} glow />
      </g>
      <g className="ck-dial-turn" data-back="true" style={{ transformOrigin: `${cx}px ${cy}px` }}>
        <Arc cx={cx} cy={cy} r={r * 0.74} start={0.12} sweep={0.14} width={1.6} tone="ink" />
        <Arc cx={cx} cy={cy} r={r * 0.74} start={0.47} sweep={0.22} width={1.6} glow />
        <Arc cx={cx} cy={cy} r={r * 0.74} start={0.83} sweep={0.07} width={1.6} tone="ink" />
      </g>
      {[0, 0.25, 0.5, 0.75].map((turn) => {
        const [x0, y0] = onCircle(cx, cy, r + 14, turn);
        const [x1, y1] = onCircle(cx, cy, r + 44, turn);
        return (
          <g key={turn}>
            <Line x0={x0} y0={y0} x1={x1} y1={y1} width={1.4} tone="ink" opacity={0.8} />
            <circle cx={x1} cy={y1} r={2} fill="var(--ck-ice)" />
          </g>
        );
      })}
      <Brackets x={cx - box} y={cy - box} w={box * 2} h={box * 2} arm={30} tone="ink" glow />
    </g>
  );
}
