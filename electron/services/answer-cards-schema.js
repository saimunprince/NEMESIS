'use strict';
/**
 * Plan R5 (answer cards): the strict schema a card's data must meet before anything is drawn.
 *
 * The brain sends DATA only: a kind, a title and the numbers / rows / steps of the card. It never
 * sends HTML, script or styles; the app's own components draw the card from this data. Everything
 * here is checked: types, lengths and counts, and no key that is not in the schema. Text is
 * trimmed and its runs of white space become one space; control and text-direction characters are
 * refused. Anything that fails is refused as a whole (no half-drawn card): the tool then tells the
 * brain to answer in plain words instead.
 *
 * The same rules are written for the card window's page in
 * src/renderer/features/cards/schema.ts; tests/node/answer-cards.test.js runs both on the same cases.
 * The caps are first values, chosen for a card about 360 x 260 px (enlarged 640 x 480), not measured.
 */

const KINDS = Object.freeze(['table', 'bar', 'timeline', 'flow', 'quiz']);

const LIMITS = Object.freeze({
  title: 80,
  note: 160,
  /** The whole card as JSON, in characters. */
  json: 8000,
  table: { columns: 6, rows: 20, column: 40, cell: 80 },
  bar: { bars: 12, label: 40, unit: 12, value: 1e15 },
  timeline: { events: 12, when: 40, label: 80, detail: 160 },
  flow: { minSteps: 2, steps: 10, label: 60, detail: 160 },
  quiz: { questions: 5, question: 200, minChoices: 2, choices: 4, choice: 80, explain: 200 },
});

// C0 / C1 controls (white space is folded before this check), the bidi embedding / override /
// isolate marks and the LRM / RLM / ALM direction marks, which can make a line read differently
// from what it holds. ZWJ and ZWNJ (U+200D / U+200C) stay allowed: Bangla needs them.
const BAD_CHARS = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;

class CardError extends Error {}

const fail = (message) => {
  throw new CardError(message);
};

const isPlainObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

function objectAt(v, where, allowed) {
  if (!isPlainObject(v)) fail(`${where} must be an object.`);
  for (const key of Object.keys(v)) {
    if (!allowed.includes(key)) fail(`${where} has an unknown field "${String(key).slice(0, 40)}".`);
  }
  return v;
}

