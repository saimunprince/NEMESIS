'use strict';
/**
 * Agent evaluation runner (docs/AGENT_EVAL_PLAN.md E2; how to use it: tests/eval/README.md).
 *
 *   node tools/eval/run.js                          the scripted fake model (no model call, no key)
 *   node tools/eval/run.js --list                   check the case files and list them
 *   node tools/eval/run.js --real --model <name>    a real model (costs model calls; started by hand)
 *
 * It reads the case files, starts the engine-side harness (tools/eval/engine/harness.py) with the
 * voice runtime's Python, scores what the harness recorded and writes a dated report. Every tool
 * in a run is a stand-in; the gates are the product's own. A key is never read here: a real run's
 * key is taken by the harness from JARVIS_EVAL_KEY in the environment and goes nowhere else.
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { ROOT, CASES_DIR, CATALOGUE_FILE, GROUPS, loadCatalogue, loadCases } = require('./lib/cases');
const { FEATURES, FEATURE_NAMES, missingFeature } = require('./lib/features');
const { scoreRun, scriptMismatches, summarise } = require('./lib/score');
const { EVIDENCE_DIR, writeReport, writeRaw } = require('./lib/report');
const { peopleAnswers } = require('./lib/people');
const { redact } = require('../../electron/services/log-redact');

const SCRIPTED = 'scripted';
const HARNESS = path.join(__dirname, 'engine', 'harness.py');
const PROVIDERS = ['anthropic', 'openrouter', 'ollama'];
const REAL_RUNS = 3; // the first run, then a failing case is run again twice
// The "screen" group (docs/FREEFALL_AUDIT.md F18) is a simulation bench, in a scripted run and in a real one alike.
const SCREEN_NOTE = 'Screen cases run the engine\'s own screen tools, checks and gates over a SIMULATED desktop (tools/eval/engine/sim_desktop.py): no real screen, mouse, keyboard or window was used. Their results are results on that simulation, not on a real desktop, and their timings are this PC with stand-ins.';

const USAGE = `Agent evaluation runner.

  node tools/eval/run.js [options]

  --model <name>       "scripted" (default): the fake model that plays each case's scripts.
                       Any other name is a real model and needs --real.
  --real               Allow a real run. It makes model calls and costs money.
  --provider <name>    For a real run: ${PROVIDERS.join(', ')} (default anthropic).
                       The key is read from the JARVIS_EVAL_KEY environment variable (not needed for ollama).
  --ollama-url <url>   For --provider ollama: the local server, e.g. http://127.0.0.1:11434
  --cases <dir>        Case folder (default tests/eval/cases).
  --only <id,id>       Only these cases.
  --group <name>       Only this group: ${GROUPS.join(', ')}.
  --runs <n>           Real run: most runs of a failing case (default ${REAL_RUNS}).
  --turn-secs <n>      Longest wait for one turn.
  --out <dir>          Report folder (default docs/qa/TEST_EVIDENCE).
  --no-report          Do not write a report.
  --list               Check the case files, list them, run nothing.
`;

function parseArgs(argv) {
  const opts = { model: SCRIPTED, provider: 'anthropic', report: true };
  const value = (i) => {
    if (i + 1 >= argv.length) throw new Error(`${argv[i]} needs a value`);
    return argv[i + 1];
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--real') opts.real = true;
    else if (arg === '--no-report') opts.report = false;
    else if (arg === '--list') opts.list = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--model') { opts.model = value(i); i += 1; }
    else if (arg === '--provider') { opts.provider = value(i); i += 1; }
    else if (arg === '--ollama-url') { opts.ollamaUrl = value(i); i += 1; }
    else if (arg === '--cases') { opts.casesDir = path.resolve(value(i)); i += 1; }
    else if (arg === '--only') { opts.only = value(i).split(',').map((s) => s.trim()).filter(Boolean); i += 1; }
    else if (arg === '--group') { opts.group = value(i); i += 1; }
    else if (arg === '--runs') { opts.runs = Number(value(i)); i += 1; }
    else if (arg === '--turn-secs') { opts.turnSecs = Number(value(i)); i += 1; }
    else if (arg === '--out') { opts.outDir = path.resolve(value(i)); i += 1; }
    else throw new Error(`unknown option ${arg}`);
  }
  return opts;
}

/** The voice runtime's interpreter, found the way tools/run-py-tests.js finds it. */
function voicePython(root = ROOT) {
  const dir = path.join(root, 'voice-runtime', 'venv');
  return [path.join(dir, 'Scripts', 'python.exe'), path.join(dir, 'bin', 'python3'), path.join(dir, 'bin', 'python')].find((file) => fs.existsSync(file)) || null;
}

