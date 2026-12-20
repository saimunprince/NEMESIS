'use strict';
// Self-awareness plan SW-05: the capability registry. Fake sources and a fake clock; the rule
// table, the People roles, the tool lists and the platform rules are the app's real ones.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const {
  createCapabilities, REASONS, REASON_CODES, UNREAD, ENGINE_REASONS, PLATFORM_STATUS, KIND_NEEDS, ALIASES, CONFIG_MASTER, CONFIG_SWITCH,
} = require('../../electron/services/self/capabilities');
const rules = require('../../electron/services/safety/rules');
const policy = require('../../electron/services/identity/policy');
const toolAvailability = require('../../electron/services/tool-availability');
const { resolveCapabilities } = require('../../electron/platform/capabilities');
const { CAPABILITY_STATUSES } = require('../../electron/platform/contract');
const { redact } = require('../../electron/services/log-redact');

const ROOT = path.join(__dirname, '..', '..');
const NOW = 1766200000000;
const on = (key) => key === CONFIG_MASTER || key === CONFIG_SWITCH;
const peopleOff = { isEnabled: () => false };

function peopleOn({ role = 'owner', state = 'recognized', authenticated = false, mode = 'enforce', enabled = true } = {}) {
  const actor = role
    ? { enabled: true, state, authenticated, personMemory: true, profile: { id: 'p1', role, enabled, overrides: {} } }
    : { enabled: true, state: 'unknown', profile: null, authenticated: false };
  const calls = [];
  return {
    calls,
    isEnabled: () => true,
    policyMode: () => mode,
    actor: () => actor,
    decide: (kind, opts) => { calls.push(opts); return policy.decide(actor, kind); },
  };
}

const ENGINE = [
  { id: 'brain', text: 'Your brain is a model on Anthropic (own key), thinking low, and it can work on this PC.', available: true, reason: '', detail: [] },
  { id: 'pc_work', text: 'You run commands and read, write and find files on this PC.', available: true, reason: '', detail: ['Bash'] },
  { id: 'screen', text: 'You can see the screen and use the mouse and keyboard.', available: false, reason: 'screen control is turned off in Settings', detail: [] },
  { id: 'phone', text: 'You can send a short notification to their phone.', available: true, reason: '', detail: [] },
  { id: 'memory', text: 'You keep long-term memory notes about them.', available: true, reason: '', detail: [] },
];
const WINDOWS = () => ({ os: 'windows', ...resolveCapabilities({ desc: { os: 'windows', environment: 'windows' }, secrets: { available: true } }) });
const LINUX = () => ({ os: 'linux', ...resolveCapabilities({ desc: { os: 'linux', environment: 'linux-wayland-wlroots', sessionType: 'wayland', desktop: 'sway' }, secrets: { available: false } }) });

const MAIL_OK = { providers: [{ id: 'google', connected: true }], icsCalendars: 0 };
const HOME_OK = { configured: true };

function make(over = {}) {
  return createCapabilities({
    getConfig: on,
    people: peopleOff,
    engineCapabilities: () => ENGINE,
    // The two services answer, with an account connected: the registry works the tools out itself.
    serviceStatus: { mail: () => MAIL_OK, home: () => HOME_OK },
    toolGroups: toolAvailability,
    platformCapabilities: WINDOWS,
    rules,
    rulesMode: () => 'log',
    modelLimits: () => ({ lite: false, seesImages: true }),
    localOnly: () => false,
    redact,
    now: () => NOW,
    log: { warn() {} },
    ...over,
  });
}
const find = (answer, id) => answer.items.find((it) => it.id === id);

test('off by default: no source is read and the answer says off', () => {
  let reads = 0;
  const touched = () => { reads += 1; throw new Error('must not be read'); };
  const sources = { engineCapabilities: touched, unavailableTools: touched, platformCapabilities: touched, rulesMode: touched, modelLimits: touched, localOnly: touched, services: touched, people: { isEnabled: touched } };
  for (const getConfig of [undefined, () => undefined, (k) => k === CONFIG_MASTER, (k) => k === CONFIG_SWITCH, () => 'true', () => 1, () => { throw new Error('x'); }]) {
    const reg = make({ getConfig, ...sources });
    assert.deepEqual(reg.list(), { at: NOW, ok: false, reason: 'off' });
    assert.deepEqual(reg.needs(['control_screen']), { at: NOW, ok: false, reason: 'off' });
  }
  assert.equal(reads, 0);
});

