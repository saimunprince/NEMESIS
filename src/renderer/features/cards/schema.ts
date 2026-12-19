import type { Card, CardKind, TableCell } from './types';

/**
 * Plan R5: the strict check of an answer card's data, the same rules as the main process's
 * electron/services/answer-cards-schema.js (tests/node/answer-cards.test.js runs both on the same
 * cases, ./cardCases.json). Used by the `show_card` tool before it asks main, and by the card
 * window before it draws: only a card that passes is drawn. The caps are first values.
 */

export const KINDS: readonly CardKind[] = ['table', 'bar', 'timeline', 'flow', 'quiz'];

export const LIMITS = {
  title: 80,
  note: 160,
  json: 8000,
  table: { columns: 6, rows: 20, column: 40, cell: 80 },
  bar: { bars: 12, label: 40, unit: 12, value: 1e15 },
  timeline: { events: 12, when: 40, label: 80, detail: 160 },
  flow: { minSteps: 2, steps: 10, label: 60, detail: 160 },
  quiz: { questions: 5, question: 200, minChoices: 2, choices: 4, choice: 80, explain: 200 },
} as const;

// eslint-disable-next-line no-control-regex
const BAD_CHARS = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;

class CardError extends Error {}

function fail(message: string): never {
  throw new CardError(message);
}

type Obj = Record<string, unknown>;

const isPlainObject = (v: unknown): v is Obj => Boolean(v) && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

function objectAt(v: unknown, where: string, allowed: readonly string[]): Obj {
  if (!isPlainObject(v)) fail(`${where} must be an object.`);
  for (const key of Object.keys(v)) {
    if (!allowed.includes(key)) fail(`${where} has an unknown field "${String(key).slice(0, 40)}".`);
  }
  return v;
}

function textAt(v: unknown, where: string, max: number): string;
function textAt(v: unknown, where: string, max: number, opts: { optional: true }): string | undefined;
function textAt(v: unknown, where: string, max: number, opts?: { optional: true }): string | undefined {
  const optional = opts?.optional === true;
  if (v === undefined && optional) return undefined;
  if (typeof v !== 'string') fail(`${where} must be text.`);
  const text = v.replace(/\s+/g, ' ').trim();
  if (!text) {
    if (optional) return undefined;
    fail(`${where} is empty.`);
  }
  if (BAD_CHARS.test(text)) fail(`${where} holds a control character.`);
  if (text.length > max) fail(`${where} is too long (at most ${max} characters).`);
  return text;
}

function numberAt(v: unknown, where: string, max: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) fail(`${where} must be a number.`);
  if (Math.abs(v) > max) fail(`${where} is too large.`);
  return v;
}

function listAt(v: unknown, where: string, min: number, max: number): unknown[] {
  if (!Array.isArray(v)) fail(`${where} must be a list.`);
  if (v.length < min) fail(`${where} needs at least ${min} item${min === 1 ? '' : 's'}.`);
  if (v.length > max) fail(`${where} has too many items (at most ${max}).`);
  return v;
}

function table(raw: unknown) {
  const L = LIMITS.table;
  const d = objectAt(raw, 'data', ['columns', 'rows']);
  const columns = listAt(d.columns, 'data.columns', 1, L.columns).map((c, i) => textAt(c, `data.columns[${i}]`, L.column));
  const rows = listAt(d.rows, 'data.rows', 1, L.rows).map((row, r) => {
    const cells = listAt(row, `data.rows[${r}]`, 0, L.columns);
    if (cells.length !== columns.length) fail(`data.rows[${r}] has ${cells.length} cells; the table has ${columns.length} columns.`);
    return cells.map((cell, c): TableCell => {
      const where = `data.rows[${r}][${c}]`;
      if (typeof cell === 'number') return numberAt(cell, where, LIMITS.bar.value);
      if (typeof cell === 'string' && !cell.trim()) return '';
      return textAt(cell, where, L.cell);
    });
  });
  return { columns, rows };
}