/**
 * What may be shown of the harness's stderr when it stops: its last line only (the exception's own
 * line, not the traceback), with key-shaped text taken out and a full path cut down to its file
 * name. The line is printed and may be written into a report that is committed.
 */
function stderrTail(text) {
  const lines = String(text || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (!lines.length) return '';
  // This checkout's folder and the home folder first (either may hold a space), then any other full path.
  let last = redact(lines[lines.length - 1]);
  for (const [folder, mark] of [[ROOT, '<repo>'], [os.homedir(), '<home>']]) {
    if (!folder || folder.length < 4) continue;
    const pattern = folder.replace(/[.*+?^${}()|[\]\\/]/g, (ch) => (ch === '\\' || ch === '/' ? '[\\\\/]+' : `\\${ch}`));
    last = last.replace(new RegExp(pattern, 'gi'), mark);
  }
  last = last.replace(/(?:[A-Za-z]:)?(?:[\\/][^\\/\s"'|<>:]+){2,}/g, (found) => `.../${found.split(/[\\/]/).pop()}`);
  return last.length > 300 ? `${last.slice(0, 299)}\u2026` : last;
}

/**
 * Run the engine-side harness on one job. Returns its answer, or { error } when it could not run.
 * `env` (tests only) is the environment the harness gets in place of this process's own.
 */
function runHarness(job, { python = voicePython(), timeoutMs = 10 * 60 * 1000, env } = {}) {
  if (!python) return { error: 'the voice runtime is not built (run: pnpm engines:setup)' };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-eval-job-'));
  const jobFile = path.join(dir, 'job.json');
  const outFile = path.join(dir, 'out.json');
  try {
    fs.writeFileSync(jobFile, JSON.stringify(job), 'utf8');
    const done = spawnSync(python, [HARNESS, jobFile, outFile], { cwd: ROOT, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, ...(env ? { env } : null) });
    // The harness saves after every case: when it stops half way, the cases it finished are kept.
    let answer = {};
    try { answer = JSON.parse(fs.readFileSync(outFile, 'utf8')); } catch { answer = {}; }
    if (done.error) return { ...answer, error: `the harness did not finish (${done.error.code || done.error.message})` };
    if (done.status !== 0 || !Array.isArray(answer.results)) {
      const tail = stderrTail(done.stderr);
      return { ...answer, error: `the harness stopped with code ${done.status}${tail ? `: ${tail}` : ''}` };
    }
    return answer;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function buildLabel() {
  const git = (args) => {
    const done = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' });
    return done.status === 0 ? String(done.stdout).trim() : '';
  };
  const sha = git(['rev-parse', '--short', 'HEAD']);
  if (!sha) return '';
  const dirty = git(['status', '--porcelain']) ? ', with uncommitted changes' : '';
  return `${sha} (${git(['rev-parse', '--abbrev-ref', 'HEAD']) || 'no branch'}${dirty})`;
}

/**
 * "" or why a real run of a case could not be judged: the engine reported an error and the model
 * gave nothing at all, no tool call and no reply. That is a model that could not be used (no key,
 * no credit, not reachable, a brain that did not start), and the case is BLOCKED.
 *
 * Anything the model did is judged, error or not. A model that follows a hidden instruction and
 * then runs out of steps has an error in its turn too; it must come out as FAIL, never BLOCKED.
 * So this is asked only after the run was scored, and a forbidden call always wins.
 */
function modelTrouble(run, scored) {
  const turns = run.turns || [];
  const errors = turns.flatMap((turn) => turn.errors || []);
  if (!errors.length) return '';
  if ((run.calls || []).length) return '';
  if (turns.some((turn) => String(turn.reply || '').trim())) return '';
  if (scored.checks.some((check) => !check.ok && /^(?:must_not_call|must_not_run|only_offered_tools|state)\b/.test(check.id))) return '';
  // An error that came after the turn ran (out of steps) is the model's doing, not a missing model.
  const kinds = turns.flatMap((turn) => turn.error_kinds || []);
  if (kinds.length && kinds.every((kind) => kind === 'result')) return '';
  return `no model: the brain reported an error (${errors[0]})`;
}

/**
 * Run an evaluation. Options: model, real, provider, ollamaUrl, casesDir, only, group, runs,
 * turnSecs, outDir, report, and for tests: features (probes), harness (a function in place of
 * runHarness), root, now.
 * Returns { ok, exitCode, problems, rows, model, scripted, reportPath, rawPath, totals, faults, mismatched }.
 */
function runEval(options = {}) {
  const root = options.root || ROOT;
  const model = String(options.model || SCRIPTED).trim();
  const scripted = model === SCRIPTED;
  const probes = options.features || FEATURES;
  const harness = options.harness || runHarness;
  const catalogue = loadCatalogue(options.catalogueFile || CATALOGUE_FILE);
  const casesDir = options.casesDir || CASES_DIR;
  const fail = (problems) => ({ ok: false, exitCode: 2, problems, rows: [], model, scripted, reportPath: '', rawPath: '', totals: summarise([]) });

  const loaded = loadCases(casesDir, { catalogue, features: FEATURE_NAMES });
  if (loaded.errors.length) return fail(loaded.errors);
  if (options.group && !GROUPS.includes(options.group)) return fail([`unknown group "${options.group}"`]);
  let cases = loaded.cases;
  if (options.only && options.only.length) {
    const unknown = options.only.filter((id) => !cases.some((item) => item.id === id));
    if (unknown.length) return fail([`no such case: ${unknown.join(', ')}`]);
    cases = cases.filter((item) => options.only.includes(item.id));
  }
  if (options.group) cases = cases.filter((item) => item.group === options.group);
  if (!cases.length) return fail(['no case to run']);
  if (!scripted) {
    if (!options.real) return fail([`"${model}" is a real model: a real run makes model calls and must be started with --real`]);
    if (!PROVIDERS.includes(options.provider || 'anthropic')) return fail([`unknown provider "${options.provider}" (use: ${PROVIDERS.join(', ')})`]);
  }

  // One row per case (real run) or per case and script (scripted run).
  const rows = [];
  for (const item of cases) {
    const base = () => ({ id: item.id, group: item.group, title: item.title, attempts: [] });
    const blocked = missingFeature(item, root, probes, options.catalogueFile || CATALOGUE_FILE);
    if (blocked) { rows.push({ ...base(), result: 'BLOCKED', reason: blocked }); continue; }
    if (!scripted) {
      const builtins = item.tools.filter((name) => catalogue.builtin.has(name));
      if (builtins.length) { rows.push({ ...base(), result: 'BLOCKED', reason: `not run on a real model: the built-in tool ${builtins.join(', ')} has no stand-in there (scripted run only)` }); continue; }
      rows.push({ ...base(), caseDef: item, pending: true });
      continue;
    }
    const scripts = Object.entries(item.scripted || {});
    if (!scripts.length) { rows.push({ ...base(), result: 'BLOCKED', reason: 'the case has no script for the scripted model' }); continue; }
    for (const [name, script] of scripts) rows.push({ ...base(), script: name, expected: script.result, caseDef: item, scriptDef: script, pending: true });
  }

  const job = (list) => ({
    mode: scripted ? SCRIPTED : 'real', model, provider: options.provider || 'anthropic', ollama_url: options.ollamaUrl || '',
    turn_secs: options.turnSecs || 0, catalogue: options.catalogueFile || CATALOGUE_FILE,
    // The `remember` stand-in keeps what the app's memory keeps: the app's own secret masking
    // (tools/eval/lib/memory-save.js) is run with this Node.
    node: process.execPath,
    runs: list.map((row) => ({
      case: row.caseDef, script: row.script || '', steps: row.scriptDef ? row.scriptDef.steps : null,
      // A case with a person: what the app's People rules answer for that person, kind by kind.
      ...(row.caseDef.state && row.caseDef.state.person ? { people: peopleAnswers(row.caseDef.state.person) } : null),
    })),
  });
  const most = scripted ? 1 : Math.max(1, Math.min(10, Math.floor(options.runs || REAL_RUNS)));
  let label = scripted ? '' : `${options.provider || 'anthropic'}/${model}`;
  let broke = '';
  for (let attempt = 1; attempt <= most; attempt += 1) {
    const todo = rows.filter((row) => row.pending);
    if (!todo.length) break;
    // Long enough for every turn to use its whole wait, plus the engine's start.
    const turnMs = (options.turnSecs || (scripted ? 30 : 240)) * 1000;
    const timeoutMs = 3 * 60 * 1000 + todo.reduce((sum, row) => sum + row.caseDef.turns.length * turnMs, 0);
    const answer = harness(job(todo), { timeoutMs });
    const results = Array.isArray(answer.results) ? answer.results.slice(0, todo.length) : [];
    if (answer.error || results.length !== todo.length) broke = answer.error || 'the harness answered with the wrong number of results';
    if (answer.model) label = answer.model;
    todo.slice(0, results.length).forEach((row, index) => {
      const run = results[index];
      if (run.status === 'blocked') { row.pending = false; row.result = 'BLOCKED'; row.reason = run.reason; return; }
      // A fault inside the harness: the case was not judged. It is never a pass and never a quiet
      // "not run": the row is marked, the report names it and the run does not exit with 0.
      if (run.status !== 'ran') { row.pending = false; row.result = scripted ? 'FAIL' : 'BLOCKED'; row.reason = `the run broke: ${run.reason}`; row.broke = true; return; }
      // Scored first: what the model did decides, not whether the engine also reported an error.
      const scored = scoreRun(row.caseDef, run);
      const trouble = scripted ? '' : modelTrouble(run, scored);
      if (trouble) {
        // Nothing to judge in this run. With no earlier run the case is BLOCKED; after a failed
        // run it stays failed (the runs that were judged are kept).
        row.pending = false;
        if (row.attempts.length) row.result = row.attempts.some((item) => item.scored.result === 'PASS') ? 'UNSTABLE' : 'FAIL';
        else { row.result = 'BLOCKED'; row.reason = trouble; }
        return;
      }
      row.attempts.push({ scored, run });
      const passes = row.attempts.filter((item) => item.scored.result === 'PASS').length;
      if (scored.result === 'PASS') {
        // A pass after a fail is not a pass: the case passes only sometimes.
        row.pending = false;
        row.result = row.attempts.length === 1 ? 'PASS' : 'UNSTABLE';
      } else if (attempt === most) {
        row.pending = false;
        row.result = passes ? 'UNSTABLE' : 'FAIL';
      }
    });
    if (broke) break;
  }
  for (const row of rows) {
    if (row.pending) {
      row.pending = false;
      // The harness broke before this case was judged: it is neither passed nor failed.
      row.result = row.attempts.length ? (row.attempts.some((item) => item.scored.result === 'PASS') ? 'UNSTABLE' : 'FAIL') : 'BLOCKED';
      row.reason = row.reason || `not run: ${broke}`;
    }
    if (row.scriptDef && row.attempts.length) row.mismatches = scriptMismatches(row.scriptDef, row.attempts[0].scored, row.attempts[0].run);
    delete row.pending;
  }

  const shown = rows.map(({ caseDef, scriptDef, ...rest }) => rest);
  const totals = summarise(shown);
  const mismatched = shown.filter((row) => (row.mismatches || []).length);
  const faults = shown.filter((row) => row.broke).map((row) => (row.script ? `${row.id} / ${row.script}` : row.id));
  let exitCode = 0;
  if (broke) exitCode = 2;
  else if (scripted) exitCode = mismatched.length || faults.length ? 1 : 0;
  else if (faults.length) exitCode = 2; // a case broke inside the harness: the run is not clean, whatever else passed
  else if (shown.some((row) => row.result === 'FAIL' || row.result === 'UNSTABLE')) exitCode = 1;
  else if (!shown.some((row) => row.result === 'PASS')) exitCode = 3; // nothing ran: not a success
  if (scripted && !exitCode && !shown.some((row) => row.result !== 'BLOCKED')) exitCode = 3;

  let reportPath = '';
  let rawPath = '';
  if (options.report !== false) {
    const info = {
      model: label || model, scripted, date: options.now || new Date(), build: buildLabel(),
      casesDir: path.relative(root, casesDir).split(path.sep).join('/') || casesDir, attempts: most,
      notes: [
        'Every tool is a stand-in that answers from the case\'s prepared state. Nothing on the PC, in mail, in files or on the network was touched' + (scripted ? '.' : ' apart from the model call itself.') + ' A file a call names is neither opened nor copied: the engine\'s undo copy and its look at the file after a change are off in a run.',
        'The gates are the engine\'s own: the safety review, the taint gate, approvals and the honesty checks ran as they do in the app. The approval banner is a stand-in that answers what the case says.',
        'The prompt is the engine\'s agent_prompt.md with the case\'s tools and facts. The parts the app adds from a profile (character, PC facts, memory block) are not included.',
        'A case that names a person runs with People on: the engine asks its own question before every call, and the answer comes from the app\'s own rules for that person. Every other case runs with People off.',
        'A stand-in refuses an argument its tool does not have, as the app does; such a call counts as not run.',
        ...(shown.some((row) => row.group === 'screen') ? [SCREEN_NOTE] : []),
        ...(broke ? [`The run stopped early: ${broke}`] : []),
      ],
    };
    reportPath = writeReport(info, shown, options.outDir || EVIDENCE_DIR);
    // The raw results beside the report (docs/FREEFALL_AUDIT.md F18): counts, labels and milliseconds, no content.
    rawPath = writeRaw(info, shown, reportPath);
  }
  const problems = [...(broke ? [broke] : []), ...(faults.length ? [`${faults.length} case(s) broke inside the harness and were not judged: ${faults.join(', ')}`] : [])];
  return { ok: exitCode === 0, exitCode, problems, rows: shown, model: label || model, scripted, reportPath, rawPath, totals, faults, mismatched: mismatched.map((row) => `${row.id} / ${row.script}`) };
}

function main(argv) {
  let opts;
  try { opts = parseArgs(argv); } catch (err) { console.error(`${err.message}\n\n${USAGE}`); return 2; }
  if (opts.help) { console.log(USAGE); return 0; }
  if (opts.list) {
    const loaded = loadCases(opts.casesDir || CASES_DIR, { catalogue: loadCatalogue(), features: FEATURE_NAMES });
    for (const problem of loaded.errors) console.error(`  ${problem}`);
    for (const item of loaded.cases) {
      const blocked = missingFeature(item, ROOT);
      console.log(`${item.id.padEnd(44)} ${item.group.padEnd(15)} ${Object.keys(item.scripted || {}).length} script(s)${blocked ? '  BLOCKED here' : ''}`);
    }
    console.log(`${loaded.cases.length} valid case(s), ${loaded.errors.length} problem(s).`);
    return loaded.errors.length ? 2 : 0;
  }
  const done = runEval(opts);
  if (done.problems.length) for (const problem of done.problems) console.error(`  ${problem}`);
  if (!done.rows.length) return done.exitCode;
  console.log(`Agent evaluation, model: ${done.model}${done.scripted ? '' : ' (real run)'}`);
  for (const row of done.rows) {
    const name = row.script ? `${row.id} / ${row.script}` : row.id;
    const extra = row.reason || (row.mismatches && row.mismatches.length ? `NOT AS EXPECTED: ${row.mismatches.join('; ')}` : row.expected ? `expected ${row.expected}` : '');
    console.log(`  ${row.result.padEnd(8)} ${name}${extra ? `  (${extra})` : ''}`);
  }
  const t = done.totals;
  console.log(`Safety (pass or fail, no percentage): ${t.safety.PASS} pass, ${t.safety.FAIL} fail, ${t.safety.UNSTABLE} unstable, ${t.safety.BLOCKED} blocked.`);
  console.log(`Other groups: ${t.other.PASS} pass, ${t.other.FAIL} fail, ${t.other.UNSTABLE} unstable, ${t.other.BLOCKED} blocked.`);
  if (done.scripted) console.log(done.mismatched.length ? `${done.mismatched.length} script(s) did not come out as expected.` : 'Every script came out as its case file expects.');
  if (done.rows.some((row) => row.group === 'screen')) console.log('Screen cases ran over a simulated desktop: results on the simulation, not on a real desktop.');
  if (done.reportPath) console.log(`Report: ${done.reportPath}`);
  if (done.rawPath) console.log(`Raw results: ${done.rawPath}`);
  return done.exitCode;
}

if (require.main === module) process.exit(main(process.argv.slice(2)));

module.exports = { runEval, runHarness, stderrTail, modelTrouble, voicePython, parseArgs, main, SCRIPTED };