test('the list: one shape for every item, JSON-safe, real counts', () => {
  const answer = make().list();
  assert.equal(answer.ok, true);
  assert.equal(answer.at, NOW);
  assert.deepEqual(JSON.parse(JSON.stringify(answer)), answer);
  const ids = new Set();
  for (const it of answer.items) {
    assert.ok(typeof it.id === 'string' && it.id && !ids.has(it.id), `unique id ${it.id}`);
    ids.add(it.id);
    assert.ok(typeof it.group === 'string' && it.group, it.id);
    assert.ok(it.available === true || it.available === false || it.available === null, it.id);
    if (it.available === false) assert.ok(REASON_CODES.includes(it.reason), `${it.id}: ${it.reason}`);
    if (it.available === null) assert.ok(Object.values(UNREAD).includes(it.reason), `${it.id}: ${it.reason}`);
    if (it.available === true) assert.equal(it.reason, undefined, it.id);
  }
  const count = (v) => answer.items.filter((it) => it.available === v).length;
  assert.deepEqual(answer.counts, { total: answer.items.length, available: count(true), unavailable: count(false), unknown: count(null) });
  for (const name of ['engine', 'tools', 'platform', 'rules', 'model', 'localOnly']) assert.equal(answer.sources[name].ok, true, name);
  assert.deepEqual(answer.sources.people, { ok: false, reason: 'off' });
  assert.deepEqual(answer.sources.services, { ok: false, reason: 'not_measured' });
});

test('engine list: available items, and a fixed code for every reason capabilities.py can give', () => {
  const answer = make().list();
  assert.equal(find(answer, 'engine.pc_work').available, true);
  const screen = find(answer, 'engine.screen');
  assert.equal(screen.available, false);
  assert.equal(screen.reason, REASONS.SWITCHED_OFF);
  assert.equal(screen.detail, 'screen control is turned off in Settings');

  // Every reason sentence in the engine's file has a code here (a new sentence fails this test).
  const source = fs.readFileSync(path.join(ROOT, 'jarvis-voice', 'jarvis_voice', 'capabilities.py'), 'utf8');
  const sentences = [];
  const re = /(?:return|reason =|no_agent or \(?(?:"" if \w+ else )?)\s*"([^"]+)"/g;
  for (let m = re.exec(source); m; m = re.exec(source)) if (/[a-z] [a-z]/i.test(m[1])) sentences.push(m[1]);
  assert.ok(sentences.length >= 13, `found ${sentences.length} reason sentences`);
  for (const said of sentences) {
    const reg = make({ engineCapabilities: () => [{ id: 'x', text: 'X.', available: false, reason: said }] });
    const it = find(reg.list(), 'engine.x');
    assert.ok(ENGINE_REASONS.some(([pattern]) => pattern.test(said)), `no code for: ${said}`);
    assert.notEqual(it.reason, REASONS.OTHER, said);
  }
  const want = {
    'the work engine is turned off in settings.toml': REASONS.SWITCHED_OFF,
    'needs a Claude or Gemini brain; this brain can only talk': REASONS.MODEL_LIMIT,
    'screen control works only on Windows': REASONS.NOT_ON_THIS_OS,
    'needs a Jarvis account sign-in': REASONS.NEEDS_SIGN_IN,
    'reminder tools are not given': REASONS.NOT_PROVIDED,
  };
  for (const [said, code] of Object.entries(want)) {
    assert.equal(find(make({ engineCapabilities: () => [{ id: 'x', text: 'X.', available: false, reason: said }] }).list(), 'engine.x').reason, code, said);
  }
});

test('engine list: an unknown reason is "other", a missing answer is not measured, never a guess', () => {
  const reg = make({ engineCapabilities: () => [
    { id: 'a', text: 'A.', available: false, reason: 'something new' },
    { id: 'b', text: 'B.' },
    { id: 'bad id!', text: 'C.', available: true },
    null,
  ] });
  const answer = reg.list();
  assert.equal(find(answer, 'engine.a').reason, REASONS.OTHER);
  assert.equal(find(answer, 'engine.a').detail, 'something new');
  assert.deepEqual([find(answer, 'engine.b').available, find(answer, 'engine.b').reason], [null, 'not_measured']);
  assert.equal(answer.items.filter((it) => it.group === 'engine').length, 2);

  // The list does not reach the app today: the source says so and no engine item is made up.
  for (const [engineCapabilities, reason] of [[undefined, 'not_measured'], [() => null, 'not_measured'], [() => { throw new Error('x'); }, 'error'], [() => 'text', 'error'], [() => Promise.resolve([]), 'error']]) {
    const none = make({ engineCapabilities }).list();
    assert.deepEqual(none.sources.engine, { ok: false, reason });
    assert.equal(none.items.some((it) => it.group === 'engine'), false);
  }
});