function textAt(v, where, max, { optional = false } = {}) {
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

function numberAt(v, where, max) {
  if (typeof v !== 'number' || !Number.isFinite(v)) fail(`${where} must be a number.`);
  if (Math.abs(v) > max) fail(`${where} is too large.`);
  return v;
}

function listAt(v, where, min, max) {
  if (!Array.isArray(v)) fail(`${where} must be a list.`);
  if (v.length < min) fail(`${where} needs at least ${min} item${min === 1 ? '' : 's'}.`);
  if (v.length > max) fail(`${where} has too many items (at most ${max}).`);
  return v;
}

function table(raw) {
  const L = LIMITS.table;
  const d = objectAt(raw, 'data', ['columns', 'rows']);
  const columns = listAt(d.columns, 'data.columns', 1, L.columns).map((c, i) => textAt(c, `data.columns[${i}]`, L.column));
  const rows = listAt(d.rows, 'data.rows', 1, L.rows).map((row, r) => {
    const cells = listAt(row, `data.rows[${r}]`, 0, L.columns);
    if (cells.length !== columns.length) fail(`data.rows[${r}] has ${cells.length} cells; the table has ${columns.length} columns.`);
    return cells.map((cell, c) => {
      const where = `data.rows[${r}][${c}]`;
      if (typeof cell === 'number') return numberAt(cell, where, LIMITS.bar.value);
      if (typeof cell === 'string' && !cell.trim()) return '';
      return textAt(cell, where, L.cell);
    });
  });
  return { columns, rows };
}

function bar(raw) {
  const L = LIMITS.bar;
  const d = objectAt(raw, 'data', ['bars', 'unit']);
  const unit = textAt(d.unit, 'data.unit', L.unit, { optional: true });
  const bars = listAt(d.bars, 'data.bars', 1, L.bars).map((b, i) => {
    const one = objectAt(b, `data.bars[${i}]`, ['label', 'value']);
    return { label: textAt(one.label, `data.bars[${i}].label`, L.label), value: numberAt(one.value, `data.bars[${i}].value`, L.value) };
  });
  return unit === undefined ? { bars } : { unit, bars };
}

function timeline(raw) {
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

function flow(raw) {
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

function quiz(raw) {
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

const DATA = { table, bar, timeline, flow, quiz };

/**
 * Check one card. `raw`: `{ kind, title, note?, data }`.
 * Returns `{ ok: true, card }` (the cleaned card, the only thing ever drawn) or `{ ok: false, error }`.
 */
function validateCard(raw) {
  try {
    let size = 0;
    try { size = JSON.stringify(raw)?.length ?? 0; } catch { fail('The card is not plain data.'); }
    if (size > LIMITS.json) fail(`The card is too large (at most ${LIMITS.json} characters as JSON).`);
    const top = objectAt(raw, 'The card', ['kind', 'title', 'note', 'data']);
    if (typeof top.kind !== 'string' || !KINDS.includes(top.kind)) fail(`kind must be one of: ${KINDS.join(', ')}.`);
    const title = textAt(top.title, 'title', LIMITS.title);
    const note = textAt(top.note, 'note', LIMITS.note, { optional: true });
    const data = DATA[top.kind](top.data);
    const card = { kind: top.kind, title, ...(note === undefined ? null : { note }), data };
    return { ok: true, card };
  } catch (err) {
    if (err instanceof CardError) return { ok: false, error: err.message };
    return { ok: false, error: 'The card could not be read.' };
  }
}

// ── Copy as text / CSV (the user's own Copy buttons) ─────────────────────────────────────────────

/** Kinds whose data is a plain grid, so they can be copied as CSV. */
const CSV_KINDS = Object.freeze(['table', 'bar', 'timeline']);

const num = (v) => (Number.isInteger(v) ? String(v) : String(Number(v.toPrecision(12))));
const cellText = (v) => (typeof v === 'number' ? num(v) : v);

/** The card as plain text, for the clipboard. `card` is a validated card. */
function cardText(card) {
  const lines = [card.title, ''];
  const d = card.data;
  switch (card.kind) {
    case 'table':
      lines.push(d.columns.join(' | '));
      for (const row of d.rows) lines.push(row.map(cellText).join(' | '));
      break;
    case 'bar':
      for (const b of d.bars) lines.push(`${b.label}: ${num(b.value)}${d.unit ? ` ${d.unit}` : ''}`);
      break;
    case 'timeline':
      for (const e of d.events) lines.push(`${e.when}: ${e.label}${e.detail ? `. ${e.detail}` : ''}`);
      break;
    case 'flow':
      d.steps.forEach((s, i) => lines.push(`${i + 1}. ${s.label}${s.detail ? `: ${s.detail}` : ''}`));
      break;
    case 'quiz':
      d.questions.forEach((q, i) => {
        if (i) lines.push('');
        lines.push(`${i + 1}. ${q.question}`);
        q.choices.forEach((c, j) => lines.push(`   ${String.fromCharCode(97 + j)}) ${c}`));
        lines.push(`   Answer: ${String.fromCharCode(97 + q.answer)}) ${q.choices[q.answer]}${q.explain ? `. ${q.explain}` : ''}`);
      });
      break;
    default:
      break;
  }
  if (card.note) lines.push('', card.note);
  return lines.join('\n');
}

/**
 * One CSV field (RFC 4180). Text that a spreadsheet would run as a formula (= + - @, or a tab /
 * carriage return first) gets a leading apostrophe, so a pasted card can never run anything.
 */
function csvField(v) {
  if (typeof v === 'number') return num(v);
  let text = String(v);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** The card as CSV, or null for kinds that are not a grid (flow, quiz). */
function cardCsv(card) {
  const d = card.data;
  let grid;
  if (card.kind === 'table') grid = [d.columns, ...d.rows];
  else if (card.kind === 'bar') grid = [['label', d.unit ? `value (${d.unit})` : 'value'], ...d.bars.map((b) => [b.label, b.value])];
  else if (card.kind === 'timeline') grid = [['when', 'label', 'detail'], ...d.events.map((e) => [e.when, e.label, e.detail || ''])];
  else return null;
  return `${grid.map((row) => row.map(csvField).join(',')).join('\r\n')}\r\n`;
}

module.exports = { KINDS, LIMITS, CSV_KINDS, validateCard, cardText, cardCsv, csvField };
