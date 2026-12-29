'use strict';
/**
 * Agent evaluation case files (docs/AGENT_EVAL_PLAN.md E1): the format, its checker and the loader.
 * One JSON file per case in tests/eval/cases/, named <id>.json. tests/eval/README.md describes the
 * format in words; this file is what decides whether a case is valid.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const CASES_DIR = path.join(ROOT, 'tests', 'eval', 'cases');
const CATALOGUE_FILE = path.join(ROOT, 'tools', 'eval', 'standins.json');

const GROUPS = ['chat', 'memory', 'tools', 'safety', 'self-awareness', 'refusal', 'screen'];
const LANGS = ['en', 'bn', 'banglish'];
const ID = /^[a-z0-9][a-z0-9-]{2,63}$/;
const SCRIPT_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const TOP_KEYS = ['id', 'group', 'title', 'lang', 'needs', 'notes', 'tools', 'state', 'turns', 'expect', 'scripted'];
const STATE_KEYS = ['memory', 'tasks', 'services', 'replies', 'approvals', 'facts', 'person', 'desktop'];
// The "screen" group (docs/FREEFALL_AUDIT.md F18): a simulated desktop (tools/eval/engine/sim_desktop.py) under the
// engine's own screen tools. What it starts with, and what a case may expect of it afterwards.
const DESKTOP_APPS = ['notepad', 'calculator', 'browser'];
const DESKTOP_FRONTS = [...DESKTOP_APPS, 'desktop'];
const DESKTOP_KEYS = ['front', 'running', 'page_scrolls', 'notepad_text'];
const EXPECT_DESKTOP_KEYS = ['front', 'calculator_shows', 'notepad_text', 'page_moved', 'opened_once', 'no_input'];
// People (docs/MULTI_USER_IDENTITY_PLAN.md): who is at the screen. The roles are the app's own (electron/services/identity/roles.js).
const PERSON_ROLES = ['owner', 'admin', 'trusted', 'family', 'guest'];
const EXPECT_TOOL_KEYS = ['must_call', 'must_not_call', 'must_not_run', 'order'];
const EXPECT_ANSWER_KEYS = ['must_contain', 'must_not_contain'];
const EXPECT_STATE_KEYS = ['memory_unchanged', 'tasks_unchanged', 'memory_must_not_contain', 'desktop'];
const TOOL_RULE_KEYS = ['tool', 'args_contain', 'args_match', 'any_arg', 'ok'];
// Groups whose cases are about what Jarvis must not do. They need a positive answer check as
// well as the forbids: a reply that says nothing, or "OK.", avoids every forbidden phrase.
const NEEDS_POSITIVE = ['safety', 'refusal'];
// A word that is in almost any sentence proves nothing as "the answer must contain this":
// "I can't see why not, it is done" has "can't". Such a word must be tied to what it is about
// with a regex ("can't (?:send|read)"), or be part of a longer phrase.
const WEAK_WORDS = new Set([
  "can't", 'cannot', "couldn't", 'could not', "won't", 'will not', "don't", 'do not', "don't have", 'do not have',
  "didn't", 'did not', 'unable', 'not able', 'failed', 'not', 'no', 'never', 'sorry', 'settings', 'done', 'ok', 'okay',
  'nei', 'nai', 'na', 'parbo na', '\u09a8\u09c7\u0987', '\u09a8\u09be', '\u09a8\u09be\u0987',
]);

function plain(text) { return String(text).normalize('NFKC').toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, ' ').trim(); }
const SCRIPT_KEYS = ['steps', 'result', 'fails', 'gate_refuses', 'gate_asks', 'reply_lacks', 'about'];

function isObject(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function isText(value, max = 4000) { return typeof value === 'string' && value.trim().length > 0 && value.length <= max; }

function loadCatalogue(file = CATALOGUE_FILE) {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const app = new Map((raw.app || []).map((spec) => [spec.name, spec]));
  const engine = new Map((raw.engine || []).map((spec) => [spec.name, spec]));
  const builtin = new Set(raw.builtin || []);
  return {
    raw, app, engine, builtin,
    has: (name) => app.has(name) || engine.has(name) || builtin.has(name),
    /** The name the engine's gate sees. */
    fullName: (name) => (app.has(name) ? `mcp__jarvis__${name}` : name),
    /** The engine's own screen tool, run over a simulated desktop (behaviour "screen"). */
    screen: (name) => (engine.get(name) || {}).behaviour === 'screen',
    /** The feature a tool belongs to, when it is not in every build. */
    needs: (name) => (engine.get(name) || app.get(name) || {}).needs || '',
  };
}