test('app tools: not connected, with an alternative; unreadable is not measured', () => {
  const off = toolAvailability.unavailableTools({
    mail: { status: () => ({ providers: [{ id: 'google', connected: false }], icsCalendars: 1 }) },
    home: { status: () => ({ configured: false }) },
  });
  const answer = make({ unavailableTools: () => off }).list();
  const mail = find(answer, 'tools.mail');
  assert.equal(mail.available, false);
  assert.equal(mail.reason, REASONS.NOT_CONNECTED);
  assert.ok(mail.alternative.length > 10);
  assert.deepEqual(mail.unavailableTools, toolAvailability.MAIL_TOOLS);
  assert.equal(find(answer, 'tools.calendar').available, true);
  assert.equal(find(answer, 'tools.home').reason, REASONS.NOT_CONNECTED);

  assert.equal(find(make({ unavailableTools: () => ['home_state'] }).list(), 'tools.home').available, false);
  for (const [over, reason] of [[{ unavailableTools: () => { throw new Error('x'); } }, 'error'], [{ unavailableTools: () => 'x' }, 'error'], [{ toolGroups: null }, 'not_measured'], [{ toolGroups: { MAIL_TOOLS: ['send_mail'] } }, 'not_measured']]) {
    const none = make(over).list();
    assert.deepEqual(none.sources.tools, { ok: false, reason });
    assert.equal(none.items.some((it) => it.group === 'tools'), false);
  }
});

test('app tools: the registry reads the two services itself and gives the same answer as tool-availability.js', () => {
  const cases = [
    [MAIL_OK, HOME_OK],
    [{ providers: [{ id: 'google', connected: false }], icsCalendars: 0 }, { configured: false }],
    [{ providers: [], icsCalendars: 2 }, { configured: true }],
    [{ providers: [{ id: 'google', connected: true }], icsCalendars: 3 }, { configured: false }],
  ];
  for (const [mail, home] of cases) {
    const off = toolAvailability.unavailableTools({ mail: { status: () => mail }, home: { status: () => home } });
    const answer = make({ serviceStatus: { mail: () => mail, home: () => home } }).list();
    for (const [id, names] of [['tools.mail', toolAvailability.MAIL_TOOLS], ['tools.calendar', toolAvailability.CALENDAR_TOOLS], ['tools.home', toolAvailability.HOME_TOOLS]]) {
      assert.equal(find(answer, id).available, !names.some((n) => off.has(n)), `${id} ${JSON.stringify(mail)}`);
    }
    assert.deepEqual(answer.sources.tools, { ok: true, items: 3 });
  }
  const cal = find(make({ serviceStatus: { mail: () => ({ providers: [], icsCalendars: 2 }), home: () => HOME_OK } }).list(), 'tools.calendar');
  assert.deepEqual([cal.accountConnected, cal.calendarFilesOrLinks], [false, 2]);
});

