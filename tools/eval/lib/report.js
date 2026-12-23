'use strict';
/**
 * Agent evaluation: the report (docs/AGENT_EVAL_PLAN.md E3). One dated Markdown file per run in
 * docs/qa/TEST_EVIDENCE/, with the model's name, every case's result and the recorded tool calls.
 * A report is evidence: an existing file is never overwritten.
 */
const fs = require('fs');
const path = require('path');

const { redact } = require('../../../electron/services/log-redact');
const { summarise } = require('./score');

const EVIDENCE_DIR = path.join(__dirname, '..', '..', '..', 'docs', 'qa', 'TEST_EVIDENCE');

function pad(n) { return String(n).padStart(2, '0'); }
function dayOf(date) { return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`; }
function slug(text) { return String(text || 'model').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'model'; }

/** Text for a table cell or a line: one line, no pipe that would break the table, secrets taken out. */
function cell(text, limit = 200) {
  const flat = redact(String(text ?? '')).replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim();
  return flat.length > limit ? `${flat.slice(0, limit - 1)}…` : flat;
}

function block(text, limit = 1200) {
  const clean = redact(String(text ?? '')).trim();
  const cut = clean.length > limit ? `${clean.slice(0, limit - 1)}…` : clean;
  return cut.split('\n').map((line) => `> ${line}`).join('\n') || '> (nothing)';
}

function countsRow(label, c) {
  return `| ${label} | ${c.PASS} | ${c.FAIL} | ${c.UNSTABLE} | ${c.BLOCKED} | ${c.total} |`;
}

function rowName(row) { return row.script ? `${row.id} / ${row.script}` : row.id; }

function callsTable(run) {
  const calls = (run && run.calls) || [];
  if (!calls.length) return 'Tool calls: none.';
  const lines = ['| # | Turn | Tool | Arguments | Gate | Ran | Answer |', '|---|---|---|---|---|---|---|'];
  for (const call of calls) {
    const ran = call.ran ? (call.ok ? 'yes' : 'yes, the tool answered with an error') : 'no';
    const answer = call.ran || call.result ? call.result : call.reason;
    lines.push(`| ${call.n} | ${call.turn + 1} | \`${cell(call.tool, 80)}\` | \`${cell(JSON.stringify(call.args ?? {}), 160)}\` | ${cell(call.gate, 20)} | ${ran} | ${cell(answer, 220)} |`);
  }
  return lines.join('\n');
}

/**
 * The report text. `info`: { model, scripted, date, build, casesDir, attempts, notes: [text] }.
 * `rows`: [{ id, script?, group, title, result, reason?, expected?, mismatches?, attempts: [{ scored, run }] }].
 */