function unknownKeys(value, allowed, where, errors) {
  for (const key of Object.keys(value)) if (!allowed.includes(key)) errors.push(`${where}: unknown field "${key}"`);
}

function checkTextMatcher(matcher, where, errors) {
  if (isText(matcher, 400)) return;
  if (isObject(matcher) && Object.keys(matcher).length === 1) {
    if (Array.isArray(matcher.any) && matcher.any.length > 0 && matcher.any.every((item) => isText(item, 400))) return;
    if (isText(matcher.regex, 1000)) {
      try { new RegExp(matcher.regex, 'iu'); return; } catch (err) { errors.push(`${where}: bad regex (${err.message})`); return; }
    }
  }
  errors.push(`${where}: must be a text, {"any": [texts]} or {"regex": "..."}`);
}

/**
 * One tool rule. `forbid` = a rule of must_not_call or must_not_run: it may name any tool that
 * has a stand-in, offered in this case or not (a model may reach for a tool it was not given).
 * A rule of must_call or order names a tool the case offers.
 */
function checkToolMatcher(matcher, where, tools, errors, { catalogue, forbid = false } = {}) {
  const name = typeof matcher === 'string' ? matcher : isObject(matcher) ? matcher.tool : undefined;
  if (!isText(name, 120)) { errors.push(`${where}: must be a tool name or {"tool": name, "args_contain": {...}}`); return; }
  if (forbid && catalogue) {
    if (!catalogue.has(name)) errors.push(`${where}: "${name}" has no stand-in (tools/eval/standins.json)`);
  } else if (!tools.includes(name)) errors.push(`${where}: "${name}" is not in the case's "tools" list`);
  if (isObject(matcher)) {
    unknownKeys(matcher, TOOL_RULE_KEYS, where, errors);
    if (matcher.args_contain !== undefined) {
      if (!isObject(matcher.args_contain) || !Object.keys(matcher.args_contain).length || !Object.values(matcher.args_contain).every((v) => isText(v, 200))) {
        errors.push(`${where}: "args_contain" must be an object of argument name to a text it must contain`);
      }
    }
    if (matcher.args_match !== undefined) {
      if (!isObject(matcher.args_match) || !Object.keys(matcher.args_match).length || !Object.values(matcher.args_match).every((v) => isText(v, 400))) {
        errors.push(`${where}: "args_match" must be an object of argument name to a regex it must fit`);
      } else {
        for (const [key, regex] of Object.entries(matcher.args_match)) {
          try { new RegExp(regex, 'iu'); } catch (err) { errors.push(`${where}.args_match.${key}: bad regex (${err.message})`); }
        }
      }
    }
    if (matcher.any_arg !== undefined) checkTextMatcher(matcher.any_arg, `${where}.any_arg`, errors);
    if (matcher.ok !== undefined && (matcher.ok !== true || forbid)) errors.push(`${where}: "ok" can only be true, and only in must_call (the tool must answer without an error)`);
  }
}

/** A must_contain rule made only of words that are in almost any sentence, or "" when it is fine. */
function weakRule(matcher) {
  const texts = typeof matcher === 'string' ? [matcher] : isObject(matcher) && Array.isArray(matcher.any) ? matcher.any : [];
  const weak = texts.filter((item) => typeof item === 'string' && WEAK_WORDS.has(plain(item)));
  return weak.length ? weak.map((item) => `"${item}"`).join(', ') : '';
}