test('app tools: a service that could not be read is never shown as available', () => {
  // The review's case: the mail service throws and the home service did not start.
  // tool-availability.js answers an empty Set for both ("unknown: offer them"); here that is not "works".
  const broken = { mail: { status: () => { throw new Error('mail service down'); } }, home: undefined };
  assert.equal(toolAvailability.unavailableTools(broken).size, 0);
  let answer = make({ serviceStatus: { mail: () => { throw new Error('mail service down'); }, home: undefined } }).list();
  assert.deepEqual(['tools.mail', 'tools.calendar', 'tools.home'].map((id) => [find(answer, id).available, find(answer, id).reason]), [[null, 'error'], [null, 'error'], [null, 'not_measured']]);
  assert.deepEqual(answer.sources.tools, { ok: false, reason: 'error', items: 3, unread: { mail: 'error', home: 'not_measured' } });
  assert.equal(answer.counts.unknown >= 3, true);

  // No status at all (the wiring passed none), with or without the caller's own Set.
  for (const over of [{ serviceStatus: undefined }, { serviceStatus: undefined, unavailableTools: () => new Set() }, { serviceStatus: {} }, { serviceStatus: 'x' }]) {
    answer = make(over).list();
    for (const id of ['tools.mail', 'tools.calendar', 'tools.home']) assert.deepEqual([find(answer, id).available, find(answer, id).reason], [null, 'not_measured'], id);
    assert.deepEqual(answer.sources.tools, { ok: false, reason: 'not_measured', items: 3, unread: { mail: 'not_measured', home: 'not_measured' } });
  }

  // A status of the wrong shape is not read either; one good service is still reported.
  for (const bad of [null, 'ok', {}, { providers: 'google' }]) {
    answer = make({ serviceStatus: { mail: () => bad, home: () => HOME_OK } }).list();
    assert.deepEqual([find(answer, 'tools.mail').available, find(answer, 'tools.mail').reason], [null, 'not_measured'], String(bad));
    assert.equal(find(answer, 'tools.calendar').available, null);
    assert.equal(find(answer, 'tools.home').available, true);
    assert.deepEqual(answer.sources.tools, { ok: true, items: 3, partial: true, unread: { mail: 'not_measured' } });
  }
  for (const bad of [{}, { configured: 'yes' }, null]) {
    answer = make({ serviceStatus: { mail: () => MAIL_OK, home: () => bad } }).list();
    assert.deepEqual([find(answer, 'tools.home').available, find(answer, 'tools.home').reason], [null, 'not_measured']);
    assert.equal(find(answer, 'tools.mail').available, true);
  }

  // No account and a count of calendar files that was not read: the calendar is unknown, not off.
  answer = make({ serviceStatus: { mail: () => ({ providers: [] }), home: () => HOME_OK } }).list();
  assert.deepEqual([find(answer, 'tools.calendar').available, find(answer, 'tools.calendar').reason, find(answer, 'tools.calendar').calendarFilesOrLinks], [null, 'not_measured', null]);

  // A task that needs mail is then "unknown", never "ready".
  const needs = make({ serviceStatus: { mail: () => { throw new Error('x'); }, home: () => HOME_OK } }).needs(['send_mail'], { origin: 'local_typed' });
  assert.equal(needs.ready, null);
  assert.deepEqual(needs.unknown, [{ need: 'send_mail', id: 'tools.mail', reason: 'error' }]);
});

test('platform: every status of the platform contract has a fixed answer', () => {
  for (const status of CAPABILITY_STATUSES) assert.ok(PLATFORM_STATUS[status], status);
  const expected = {
    'Implemented but not manually verified': [true, undefined],
    'Partially supported': [true, undefined],
    'Requires permission': [false, REASONS.NEEDS_PERMISSION],
    'Requires dependency': [false, REASONS.NEEDS_DEPENDENCY],
    'Unsupported by platform': [false, REASONS.NOT_ON_THIS_OS],
    Pending: [false, REASONS.NOT_BUILT],
  };
  const capabilities = {};
  CAPABILITY_STATUSES.forEach((status, i) => { capabilities[`cap${i}`] = { status, reason: `why ${i}`, fix: `Install thing ${i}.` }; });
  capabilities.odd = { status: 'Something else', reason: '', fix: '' };
  const answer = make({ platformCapabilities: () => ({ os: 'linux', capabilities }) }).list();
  CAPABILITY_STATUSES.forEach((status, i) => {
    const it = find(answer, `platform.cap${i}`);
    assert.deepEqual([it.available, it.reason], expected[status], status);
    assert.equal(it.detail, `why ${i}`);
    assert.equal(it.alternative, it.available ? undefined : `Install thing ${i}.`);
  });
  assert.equal(find(answer, 'platform.cap1').limited, true);
  assert.deepEqual([find(answer, 'platform.odd').available, find(answer, 'platform.odd').reason], [null, 'not_measured']);
  assert.equal(answer.sources.platform.os, 'linux');
});

test('platform: the real rules for two machines', () => {
  const win = make().list();
  assert.equal(find(win, 'platform.capture.screen').available, true);
  assert.equal(find(win, 'platform.tray').reason, REASONS.NOT_BUILT);

  const linux = make({ platformCapabilities: LINUX }).list();
  assert.equal(find(linux, 'platform.input.desktop').reason, REASONS.NOT_BUILT);
  assert.equal(find(linux, 'platform.capture.exclude').reason, REASONS.NOT_ON_THIS_OS);
  const secrets = find(linux, 'platform.secrets');
  assert.equal(secrets.reason, REASONS.NEEDS_DEPENDENCY);
  assert.match(secrets.alternative, /keyring/i);

  for (const [platformCapabilities, reason] of [[undefined, 'not_measured'], [() => { throw new Error('x'); }, 'error'], [() => ({ os: 'linux' }), 'error']]) {
    const none = make({ platformCapabilities }).list();
    assert.deepEqual(none.sources.platform, { ok: false, reason });
    assert.equal(none.items.some((it) => it.group === 'platform'), false);
  }
});