function bar(raw: unknown) {
  const L = LIMITS.bar;
  const d = objectAt(raw, 'data', ['bars', 'unit']);
  const unit = textAt(d.unit, 'data.unit', L.unit, { optional: true });
  const bars = listAt(d.bars, 'data.bars', 1, L.bars).map((b, i) => {
    const one = objectAt(b, `data.bars[${i}]`, ['label', 'value']);
    return { label: textAt(one.label, `data.bars[${i}].label`, L.label), value: numberAt(one.value, `data.bars[${i}].value`, L.value) };
  });
  return unit === undefined ? { bars } : { unit, bars };
}

function timeline(raw: unknown) {
  const L = LIMITS.timeline;
  const d = objectAt(raw, 'data', ['events']);
  const events = listAt(d.events, 'data.events', 1, L.events).map((e, i) => {
    const one = objectAt(e, `data.events[${i}]`, ['when', 'label', 'detail']);
    const out = { when: textAt(one.when, `data.events[${i}].when`, L.when), label: textAt(one.label, `data.events[${i}].label`, L.label) };
    const detail = textAt(one.detail, `data.events[${i}].detail`, L.detail, { optional: true });
    return detail === undefined ? out : { ...out, detail };
  });
  return { events };
}

function flow(raw: unknown) {
  const L = LIMITS.flow;
  const d = objectAt(raw, 'data', ['steps']);
  const steps = listAt(d.steps, 'data.steps', L.minSteps, L.steps).map((s, i) => {
    const one = objectAt(s, `data.steps[${i}]`, ['label', 'detail']);
    const out = { label: textAt(one.label, `data.steps[${i}].label`, L.label) };
    const detail = textAt(one.detail, `data.steps[${i}].detail`, L.detail, { optional: true });
    return detail === undefined ? out : { ...out, detail };
  });
  return { steps };
}

function quiz(raw: unknown) {
  const L = LIMITS.quiz;
  const d = objectAt(raw, 'data', ['questions']);
  const questions = listAt(d.questions, 'data.questions', 1, L.questions).map((q, i) => {
    const one = objectAt(q, `data.questions[${i}]`, ['question', 'choices', 'answer', 'explain']);
    const question = textAt(one.question, `data.questions[${i}].question`, L.question);
    const choices = listAt(one.choices, `data.questions[${i}].choices`, L.minChoices, L.choices).map((c, j) => textAt(c, `data.questions[${i}].choices[${j}]`, L.choice));
    const answer = one.answer;
    if (typeof answer !== 'number' || !Number.isInteger(answer) || answer < 0 || answer >= choices.length) {
      fail(`data.questions[${i}].answer must be the number of the right choice, from 0 to ${choices.length - 1}.`);
    }
    const out = { question, choices, answer };
    const explain = textAt(one.explain, `data.questions[${i}].explain`, L.explain, { optional: true });
    return explain === undefined ? out : { ...out, explain };
  });
  return { questions };
}

const DATA: Record<CardKind, (raw: unknown) => unknown> = { table, bar, timeline, flow, quiz };

export type CardCheck = { ok: true; card: Card } | { ok: false; error: string };

/** Check one card `{ kind, title, note?, data }`; only the cleaned card that comes back is drawn. */
export function validateCard(raw: unknown): CardCheck {
  try {
    let size = 0;
    try {
      size = JSON.stringify(raw)?.length ?? 0;
    } catch {
      fail('The card is not plain data.');
    }
    if (size > LIMITS.json) fail(`The card is too large (at most ${LIMITS.json} characters as JSON).`);
    const top = objectAt(raw, 'The card', ['kind', 'title', 'note', 'data']);
    if (typeof top.kind !== 'string' || !(KINDS as readonly string[]).includes(top.kind)) fail(`kind must be one of: ${KINDS.join(', ')}.`);
    const kind = top.kind as CardKind;
    const title = textAt(top.title, 'title', LIMITS.title);
    const note = textAt(top.note, 'note', LIMITS.note, { optional: true });
    const data = DATA[kind](top.data);
    const card = { kind, title, ...(note === undefined ? null : { note }), data } as Card;
    return { ok: true, card };
  } catch (err) {
    if (err instanceof CardError) return { ok: false, error: err.message };
    return { ok: false, error: 'The card could not be read.' };
  }
}
