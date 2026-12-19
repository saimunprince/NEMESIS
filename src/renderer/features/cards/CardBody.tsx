import { useState } from 'react';
import { language } from '../../i18n';
import type { BarData, Card, FlowData, QuizData, TableCell, TableData, TimelineData } from './types';
import { kx } from './strings';

/**
 * Plan R5: the app's own drawing of each card kind. Every value is shown as text (React escapes
 * it); nothing from the brain is ever read as HTML, a style or a link.
 */

let numberFormat: { lang: string; fmt: Intl.NumberFormat } | null = null;
export function formatNumber(value: number): string {
  const lang = language();
  if (!numberFormat || numberFormat.lang !== lang) numberFormat = { lang, fmt: new Intl.NumberFormat(lang === 'bn' ? 'bn-BD' : undefined, { maximumFractionDigits: 2 }) };
  return numberFormat.fmt.format(value);
}

const cellText = (cell: TableCell) => (typeof cell === 'number' ? formatNumber(cell) : cell);

function TableCard({ data }: { data: TableData }) {
  return (
    <div className="nx-acard-scroll">
      <table className="nx-acard-table">
        <thead>
          <tr>
            {data.columns.map((c, i) => (
              <th key={i} scope="col">
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.rows.map((row, r) => (
            <tr key={r}>
              {row.map((cell, c) => (
                <td key={c} data-num={typeof cell === 'number' ? 'true' : undefined}>
                  {cellText(cell)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Where a bar starts and how wide it is, in % of the track, with zero inside the range (pure). */
export function barGeometry(values: readonly number[]): { zero: number; bars: { left: number; width: number }[] } {
  const lo = Math.min(0, ...values);
  const hi = Math.max(0, ...values);
  const span = hi - lo || 1;
  const zero = ((0 - lo) / span) * 100;
  return {
    zero,
    bars: values.map((v) => {
      const width = (Math.abs(v) / span) * 100;
      return { left: v < 0 ? zero - width : zero, width };
    }),
  };
}

function BarCard({ data }: { data: BarData }) {
  const geo = barGeometry(data.bars.map((b) => b.value));
  const unit = data.unit ? ` ${data.unit}` : '';
  return (
    <div className="nx-acard-scroll">
      <ul className="nx-acard-bars" aria-label={kx('cards.chart')}>
        {data.bars.map((b, i) => (
          <li key={i} className="nx-acard-bar">
            <span className="nx-acard-bar-label">{b.label}</span>
            <span className="nx-acard-bar-track" aria-hidden="true">
              {geo.zero > 0 && geo.zero < 100 && <span className="nx-acard-bar-zero" style={{ left: `${geo.zero}%` }} />}
              <span className="nx-acard-bar-fill" data-neg={b.value < 0 ? 'true' : undefined} style={{ left: `${geo.bars[i].left}%`, width: `${geo.bars[i].width}%` }} />
            </span>
            <span className="nx-acard-bar-value">
              {formatNumber(b.value)}
              {unit}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function TimelineCard({ data }: { data: TimelineData }) {
  return (
    <div className="nx-acard-scroll">
      <ol className="nx-acard-timeline">
        {data.events.map((e, i) => (
          <li key={i}>
            <span className="nx-acard-when">{e.when}</span>
            <span className="nx-acard-what">{e.label}</span>
            {e.detail && <span className="nx-acard-detail">{e.detail}</span>}
          </li>
        ))}
      </ol>
    </div>
  );
}

function FlowCard({ data }: { data: FlowData }) {
  return (
    <div className="nx-acard-scroll">
      <ol className="nx-acard-flow">
        {data.steps.map((s, i) => (
          <li key={i} aria-label={kx('cards.step', { n: i + 1 })}>
            <span className="nx-acard-flow-box">
              <span className="nx-acard-what">{s.label}</span>
              {s.detail && <span className="nx-acard-detail">{s.detail}</span>}
            </span>
            {i < data.steps.length - 1 && <span className="nx-acard-flow-arrow" aria-hidden="true" />}
          </li>
        ))}
      </ol>
    </div>
  );
}

function QuizCard({ data }: { data: QuizData }) {
  const [at, setAt] = useState(0);
  const [picked, setPicked] = useState<number | null>(null);
  const [right, setRight] = useState(0);
  const total = data.questions.length;
  if (at >= total) {
    return (
      <div className="nx-acard-quiz" role="status">
        <p className="nx-acard-what">{kx('cards.score', { right, total })}</p>
        <button
          type="button"
          className="nx-acard-quiz-next"
          onClick={() => {
            setAt(0);
            setPicked(null);
            setRight(0);
          }}
        >
          {kx('cards.again')}
        </button>
      </div>
    );
  }
  const q = data.questions[at];
  return (
    <div className="nx-acard-scroll">
      <div className="nx-acard-quiz">
        <p className="nx-acard-detail">{kx('cards.question', { n: at + 1, total })}</p>
        <p className="nx-acard-what">{q.question}</p>
        <div className="nx-acard-choices" role="group" aria-label={q.question}>
          {q.choices.map((c, j) => (
            <button
              key={j}
              type="button"
              className="nx-acard-choice"
              data-state={picked === null ? undefined : j === q.answer ? 'right' : j === picked ? 'wrong' : undefined}
              disabled={picked !== null}
              onClick={() => {
                setPicked(j);
                if (j === q.answer) setRight((n) => n + 1);
              }}
            >
              {c}
            </button>
          ))}
        </div>
        {picked !== null && (
          <div role="status">
            <p className="nx-acard-what">{picked === q.answer ? kx('cards.right') : kx('cards.wrong', { answer: q.choices[q.answer] })}</p>
            {q.explain && <p className="nx-acard-detail">{q.explain}</p>}
            <button
              type="button"
              className="nx-acard-quiz-next"
              onClick={() => {
                setAt((n) => n + 1);
                setPicked(null);
              }}
            >
              {kx('cards.next')}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

/** The body of one card, by its kind. */
export function CardBody({ card }: { card: Card }) {
  switch (card.kind) {
    case 'table':
      return <TableCard data={card.data} />;
    case 'bar':
      return <BarCard data={card.data} />;
    case 'timeline':
      return <TimelineCard data={card.data} />;
    case 'flow':
      return <FlowCard data={card.data} />;
    case 'quiz':
      return <QuizCard data={card.data} />;
    default:
      return null;
  }
}