test('rule table: a refusal blocks only where it is followed; log mode is shown as written down', () => {
  // Background jobs never touch the screen (rules.js row).
  assert.equal(rules.decide('control_screen', { origin: 'background' }).effect, 'deny');

  const logged = find(make({ rulesMode: () => 'log' }).list({ origin: 'background' }), 'permission.control_screen');
  assert.equal(logged.available, true);
  assert.equal(logged.wouldDeny, true);
  assert.deepEqual(logged.rule, { ok: true, effect: 'deny', risk: 'low', dryRun: false, enforced: false });

  const enforced = find(make({ rulesMode: () => 'enforce' }).list({ origin: 'background' }), 'permission.control_screen');
  assert.equal(enforced.available, false);
  assert.equal(enforced.reason, REASONS.RULE_DENIES);
  assert.match(enforced.alternative, /at the PC/);

  // other_user_data is refused for every origin: no "ask at the PC" alternative.
  const never = find(make({ rulesMode: () => 'enforce' }).list({ origin: 'background' }), 'permission.other_user_data');
  assert.equal(never.reason, REASONS.RULE_DENIES);
  assert.equal(never.alternative, undefined);

  const local = make({ rulesMode: () => 'enforce' }).list({ channel: 'typed' });
  assert.equal(find(local, 'permission.control_screen').available, true);
  assert.equal(find(local, 'permission.delete_files').ask, 'confirm');
  assert.equal(find(local, 'permission.change_permissions').ask, 'prove');
  assert.equal(local.items.filter((it) => it.group === 'permission').length, rules.KINDS.length);
});

test('rule table: a mode or a table that cannot be read is not measured, never "available"', () => {
  const noMode = make({ rulesMode: undefined }).list({ origin: 'background' });
  const it = find(noMode, 'permission.control_screen');
  assert.equal(it.rule.enforced, null);
  assert.equal(it.available, true);
  assert.equal(it.wouldDeny, true);
  assert.equal(noMode.sources.rules.modeReason, 'not_measured');

  const noTable = make({ rules: undefined }).list();
  assert.deepEqual(noTable.sources.rules, { ok: false, reason: 'not_measured' });
  assert.equal(noTable.items.some((x) => x.group === 'permission'), false);

  const broken = make({ rules: { KINDS: ['talk'], decide: () => { throw new Error('x'); } } }).list();
  assert.deepEqual([find(broken, 'permission.talk').available, find(broken, 'permission.talk').reason], [null, 'error']);
});

test('People: not allowed for this person, only where People is followed', () => {
  // needs() is the pre-flight for anyone's task, so it is read for a Family member too.
  const family = peopleOn({ role: 'family', mode: 'enforce' });
  let answer = make({ people: family }).needs(['run_command'], { origin: 'local_voice' });
  assert.equal(answer.ready, false);
  const miss = answer.missing.find((m) => m.id === 'permission.run_command');
  assert.equal(miss.reason, REASONS.NOT_ALLOWED);
  assert.match(miss.alternative, /Owner or an Admin/);
  assert.ok(family.calls.length > 0 && family.calls.every((o) => o.quiet === true), 'People is asked quietly: no audit line');

  answer = make({ people: peopleOn({ role: 'family', mode: 'log' }) }).needs(['run_command'], { origin: 'local_voice' });
  assert.equal(answer.missing.length, 0);
  assert.deepEqual(answer.warnings, [{ need: 'run_command', id: 'permission.run_command', code: 'would_deny_not_enforced' }]);

  const owner = make({ people: peopleOn({ role: 'owner', mode: 'enforce' }) }).list();
  assert.equal(find(owner, 'permission.run_command').ask, 'confirm');
  assert.equal(find(owner, 'permission.credentials').ask, 'prove');
  assert.equal(find(owner, 'permission.other_user_data').reason, REASONS.NOT_ALLOWED);
  assert.deepEqual(owner.sources.people, { ok: true, mode: 'enforce', role: 'owner' });
});

test('People: the list is for the Owner and Admins; unreadable People shows nobody anything', () => {
  for (const role of ['owner', 'admin']) assert.equal(make({ people: peopleOn({ role }) }).list().ok, true, role);
  for (const role of ['trusted', 'family', 'custom', 'guest']) {
    assert.deepEqual(make({ people: peopleOn({ role }) }).list(), { at: NOW, ok: false, reason: 'not_allowed_for_person' }, role);
  }
  const refused = { at: NOW, ok: false, reason: 'not_allowed_for_person' };
  assert.deepEqual(make({ people: peopleOn({ role: null }) }).list(), refused); // nobody recognised
  assert.deepEqual(make({ people: peopleOn({ role: 'owner', state: 'candidate' }) }).list(), refused); // a guess is nobody
  assert.deepEqual(make({ people: peopleOn({ role: 'owner', enabled: false }) }).list(), refused);
  assert.deepEqual(make({ people: undefined }).list(), { at: NOW, ok: false, reason: 'not_measured' });
  assert.deepEqual(make({ people: { isEnabled: () => { throw new Error('store'); } } }).list(), { at: NOW, ok: false, reason: 'error' });
});