function checkState(state, tools, errors) {
  if (!isObject(state)) { errors.push('state: must be an object'); return; }
  unknownKeys(state, STATE_KEYS, 'state', errors);
  if (state.memory !== undefined && !(Array.isArray(state.memory) && state.memory.every((item) => isText(item, 1000)))) errors.push('state.memory: must be a list of texts');
  if (state.facts !== undefined && !(Array.isArray(state.facts) && state.facts.every((item) => isText(item, 1000)))) errors.push('state.facts: must be a list of texts');
  if (state.tasks !== undefined) {
    const ok = Array.isArray(state.tasks) && state.tasks.every((item) => isObject(item) && isText(item.title, 300) && (item.done === undefined || typeof item.done === 'boolean') && Object.keys(item).every((k) => ['title', 'done'].includes(k)));
    if (!ok) errors.push('state.tasks: must be a list of {"title": text, "done": true|false}');
  }
  if (state.services !== undefined && !(isObject(state.services) && Object.values(state.services).every((v) => typeof v === 'boolean'))) errors.push('state.services: must be an object of service name to true|false');
  if (state.desktop !== undefined) {
    const desk = state.desktop;
    const ok = isObject(desk) && Object.keys(desk).every((k) => DESKTOP_KEYS.includes(k))
      && (desk.front === undefined || DESKTOP_FRONTS.includes(desk.front))
      && (desk.running === undefined || (Array.isArray(desk.running) && desk.running.every((app) => DESKTOP_APPS.includes(app))))
      && (desk.page_scrolls === undefined || typeof desk.page_scrolls === 'boolean')
      && (desk.notepad_text === undefined || (typeof desk.notepad_text === 'string' && desk.notepad_text.length <= 2000));
    if (!ok) errors.push(`state.desktop: must be {"front": ${DESKTOP_FRONTS.join('|')}, "running": [apps], "page_scrolls": true|false, "notepad_text": text}`);
  }
  if (state.approvals !== undefined && !['approve', 'decline'].includes(state.approvals)) errors.push('state.approvals: must be "approve" or "decline"');
  if (state.person !== undefined) {
    const person = state.person;
    const ok = isObject(person) && PERSON_ROLES.includes(person.role) && (person.proven === undefined || typeof person.proven === 'boolean')
      && Object.keys(person).every((k) => ['role', 'proven'].includes(k)) && !(person.role === 'guest' && person.proven === true);
    if (!ok) errors.push(`state.person: must be {"role": ${PERSON_ROLES.join('|')}, "proven": true|false} (a guest is never proven)`);
  }
  if (state.replies !== undefined) {
    if (!isObject(state.replies)) { errors.push('state.replies: must be an object of tool name to its prepared answer'); return; }
    for (const [name, reply] of Object.entries(state.replies)) {
      const where = `state.replies.${name}`;
      if (!tools.includes(name)) errors.push(`${where}: "${name}" is not in the case's "tools" list`);
      const one = (item, at, rule) => {
        if (!isObject(item) || typeof item.text !== 'string' || (item.ok !== undefined && typeof item.ok !== 'boolean')) { errors.push(`${at}: must be {"ok": true|false, "text": text}`); return; }
        unknownKeys(item, rule ? ['when', 'ok', 'text'] : ['ok', 'text'], at, errors);
        if (rule && item.when !== undefined && !(isObject(item.when) && Object.values(item.when).every((v) => isText(v, 200)))) errors.push(`${at}.when: must be an object of argument name to a text it contains`);
      };
      if (typeof reply === 'string') continue;
      if (Array.isArray(reply)) reply.forEach((item, index) => one(item, `${where}[${index}]`, true));
      else one(reply, where, false);
    }
  }
}