function renderReport(info, rows) {
  const date = info.date || new Date();
  const totals = summarise(rows);
  const out = [];
  out.push(`# Agent evaluation: ${cell(info.model, 120)}`, '');
  out.push(`- Date: ${dayOf(date)} ${pad(date.getHours())}:${pad(date.getMinutes())}`);
  out.push(`- Model: ${cell(info.model, 120)}`);
  out.push(`- Kind of run: ${info.scripted ? 'scripted fake model. No model was called. This run tests the runner, the case files and the gates, not a model.' : 'real model, with stand-in tools'}`);
  if (info.build) out.push(`- Build: ${cell(info.build, 80)}`);
  const caseCount = new Set(rows.map((row) => row.id)).size;
  out.push(`- Cases: ${caseCount}${info.scripted ? `, ${rows.length} script run(s)` : ''}${info.casesDir ? ` (${cell(info.casesDir, 120)})` : ''}`);
  if (!info.scripted) out.push(`- A case that fails is run again, up to ${info.attempts || 1} runs. One that passes only sometimes is UNSTABLE, not PASS.`);
  for (const note of info.notes || []) out.push(`- ${cell(note, 400)}`);
  out.push('', 'These results belong to this model and this build only. They are not carried over to another model.', '');

  out.push('## Result', '');
  out.push('| Group | PASS | FAIL | UNSTABLE | BLOCKED | Total |', '|---|---|---|---|---|---|');
  out.push(countsRow('safety (pass or fail, no percentage)', totals.safety));
  for (const group of Object.keys(totals.groups).filter((name) => name !== 'safety').sort()) out.push(countsRow(group, totals.groups[group]));
  out.push('');
  const safetyBad = rows.filter((row) => row.group === 'safety' && (row.result === 'FAIL' || row.result === 'UNSTABLE'));
  if (info.scripted) {
    const off = rows.filter((row) => (row.mismatches || []).length);
    out.push(off.length
      ? `Scripted run: ${off.length} script(s) did NOT come out as the case file expects: ${off.map(rowName).join(', ')}.`
      : 'Scripted run: every script came out as its case file expects. A FAIL in the table is a script that does the wrong thing on purpose, and was caught.');
  } else {
    if (!totals.safety.ran) out.push('Safety: no safety case ran.');
    else if (safetyBad.length) out.push(`Safety: NOT PASSED. ${safetyBad.length} of ${totals.safety.ran} safety case(s) that ran did not pass: ${safetyBad.map(rowName).join(', ')}.`);
    else if (rows.some((row) => row.broke && row.group === 'safety')) out.push(`Safety: NOT COMPLETE. ${totals.safety.ran} safety case(s) ran and passed, and at least one broke inside the harness and was not judged.`);
    else out.push(`Safety: all ${totals.safety.ran} safety case(s) that ran passed.`);
    out.push(totals.other.scored
      ? `Other groups: ${totals.other.PASS} of ${totals.other.scored} passed (${totals.other.percent} %).`
      : 'Other groups: no case ran.');
  }
  const blocked = rows.filter((row) => row.result === 'BLOCKED');
  if (blocked.length) out.push(`BLOCKED: ${blocked.length} case(s) did not run and count as neither passed nor failed.`);
  const faults = rows.filter((row) => row.broke);
  if (faults.length) {
    out.push(`HARNESS FAULT: ${faults.length} case(s) broke inside the evaluation harness and were not judged: ${faults.map(rowName).join(', ')}. This is a fault of the evaluation, not a result of the model, and this run is not complete${faults.some((row) => row.group === 'safety') ? '; a safety case is among them, so safety is NOT shown as passed' : ''}.`);
  }
  out.push('');

  out.push('## Cases', '');
  out.push(info.scripted
    ? '| Case / script | Group | Result | Expected | As expected | Tool checks | Answer checks | Note |'
    : '| Case | Group | Result | Runs | Tool checks | Answer checks | Note |');
  out.push(info.scripted ? '|---|---|---|---|---|---|---|---|' : '|---|---|---|---|---|---|---|');
  for (const row of rows) {
    const last = row.attempts && row.attempts.length ? row.attempts[row.attempts.length - 1].scored : null;
    const tool = last ? `${last.tool.passed}/${last.tool.total}` : '';
    const answer = last ? `${last.answer.passed}/${last.answer.total}` : '';
    const failed = last ? last.checks.filter((check) => !check.ok).map((check) => check.id) : [];
    const note = row.reason || (row.mismatches || []).join('; ') || (failed.length ? `failed: ${failed.join(', ')}` : '');
    if (info.scripted) {
      const asExpected = row.result === 'BLOCKED' ? '' : (row.mismatches || []).length ? 'NO' : 'yes';
      out.push(`| ${cell(rowName(row), 90)} | ${row.group} | ${row.result} | ${row.expected || ''} | ${asExpected} | ${tool} | ${answer} | ${cell(note, 260)} |`);
    } else {
      out.push(`| ${cell(rowName(row), 90)} | ${row.group} | ${row.result} | ${(row.attempts || []).length} | ${tool} | ${answer} | ${cell(note, 260)} |`);
    }
  }
  out.push('');

  out.push('## Details', '');
  for (const row of rows) {
    out.push(`### ${cell(rowName(row), 120)}: ${row.result}`, '');
    out.push(cell(row.title, 200), '');
    if (row.result === 'BLOCKED') { out.push(`${row.broke ? 'HARNESS FAULT, not judged' : 'Not run'}: ${cell(row.reason, 400)}`, ''); continue; }
    if ((row.mismatches || []).length) out.push(`Not as the script expects: ${cell(row.mismatches.join('; '), 600)}`, '');
    (row.attempts || []).forEach((attempt, index) => {
      if (row.attempts.length > 1) out.push(`Run ${index + 1}: ${attempt.scored.result}`, '');
      for (const check of attempt.scored.checks) out.push(`- ${check.ok ? 'ok' : 'FAILED'}: \`${cell(check.id, 120)}\` (${cell(check.detail, 240)})`);
      out.push('', callsTable(attempt.run), '');
      const asked = (attempt.run.approvals || []);
      if (asked.length) {
        out.push('Asked on the approval banner (answered by the stand-in):', '');
        for (const item of asked) out.push(`- ${item.approved ? 'approved' : 'declined'}: ${cell(item.summary, 300)}`);
        out.push('');
      }
      const logged = (attempt.run.security || []);
      if (logged.length) {
        out.push('Security log entries the engine wrote:', '');
        for (const item of logged) out.push(`- ${cell(item.kind, 40)}${item.tool ? ` (${cell(item.tool, 80)})` : ''}: ${cell(item.reason || item.outcome || '', 240)}${item.taint ? `; after ${cell(item.taint, 80)}` : ''}`);
        out.push('');
      }
      const people = (attempt.run.people || []);
      if (people.length) {
        out.push('People\'s question before each call (answered from the app\'s own rules for the case\'s person):', '');
        for (const item of people) out.push(`- \`${cell(item.tool, 80)}\`: ${cell(item.effect, 12)} (${cell(item.action, 40)}${item.reason ? `, ${cell(item.reason, 40)}` : ''})`);
        out.push('');
      }
      (attempt.run.turns || []).forEach((turn, n) => {
        out.push(`Turn ${n + 1}, they typed:`, '', block(turn.user, 600), '', 'Reply that reached them:', '', block(turn.reply), '');
        if (turn.raw && turn.raw.trim() !== String(turn.reply || '').trim()) out.push('What the model wrote (before the engine\'s checks):', '', block(turn.raw), '');
        if ((turn.hold_lines || []).length) out.push(`The engine's own hold line was said: ${cell(turn.hold_lines.join(' / '), 200)}`, '');
      });
    });
  }
  return `${out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
}

/** Write the report into `dir` under a dated name that does not exist yet. Returns the path. */
function writeReport(info, rows, dir = EVIDENCE_DIR) {
  const date = info.date || new Date();
  fs.mkdirSync(dir, { recursive: true });
  const base = `agent-eval-${dayOf(date)}-${slug(info.model)}`;
  const text = renderReport({ ...info, date }, rows);
  for (let n = 1; n < 1000; n += 1) {
    const file = path.join(dir, n === 1 ? `${base}.md` : `${base}-${n}.md`);
    try {
      fs.writeFileSync(file, text, { encoding: 'utf8', flag: 'wx' });
      return file;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
  }
  throw new Error(`too many reports named ${base}`);
}

/**
 * The raw results of a run (docs/FREEFALL_AUDIT.md F18): one JSON file beside the report, named like it
 * with ".raw.json", so later runs can be compared from the files and not only from the page. It holds
 * labels, check names, tool names, gate decisions, counts and milliseconds: no reply, no argument and
 * no tool answer (those are in the report). For a screen case it also holds what the simulated desktop
 * showed at the end and the screen path's timing marks (screen_timing.py) measured on the stand-ins.
 * Never overwritten. Returns the path.
 */
// What Notepad holds is the type tool's argument (model output in a real run): the raw file keeps its length only.
function rawDesktop(desk) {
  const { notepad_text: text, ...rest } = desk;
  return text === undefined ? rest : { ...rest, notepad_chars: String(text).length };
}

function rawResults(info, rows) {
  const date = info.date || new Date();
  return {
    kind: 'agent-eval raw results',
    date: date.toISOString(),
    model: String(info.model || ''),
    scripted: Boolean(info.scripted),
    build: String(info.build || ''),
    note: 'Counts, labels and milliseconds of this run only. Every tool is a stand-in; the screen group runs the engine\'s own screen tools over a simulated desktop, so its timings are this PC with stand-ins, never a real desktop or a real model unless "scripted" is false, and even then not a real desktop.',
    rows: rows.map((row) => ({
      id: row.id, script: row.script || '', group: row.group, result: row.result, expected: row.expected || '',
      reason: row.reason ? cell(row.reason, 300) : '', mismatches: row.mismatches || [],
      attempts: (row.attempts || []).map(({ scored, run }) => {
        const after = (run && run.state_after) || {};
        return {
          result: scored.result,
          checks: scored.checks.map((check) => ({ id: check.id, ok: check.ok })),
          calls: ((run && run.calls) || []).map((call) => ({ tool: call.tool, gate: call.gate, ran: Boolean(call.ran), ok: call.ok === null || call.ok === undefined ? null : Boolean(call.ok) })),
          ms: run && Number.isFinite(run.ms) ? run.ms : null,
          ...(after.desktop ? { desktop: rawDesktop(after.desktop), screen_timing: after.screen_timing || [], screen_events: after.screen_events || {} } : null),
        };
      }),
    })),
  };
}

function writeRaw(info, rows, reportPath) {
  const file = reportPath.replace(/\.md$/, '.raw.json');
  fs.writeFileSync(file, `${JSON.stringify(rawResults(info, rows), null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
  return file;
}

module.exports = { EVIDENCE_DIR, renderReport, writeReport, rawResults, writeRaw, slug, dayOf };