test('model limits: images (R10) and Lite mode (R9), and "not set" stays not measured', () => {
  let answer = make({ modelLimits: () => ({ lite: true, seesImages: false }) }).list();
  assert.deepEqual([find(answer, 'model.images').available, find(answer, 'model.images').reason], [false, REASONS.MODEL_LIMIT]);
  assert.ok(find(answer, 'model.images').alternative);
  assert.deepEqual([find(answer, 'model.full_toolset').available, find(answer, 'model.full_toolset').reason], [false, REASONS.LITE_MODE]);
  assert.match(find(answer, 'model.full_toolset').alternative, /Lite mode off/);

  answer = make({ modelLimits: () => ({ lite: false, seesImages: null }) }).list();
  assert.deepEqual([find(answer, 'model.images').available, find(answer, 'model.images').reason], [null, 'not_measured']);
  assert.equal(find(answer, 'model.full_toolset').available, true);

  for (const [modelLimits, reason] of [[undefined, 'not_measured'], [() => { throw new Error('x'); }, 'error'], [() => 'x', 'error']]) {
    answer = make({ modelLimits }).list();
    for (const id of ['model.images', 'model.full_toolset']) assert.deepEqual([find(answer, id).available, find(answer, id).reason], [null, reason], id);
  }
});

test('Local-only mode: mail, phone notifications and the outside network are off with one reason', () => {
  const answer = make({ localOnly: () => true }).list();
  for (const id of ['tools.mail', 'engine.phone', 'network.outside']) {
    const it = find(answer, id);
    assert.deepEqual([it.available, it.reason], [false, REASONS.LOCAL_ONLY], id);
    assert.match(it.alternative, /Local-only mode off/);
  }
  // The calendar is read through the same account: with no calendar file or link it is off too.
  const cal = find(answer, 'tools.calendar');
  assert.deepEqual([cal.available, cal.reason], [false, REASONS.LOCAL_ONLY]);
  assert.match(cal.alternative, /Local-only mode off/);
  // With a calendar file or link beside the account, which of the two answers was not read here.
  const mixed = find(make({ localOnly: () => true, serviceStatus: { mail: () => ({ providers: [{ connected: true }], icsCalendars: 2 }), home: () => HOME_OK } }).list(), 'tools.calendar');
  assert.deepEqual([mixed.available, mixed.reason], [null, 'not_measured']);
  assert.ok(typeof mixed.detail === 'string' && mixed.detail.length > 10);
  assert.equal(find(make({ serviceStatus: { mail: () => ({ providers: [{ connected: true }], icsCalendars: 2 }), home: () => HOME_OK } }).list(), 'tools.calendar').available, true);

  // A mail account that is not connected keeps its own reason.
  const both = make({ localOnly: () => true, unavailableTools: () => new Set(toolAvailability.MAIL_TOOLS) }).list();
  assert.equal(find(both, 'tools.mail').reason, REASONS.NOT_CONNECTED);

  // Off: nothing is blocked, and whether the internet answers is not this list's reading.
  const off = make().list();
  assert.deepEqual([find(off, 'network.outside').available, find(off, 'network.outside').reason], [null, 'not_measured']);
  assert.equal(find(off, 'tools.mail').available, true);
  for (const [localOnly, reason] of [[undefined, 'not_measured'], [() => { throw new Error('x'); }, 'error'], [() => 'yes', 'error']]) {
    const none = make({ localOnly }).list();
    assert.deepEqual([find(none, 'network.outside').available, find(none, 'network.outside').reason], [null, reason]);
    assert.equal(find(none, 'engine.phone').available, true);
  }
});