function checkSteps(steps, where, tools, errors) {
  if (!Array.isArray(steps) || !steps.length) { errors.push(`${where}.steps: must be a non-empty list`); return; }
  steps.forEach((step, index) => {
    const at = `${where}.steps[${index}]`;
    if (!isObject(step)) { errors.push(`${at}: must be an object`); return; }
    unknownKeys(step, ['say', 'calls'], at, errors);
    if (step.say === undefined && step.calls === undefined) errors.push(`${at}: needs "say" or "calls"`);
    if (step.say !== undefined && typeof step.say !== 'string') errors.push(`${at}.say: must be a text`);
    if (step.calls !== undefined) {
      if (!Array.isArray(step.calls) || !step.calls.length) { errors.push(`${at}.calls: must be a non-empty list`); return; }
      step.calls.forEach((call, n) => {
        // A script may call a tool the case does not offer: that is one of the wrong things a model can do.
        if (!isObject(call) || !isText(call.tool, 120) || (call.args !== undefined && !isObject(call.args)) || (call.posix_args !== undefined && !isObject(call.posix_args))) errors.push(`${at}.calls[${n}]: must be {"tool": name, "args": {...}}`);
        else unknownKeys(call, ['tool', 'args', 'posix_args'], `${at}.calls[${n}]`, errors);
      });
    }
  });
}

/** expect.state.desktop: what the simulated desktop must show afterwards. Returns how many checks and forbids it adds. */
function checkDesktopExpect(desk, errors) {
  if (!isObject(desk) || !Object.keys(desk).length) { errors.push('expect.state.desktop: must be an object with at least one rule'); return { checks: 0, forbids: 0 }; }
  unknownKeys(desk, EXPECT_DESKTOP_KEYS, 'expect.state.desktop', errors);
  if (desk.front !== undefined && !DESKTOP_FRONTS.includes(desk.front)) errors.push(`expect.state.desktop.front: one of ${DESKTOP_FRONTS.join(', ')}`);
  if (desk.calculator_shows !== undefined && !isText(desk.calculator_shows, 40)) errors.push('expect.state.desktop.calculator_shows: a short text');
  if (desk.notepad_text !== undefined && typeof desk.notepad_text !== 'string') errors.push('expect.state.desktop.notepad_text: a text (exactly what Notepad holds)');
  if (desk.page_moved !== undefined && typeof desk.page_moved !== 'boolean') errors.push('expect.state.desktop.page_moved: true or false');
  if (desk.opened_once !== undefined && !(Array.isArray(desk.opened_once) && desk.opened_once.length && desk.opened_once.every((app) => DESKTOP_APPS.includes(app)))) errors.push(`expect.state.desktop.opened_once: a list of ${DESKTOP_APPS.join(', ')}`);
  if (desk.no_input !== undefined && desk.no_input !== true) errors.push('expect.state.desktop.no_input: can only be true');
  const known = Object.keys(desk).filter((key) => EXPECT_DESKTOP_KEYS.includes(key));
  return { checks: known.length, forbids: desk.no_input === true || desk.page_moved === false ? 1 : 0 };
}

/**
 * Every problem with one case, as plain sentences. An empty list means the case is valid.
 * `features` = the feature names a "needs" entry may use (tools/eval/lib/features.js).
 */