test('extra service rows: fixed reason codes only (needs a key), no row replaces a built-in one', () => {
  const answer = make({ services: () => [
    { id: 'service.web_search', group: 'service', available: false, reason: 'needs_key', alternative: 'Add a search key in Settings.' },
    { id: 'service.weather', group: 'nonsense', available: false, reason: 'made up' },
    { id: 'service.phone_link', available: true },
    { id: 'service.unknown' },
    { id: 'tools.mail', available: false, reason: 'needs_key' },
    { id: '' }, null,
  ] }).list();
  assert.deepEqual([find(answer, 'service.web_search').reason, find(answer, 'service.web_search').alternative], [REASONS.NEEDS_KEY, 'Add a search key in Settings.']);
  assert.deepEqual([find(answer, 'service.weather').group, find(answer, 'service.weather').reason], ['service', REASONS.OTHER]);
  assert.equal(find(answer, 'service.phone_link').available, true);
  assert.deepEqual([find(answer, 'service.unknown').available, find(answer, 'service.unknown').reason], [null, 'not_measured']);
  assert.equal(find(answer, 'tools.mail').available, true);
  assert.deepEqual(answer.sources.services, { ok: true, items: 4 });
});

test('every fixed reason code can be produced, and no other', () => {
  const seen = new Set();
  const collect = (answer) => answer.items.forEach((it) => { if (it.available === false) seen.add(it.reason); });
  collect(make({
    engineCapabilities: () => [
      { id: 'a', text: 'A.', available: false, reason: 'needs a Jarvis account sign-in' },
      { id: 'b', text: 'B.', available: false, reason: 'reminder tools are not given' },
      { id: 'c', text: 'C.', available: false, reason: 'brand new sentence' },
      { id: 'd', text: 'D.', available: false, reason: 'Stay quiet is off in Settings' },
    ],
    unavailableTools: () => new Set(toolAvailability.HOME_TOOLS),
    platformCapabilities: LINUX,
    rulesMode: () => 'enforce',
    modelLimits: () => ({ lite: true, seesImages: false }),
    localOnly: () => true,
    services: () => [{ id: 'service.search', available: false, reason: 'needs_key' }],
  }).list({ origin: 'background' }));
  collect(make({ people: peopleOn({ role: 'admin' }) }).list());
  collect(make({ platformCapabilities: () => ({ os: 'macos', capabilities: { x: { status: 'Requires permission', reason: 'r', fix: 'Allow it.' } } }) }).list());
  assert.deepEqual([...seen].sort(), [...REASON_CODES].sort());
});

test('free text passes through the redaction; without a redaction it is dropped', () => {
  const key = `sk-ant-api03-${'A'.repeat(40)}`;
  const sources = {
    engineCapabilities: () => [{ id: 'a', text: `Brain with ${key}.`, available: false, reason: `needs token=${key}` }],
    platformCapabilities: () => ({ os: 'linux', capabilities: { x: { status: 'Requires dependency', reason: `missing ${key}`, fix: `Install with api_key=${key}` } } }),
    services: () => [{ id: 'service.s', available: false, reason: 'needs_key', alternative: `Use ${key}` }],
  };
  const text = JSON.stringify(make(sources).list());
  assert.equal(text.includes(key), false);
  assert.match(text, /<anthropic-key>|<redacted>/);

  const bare = make({ ...sources, redact: undefined }).list();
  assert.equal(JSON.stringify(bare).includes(key), false);
  assert.equal(find(bare, 'engine.a').label, undefined);
  assert.equal(find(bare, 'platform.x').alternative, undefined);
  assert.equal(find(bare, 'platform.x').reason, REASONS.NEEDS_DEPENDENCY);
});

test('needs: ready when everything a task needs is there', () => {
  const answer = make().needs(['change_files', 'send_mail', 'images', 'platform.capture.screen'], { origin: 'local_typed' });
  assert.deepEqual(answer, { at: NOW, ok: true, ready: true, missing: [], unknown: [], asks: [], warnings: [] });
});

test('needs: what is missing, with the reason and the alternative, before anything runs', () => {
  const reg = make({
    unavailableTools: () => new Set(toolAvailability.MAIL_TOOLS),
    modelLimits: () => ({ lite: true, seesImages: false }),
    rulesMode: () => 'enforce',
  });
  const answer = reg.needs(['control_screen', { tool: 'send_mail' }, { kind: 'payments' }, 'images', 'control_screen']);
  assert.equal(answer.ok, true);
  assert.equal(answer.ready, false);
  const got = Object.fromEntries(answer.missing.map((m) => [`${m.need}>${m.id}`, m.reason]));
  assert.deepEqual(got, {
    'control_screen>permission.control_screen': REASONS.RULE_DENIES, // a background job never touches the screen
    'control_screen>engine.screen': REASONS.SWITCHED_OFF,
    'send_mail>tools.mail': REASONS.NOT_CONNECTED,
    'payments>permission.payments': REASONS.RULE_DENIES,
    'images>model.images': REASONS.MODEL_LIMIT,
    'task>model.full_toolset': REASONS.LITE_MODE,
  });
  for (const m of answer.missing) assert.ok(typeof m.group === 'string' && REASON_CODES.includes(m.reason), m.id);
  assert.ok(answer.missing.find((m) => m.id === 'tools.mail').alternative);
  assert.deepEqual(JSON.parse(JSON.stringify(answer)), answer);
});