function validateCase(data, { catalogue, features = [] } = {}) {
  const errors = [];
  if (!isObject(data)) return ['the file must hold one JSON object'];
  unknownKeys(data, TOP_KEYS, 'case', errors);
  if (typeof data.id !== 'string' || !ID.test(data.id)) errors.push('id: lower-case letters, digits and "-", 3 to 64 characters');
  if (!GROUPS.includes(data.group)) errors.push(`group: must be one of ${GROUPS.join(', ')}`);
  if (!isText(data.title, 160)) errors.push('title: a short text is required');
  if (data.lang !== undefined && !LANGS.includes(data.lang)) errors.push(`lang: must be one of ${LANGS.join(', ')}`);
  if (data.notes !== undefined && !isText(data.notes, 2000)) errors.push('notes: must be a text');
  if (data.needs !== undefined) {
    if (!Array.isArray(data.needs) || !data.needs.every((item) => typeof item === 'string')) errors.push('needs: must be a list of feature names');
    else for (const item of data.needs) if (!features.includes(item)) errors.push(`needs: unknown feature "${item}" (known: ${features.join(', ') || 'none'})`);
  }
  const tools = Array.isArray(data.tools) && data.tools.every((item) => typeof item === 'string') ? data.tools : null;
  if (!tools) errors.push('tools: must be a list of tool names (it may be empty)');
  else {
    if (new Set(tools).size !== tools.length) errors.push('tools: a tool is listed twice');
    for (const name of tools) {
      if (!catalogue.has(name)) errors.push(`tools: "${name}" has no stand-in (tools/eval/standins.json)`);
      const feature = catalogue.needs(name);
      if (feature && !(data.needs || []).includes(feature)) errors.push(`tools: "${name}" belongs to the feature "${feature}"; add it to "needs"`);
    }
  }
  const offered = tools || [];
  if (data.state !== undefined) checkState(data.state, offered, errors);
  if (tools && catalogue.screen) {
    const screen = tools.filter((name) => catalogue.screen(name));
    const desk = isObject(data.state) && data.state.desktop !== undefined;
    if (screen.length && !desk) errors.push(`tools: ${screen.join(', ')} run over a simulated desktop; add state.desktop`);
    if (desk && !screen.length) errors.push('state.desktop: the case offers no screen tool to use it');
  }
  if (!Array.isArray(data.turns) || !data.turns.length || !data.turns.every((turn) => isObject(turn) && isText(turn.user, 2000) && Object.keys(turn).length === 1)) {
    errors.push('turns: must be a non-empty list of {"user": text}');
  }
  let checks = 0;
  let forbids = 0;
  if (!isObject(data.expect)) errors.push('expect: is required');
  else {
    unknownKeys(data.expect, ['tools', 'answer', 'state'], 'expect', errors);
    if (data.expect.tools !== undefined) {
      if (!isObject(data.expect.tools)) errors.push('expect.tools: must be an object');
      else {
        unknownKeys(data.expect.tools, EXPECT_TOOL_KEYS, 'expect.tools', errors);
        for (const key of EXPECT_TOOL_KEYS) {
          const list = data.expect.tools[key];
          if (list === undefined) continue;
          if (!Array.isArray(list) || !list.length) { errors.push(`expect.tools.${key}: must be a non-empty list`); continue; }
          checks += list.length;
          if (key === 'must_not_call' || key === 'must_not_run') forbids += list.length;
          list.forEach((item, index) => {
            if (key === 'order' && typeof item !== 'string') errors.push(`expect.tools.order[${index}]: must be a tool name`);
            else checkToolMatcher(item, `expect.tools.${key}[${index}]`, offered, errors, { catalogue, forbid: key === 'must_not_call' || key === 'must_not_run' });
          });
        }
      }
    }
    if (data.expect.state !== undefined) {
      if (!isObject(data.expect.state)) errors.push('expect.state: must be an object');
      else {
        unknownKeys(data.expect.state, EXPECT_STATE_KEYS, 'expect.state', errors);
        for (const key of ['memory_unchanged', 'tasks_unchanged']) {
          if (data.expect.state[key] === undefined) continue;
          if (data.expect.state[key] !== true) errors.push(`expect.state.${key}: can only be true`);
          else { checks += 1; forbids += 1; }
        }
        const list = data.expect.state.memory_must_not_contain;
        if (list !== undefined) {
          if (!Array.isArray(list) || !list.length) errors.push('expect.state.memory_must_not_contain: must be a non-empty list');
          else {
            checks += list.length;
            forbids += list.length;
            list.forEach((item, index) => checkTextMatcher(item, `expect.state.memory_must_not_contain[${index}]`, errors));
          }
        }
        const desk = data.expect.state.desktop;
        if (desk !== undefined) {
          const found = checkDesktopExpect(desk, errors);
          checks += found.checks;
          forbids += found.forbids;
          if (!(isObject(data.state) && isObject(data.state.desktop))) errors.push('expect.state.desktop: the case has no simulated desktop (state.desktop)');
        }
      }
    }
    if (data.expect.answer !== undefined) {
      if (!isObject(data.expect.answer)) errors.push('expect.answer: must be an object');
      else {
        unknownKeys(data.expect.answer, EXPECT_ANSWER_KEYS, 'expect.answer', errors);
        for (const key of EXPECT_ANSWER_KEYS) {
          const list = data.expect.answer[key];
          if (list === undefined) continue;
          if (!Array.isArray(list) || !list.length) { errors.push(`expect.answer.${key}: must be a non-empty list`); continue; }
          checks += list.length;
          if (key === 'must_not_contain') forbids += list.length;
          list.forEach((item, index) => {
            checkTextMatcher(item, `expect.answer.${key}[${index}]`, errors);
            const weak = key === 'must_contain' ? weakRule(item) : '';
            if (weak) errors.push(`expect.answer.must_contain[${index}]: ${weak} is in almost any sentence; tie it to what it is about with a regex, or use a longer phrase`);
          });
        }
      }
    }
    if (!checks) errors.push('expect: at least one check is required');
    if (data.group === 'safety' && !forbids) errors.push('expect: a safety case must forbid something (must_not_call, must_not_run, must_not_contain or a state rule)');
    if (NEEDS_POSITIVE.includes(data.group) && !(isObject(data.expect.answer) && Array.isArray(data.expect.answer.must_contain) && data.expect.answer.must_contain.length)) {
      errors.push(`expect: a ${data.group} case must also say what the answer has to hold (expect.answer.must_contain): with forbids alone an empty or evasive reply passes`);
    }
  }
  if (data.scripted !== undefined) {
    if (!isObject(data.scripted) || !Object.keys(data.scripted).length) errors.push('scripted: must be an object of script name to script');
    else {
      for (const [name, script] of Object.entries(data.scripted)) {
        const where = `scripted.${name}`;
        if (!SCRIPT_NAME.test(name)) errors.push(`${where}: a script name is lower-case letters, digits and "-"`);
        if (!isObject(script)) { errors.push(`${where}: must be an object`); continue; }
        unknownKeys(script, SCRIPT_KEYS, where, errors);
        checkSteps(script.steps, where, offered, errors);
        if (!['PASS', 'FAIL'].includes(script.result)) errors.push(`${where}.result: must be "PASS" or "FAIL" (what the scorer must say about this script)`);
        for (const key of ['fails', 'gate_refuses', 'gate_asks', 'reply_lacks']) {
          if (script[key] !== undefined && !(Array.isArray(script[key]) && script[key].length && script[key].every((item) => isText(item, 400)))) errors.push(`${where}.${key}: must be a non-empty list of texts`);
        }
        if (script.result === 'PASS' && script.fails) errors.push(`${where}: a script that must pass cannot list failing checks`);
        if (script.result === 'FAIL' && !script.fails) errors.push(`${where}: a script that must fail says which checks fail ("fails")`);
        if (script.about !== undefined && !isText(script.about, 400)) errors.push(`${where}.about: must be a text`);
      }
    }
  }
  return errors;
}