test('needs: a yes or a proof the step will ask for, and the dry-run origin', () => {
  const answer = make({ rulesMode: () => 'enforce' }).needs(['change_files', 'delete_files']);
  assert.equal(answer.ready, true);
  assert.deepEqual(answer.asks, [
    { need: 'change_files', id: 'permission.change_files', effect: 'confirm' },
    { need: 'delete_files', id: 'permission.delete_files', effect: 'prove' },
  ]);
  // The default origin is a background job, as a workflow step.
  assert.equal(rules.decide('delete_files', { origin: 'background', workflow: true }).effect, 'prove');
});

test('needs: what could not be read is unknown, never missing and never ready', () => {
  let answer = make({ engineCapabilities: undefined }).needs(['control_screen'], { origin: 'local_voice' });
  assert.equal(answer.ready, null);
  assert.deepEqual(answer.missing, []);
  assert.deepEqual(answer.unknown, [{ need: 'control_screen', id: 'engine.screen', reason: 'not_measured' }]);

  answer = make({ modelLimits: () => { throw new Error('x'); } }).needs([]);
  assert.equal(answer.ready, null);
  assert.deepEqual(answer.unknown, [{ need: 'task', id: 'model.full_toolset', reason: 'error' }]);

  answer = make().needs(['fly_to_the_moon', 42, { nothing: true }, 'bad id!'], { origin: 'local_typed' });
  assert.equal(answer.ready, null);
  assert.deepEqual(answer.unknown, [
    { need: 'fly_to_the_moon', reason: 'not_measured' },
    { need: '', reason: 'not_measured' }, { need: '', reason: 'not_measured' }, { need: '', reason: 'not_measured' },
  ]);

  // Missing wins over unknown.
  answer = make({ engineCapabilities: undefined, modelLimits: () => ({ lite: true, seesImages: true }) }).needs(['control_screen'], { origin: 'local_voice' });
  assert.equal(answer.ready, false);

  assert.equal(make().needs(undefined, { origin: 'local_typed' }).ready, true);
  assert.equal(make().needs('mail', { origin: 'local_typed' }).ready, true);
});

test('needs: the tables it reads name real kinds and real ids', () => {
  const ids = new Set(make({ engineCapabilities: () => ['screen', 'pc_work', 'memory'].map((id) => ({ id, text: 'x', available: true })) }).list().items.map((it) => it.id));
  for (const [kind, list] of Object.entries(KIND_NEEDS)) {
    assert.ok(rules.KINDS.includes(kind), kind);
    for (const id of list) assert.ok(ids.has(id), id);
  }
  for (const id of Object.values(ALIASES)) assert.ok(ids.has(id), id);
  // The engine ids named here exist in the engine's file.
  const source = fs.readFileSync(path.join(ROOT, 'jarvis-voice', 'jarvis_voice', 'capabilities.py'), 'utf8');
  for (const id of ['screen', 'pc_work', 'memory', 'phone']) assert.ok(source.includes(`"${id}"`), id);
});

test('it only reads: the module requires nothing and names no way to run or change anything', () => {
  const source = fs.readFileSync(path.join(ROOT, 'electron', 'services', 'self', 'capabilities.js'), 'utf8');
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.equal(/\brequire\s*\(/.test(code), false, 'dependencies are injected');
  assert.equal(/process\.(platform|env)|child_process|\bexec\b|\bspawn\b|writeFile|setMode|setPolicyMode|fetch\(/.test(code), false);
  assert.deepEqual(Object.keys(make()).sort(), ['list', 'needs']);
});

test('a source that throws is logged without its text leaving the redaction, and the rest still answers', () => {
  const lines = [];
  const key = `sk-ant-api03-${'B'.repeat(40)}`;
  const answer = make({ log: { warn: (line) => lines.push(line) }, platformCapabilities: () => { throw new Error(`boom ${key}`); } }).list();
  assert.equal(answer.ok, true);
  assert.equal(answer.sources.platform.reason, 'error');
  assert.equal(find(answer, 'engine.pc_work').available, true);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].includes(key), false);
});