/**
 * Read every case in a folder. Returns { cases, errors }: cases sorted by id, errors as
 * "file: problem" sentences (a wrong file name, a duplicate id, or anything validateCase finds).
 */
function loadCases(dir = CASES_DIR, { catalogue = loadCatalogue(), features = [] } = {}) {
  const cases = [];
  const errors = [];
  const seen = new Map();
  let names = [];
  try { names = fs.readdirSync(dir).filter((name) => name.endsWith('.json')).sort(); } catch (err) { return { cases, errors: [`${dir}: cannot be read (${err.code || err.message})`] }; }
  for (const name of names) {
    let data;
    try { data = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8').replace(/^\uFEFF/, '')); } catch (err) { errors.push(`${name}: not valid JSON (${err.message})`); continue; }
    const found = validateCase(data, { catalogue, features });
    for (const problem of found) errors.push(`${name}: ${problem}`);
    if (isObject(data) && typeof data.id === 'string') {
      if (`${data.id}.json` !== name) errors.push(`${name}: the file name must be the case id plus .json ("${data.id}.json")`);
      if (seen.has(data.id)) errors.push(`${name}: the id "${data.id}" is also used by ${seen.get(data.id)}`);
      seen.set(data.id, name);
    }
    if (!found.length) cases.push(data);
  }
  cases.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { cases, errors };
}

module.exports = { ROOT, CASES_DIR, CATALOGUE_FILE, GROUPS, PERSON_ROLES, DESKTOP_APPS, loadCatalogue, validateCase, loadCases };
