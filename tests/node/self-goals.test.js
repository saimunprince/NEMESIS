'use strict';
// Self-awareness SW-09 (docs/SELF_AWARENESS_PLAN.md): one read-only view of the work in hand.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createGoals, SWITCH, STATES, BLOCKED_REASONS, SOURCES } = require('../../electron/services/self/goals');
const { taskSummary } = require('../../electron/services/voice-beta/shared');

const NOW = new Date(2026, 11, 18, 12).getTime();
const HOUR = 3600 * 1000;
const silent = { warn() {} };
const on = (key) => key === 'self.enabled' || key === SWITCH;
const peopleOff = () => ({ enabled: false });
const step = (text, status, extra = {}) => ({ text, status, ...extra });

const TASKS = [
  { id: 'task-run', agent: 'researcher', goal: 'Compare three laptops', status: 'running', priority: 'high', deadline: '2026-12-19T09:00:00', updated: NOW / 1000 - 30, steps: [step('Read the reviews', 'done'), step('Make the table', 'started'), step('Write the summary', 'pending')] },
  { id: 'task-queued', agent: 'researcher', goal: 'Find a dentist', status: 'queued', updated: NOW / 1000 - 90, steps: [] },
  { id: 'task-paused', agent: 'researcher', goal: 'Sort the downloads', status: 'paused', updated: NOW / 1000 - 100, steps: [step('List the files', 'pending')] },
  { id: 'task-ask', agent: 'researcher', goal: 'Book a table', status: 'needs_input', question: 'For how many people?', updated: NOW / 1000 - 40, steps: [] },
  { id: 'wf-plan', agent: 'workflow', goal: 'Rename the photos', status: 'needs_input', question: 'This plan has 3 steps. Approve?', workflow: { approved: null }, updated: NOW / 1000 - 50, steps: [step('Open the folder', 'pending')] },
  { id: 'wf-stuck', agent: 'workflow', goal: 'Export the report', status: 'paused', updated: NOW / 1000 - 60, steps: [step('Open the app', 'done', { check: 'seen' }), step('Press Export', 'failed')] },
  { id: 'wf-verify', agent: 'workflow', goal: 'Send the invoice', status: 'paused', updated: NOW / 1000 - 65, steps: [step('Send the mail', 'needs_verify')] },
  { id: 'wf-needs', agent: 'workflow', goal: 'Mail the minutes', status: 'queued', needs: ['mail.send'], updated: NOW / 1000 - 70, steps: [step('Write the mail', 'pending')] },
  { id: 'wf-seen', agent: 'workflow', goal: 'Save the notes file', status: 'done', updated: NOW / 1000 - 200, steps: [step('Write notes.txt', 'done', { check: 'seen' }), step('Skip the copy', 'skipped')] },
  { id: 'wf-receipt', agent: 'workflow', goal: 'Open the browser', status: 'done', updated: NOW / 1000 - 210, steps: [step('Write a file', 'done', { check: 'seen' }), step('Open the page', 'done', { check: 'asked' })] },
  { id: 'wf-bare', agent: 'workflow', goal: 'Tidy the desktop', status: 'done', updated: NOW / 1000 - 215, steps: [step('Move the files', 'done')] },
  { id: 'task-done', agent: 'researcher', goal: 'Summarise the article', status: 'done', evidence: 3, result: 'Here is the summary', updated: NOW / 1000 - 220, steps: [step('Read it', 'done')] },
  { id: 'task-failed', agent: 'researcher', goal: 'Download the dataset', status: 'failed', reason: 'too_many_attempts', updated: NOW / 1000 - 230, steps: [] },
  { id: 'task-stopped', agent: 'researcher', goal: 'Watch the build', status: 'stopped', reason: 'emergency_stop', updated: NOW / 1000 - 240, steps: [] },
  { id: 'task-cancelled', agent: 'researcher', goal: 'Plan the trip', status: 'cancelled', reason: 'user', updated: NOW / 1000 - 250, steps: [] },
];

function setup(over = {}) {
  const calls = [];
  const spy = (name, fn) => () => { calls.push(name); return fn(); };
  const deps = {
    getConfig: on,
    people: peopleOff,
    now: () => NOW,
    log: silent,
    isLocked: () => false,
    capability: (id) => (id === 'mail.send' ? { available: false, reason: 'not connected' } : { available: true }),
    tasks: spy('tasks', () => ({ ok: true, tasks: TASKS })),
    todos: spy('todos', () => [
      { id: 'todo-1', title: 'Buy milk', status: 'open', due_at: '2026-12-18T18:00:00', focus: true },
      { id: 'todo-2', title: 'Call the bank', status: 'done', completed_at: '2026-12-18T09:00:00' },
      { id: 'todo-3', title: 'Old chore', status: 'open', archived_at: '2026-12-01T10:00:00' },
    ]),
    commitments: spy('commitments', () => ({ ok: true, items: [
      { id: 1, uid: 'c-aaa', what: 'Send Rafi the slides', dueTs: NOW + 2 * HOUR, due: false, nudged: false, createdAt: NOW - HOUR },
      { id: 2, uid: 'c-bbb', what: 'Renew the passport', dueTs: null, due: false, nudged: false, createdAt: NOW - HOUR },
      { id: 3, uid: 'c-ccc', what: 'Pay the rent', dueTs: NOW - HOUR, due: true, nudged: true, createdAt: NOW - 5 * HOUR },
    ] })),
    followUps: spy('followUps', () => ({ ok: true, items: [
      { id: 7, uid: 'f-1', what: 'Interview at 3', cue_type: 'event', status: 'open', due_ts: NOW + HOUR, surfaced_count: 0, created_at: NOW - HOUR },
      { id: 8, uid: 'f-2', what: 'Dentist visit', cue_type: 'event', status: 'open', due_ts: NOW - HOUR, surfaced_count: 1, last_surfaced_at: NOW - 600000 },
      { id: 9, uid: 'f-3', what: 'A timed one', cue_type: 'time', status: 'open', due_ts: NOW + HOUR },
      { id: 10, uid: 'f-4', what: 'Driving test', cue_type: 'event', status: 'done', due_ts: NOW - 30 * HOUR },
    ] })),
    routines: spy('routines', () => ({ ok: true, routines: [
      { id: 'r-1', name: 'Morning brief', kind: 'prompt', paused: false, done: false, nextAt: NOW + 20 * HOUR, lastRunAt: NOW - 4 * HOUR, lastStatus: 'ok', lastError: '', waiting: null, backoff: null, running: false },
      { id: 'r-2', name: 'Price watch', kind: 'watch', paused: false, done: false, nextAt: NOW + HOUR, lastRunAt: NOW - HOUR, lastStatus: 'error', lastError: 'timeout', waiting: null, backoff: { until: NOW + 2 * HOUR, failures: 3 }, running: false },
      { id: 'r-3', name: 'News digest', kind: 'prompt', paused: false, done: false, nextAt: NOW + HOUR, waiting: 'locked', backoff: null, running: false },
      { id: 'r-4', name: 'Weekly review', kind: 'prompt', paused: true, done: false, nextAt: null, backoff: null, running: false },
      { id: 'r-5', name: 'One-time check', kind: 'prompt', paused: false, done: true, nextAt: null, lastRunAt: NOW - HOUR, lastStatus: 'ok', backoff: null, running: false },
      { id: 'r-6', name: 'Club news', kind: 'prompt', paused: false, done: false, nextAt: NOW + HOUR, backoff: null, running: true },
    ] })),
    reminders: spy('reminders', () => ({ ok: true, items: [{ id: 'rem-1', cron: '0 9 * * 1', prompt: 'Stand-up meeting', recurring: true, createdAt: NOW - 24 * HOUR }] })),
    contextReminders: spy('contextReminders', () => ({ ok: true, items: [{ id: 'ctx-1', kind: 'app', text: 'Ask about the invoice', app: 'Outlook', createdAt: NOW - HOUR }] })),
    ...over,
  };
  for (const key of Object.keys(deps)) if (deps[key] === undefined) delete deps[key];
  return { goals: createGoals(deps), calls };
}

const byId = (view) => Object.fromEntries(view.items.map((it) => [it.id, it]));

test('off: no source is called, for either switch', async () => {
  for (const getConfig of [() => false, (k) => k === 'self.enabled', (k) => k === SWITCH, () => { throw new Error('config'); }, () => 1]) {
    const { goals, calls } = setup({ getConfig });
    assert.deepEqual(await goals.view(), { at: NOW, ok: false, reason: 'off', sources: {}, items: [], totals: null });
    assert.deepEqual(await goals.brief(), { at: NOW, ok: false, reason: 'off', workingOn: [], unfinished: [], blocked: [] });
    assert.deepEqual(calls, []);
  }
});

test('People on: only the Owner and Admins', async () => {
  const people = () => ({ enabled: true });
  for (const role of ['guest', 'family', 'trusted', 'custom', undefined]) {
    const { goals, calls } = setup({ people });
    assert.equal((await goals.view({ role })).reason, 'not_allowed');
    assert.equal((await goals.brief({ role })).reason, 'not_allowed');
    assert.deepEqual(calls, []);
  }
  for (const role of ['owner', 'admin']) assert.equal((await setup({ people }).goals.view({ role })).ok, true);
  assert.equal((await setup({ people: () => null }).goals.view({ role: 'owner' })).reason, 'not_allowed');
});

test('People on: an item that belongs to another person is left out', async () => {
  const people = () => ({ enabled: true });
  const tasks = () => [
    { id: 'mine', goal: 'My task', status: 'running', profileId: 'p-owner' },
    { id: 'theirs', goal: 'Their task', status: 'running', profileId: 'p-kid' },
    { id: 'nobody', goal: 'Device task', status: 'running' },
  ];
  const only = { tasks, todos: undefined, commitments: undefined, followUps: undefined, routines: undefined, reminders: undefined, contextReminders: undefined };
  const asOwner = await setup({ people, ...only }).goals.view({ role: 'owner', profileId: 'p-owner' });
  assert.deepEqual(asOwner.items.map((it) => it.id), ['task:mine', 'task:nobody']);
  // One item named nobody, so "how many were hidden" was not checked for everything: no number is
  // stated as the whole truth. What was certainly hidden is given as "at least".
  assert.equal(asOwner.hiddenOtherPerson, null);
  assert.deepEqual({ checked: asOwner.ownership.checked, reason: asOwner.ownership.reason, deviceWide: asOwner.ownership.deviceWide, hiddenAtLeast: asOwner.ownership.hiddenAtLeast },
    { checked: false, reason: 'not_measured', deviceWide: 1, hiddenAtLeast: 1 });
  // Every item names its person: the count is a real one.
  const named = await setup({ people, ...only, tasks: () => tasks().slice(0, 2) }).goals.view({ role: 'owner', profileId: 'p-owner' });
  assert.equal(named.hiddenOtherPerson, 1);
  assert.deepEqual(named.ownership, { checked: true, deviceWide: 0 });
  // No profile id given: nothing that names a person is shown.
  const anon = await setup({ people, ...only }).goals.view({ role: 'admin' });
  assert.deepEqual(anon.items.map((it) => it.id), ['task:nobody']);
  assert.equal(anon.hiddenOtherPerson, null);
  assert.equal(anon.ownership.hiddenAtLeast, 2);
  // People off: there is one user, nothing is hidden.
  assert.equal((await setup(only).goals.view()).items.length, 3);
});

test('tasks and workflows: each state from the record', async () => {
  const view = await setup().goals.view();
  assert.equal(view.ok, true);
  const it = byId(view);
  const pick = (id, keys) => Object.fromEntries(keys.map((k) => [k, it[id][k]]));

  assert.deepEqual(pick('task:task-run', ['kind', 'title', 'state', 'priority', 'deadline', 'nextStep', 'updatedAt']),
    { kind: 'task', title: 'Compare three laptops', state: 'active', priority: 'high', deadline: new Date('2026-12-19T09:00:00').getTime(), nextStep: 'Make the table', updatedAt: NOW - 30000 });
  assert.deepEqual(pick('task:task-queued', ['state', 'waitsOn', 'nextStep']), { state: 'pending', waitsOn: 'its turn to run', nextStep: null });
  assert.deepEqual(pick('task:task-paused', ['state', 'waitsOn', 'nextStep']), { state: 'pending', waitsOn: 'being resumed', nextStep: 'List the files' });

  // The exact reasons for "blocked".
  assert.deepEqual(pick('task:task-ask', ['state', 'blockedReason', 'waitsOn']), { state: 'blocked', blockedReason: 'waiting_for_answer', waitsOn: 'For how many people?' });
  assert.deepEqual(pick('workflow:wf-plan', ['kind', 'state', 'blockedReason', 'waitsOn', 'nextStep']),
    { kind: 'workflow', state: 'blocked', blockedReason: 'waiting_for_approval', waitsOn: 'the user approving the plan', nextStep: 'Open the folder' });
  assert.deepEqual(pick('workflow:wf-stuck', ['state', 'blockedReason', 'waitsOn']), { state: 'blocked', blockedReason: 'step_failed', waitsOn: 'Press Export' });
  assert.deepEqual(pick('workflow:wf-needs', ['state', 'blockedReason', 'waitsOn']), { state: 'blocked', blockedReason: 'capability_missing', waitsOn: 'mail.send: not connected' });
  assert.deepEqual(pick('workflow:wf-verify', ['state', 'nextStep']), { state: 'pending', nextStep: 'check whether this already happened: Send the mail' });

  // Done only from a verified result.
  assert.deepEqual(pick('workflow:wf-seen', ['state', 'verified', 'verifiedBy', 'unverified']), { state: 'done', verified: true, verifiedBy: 'steps_checked', unverified: null });
  assert.deepEqual(pick('workflow:wf-receipt', ['state', 'verified', 'unverified']), { state: 'finished_unverified', verified: false, unverified: 'steps_not_all_checked' });
  assert.deepEqual(pick('workflow:wf-bare', ['state', 'verified', 'unverified']), { state: 'finished_unverified', verified: false, unverified: 'no_check_recorded' });
  assert.deepEqual(pick('task:task-done', ['state', 'verified', 'unverified']), { state: 'finished_unverified', verified: false, unverified: 'no_check_recorded' });

  assert.deepEqual(pick('task:task-failed', ['state', 'failure']), { state: 'failed', failure: 'too_many_attempts' });
  assert.deepEqual(pick('task:task-stopped', ['state', 'failure']), { state: 'failed', failure: 'emergency_stop' });
  assert.deepEqual(pick('task:task-cancelled', ['state', 'failure']), { state: 'cancelled', failure: null });
});

test('a workflow plan that waits, as the app really hands it on (taskSummary keeps no workflow field)', async () => {
  const raw = { id: 'wf-1', agent: 'workflow', goal: 'Rename the photos', status: 'needs_input', question: 'Approve?', plan: [], stop_reason: '' };
  const summary = taskSummary(raw);
  assert.ok(summary && !('workflow' in summary));
  const view = await setup({ tasks: () => [summary], todos: undefined, commitments: undefined, followUps: undefined, routines: undefined, reminders: undefined, contextReminders: undefined }).goals.view();
  assert.equal(view.items[0].blockedReason, 'waiting_for_approval');
  // Approved, and needs_input again: that is a question, not the plan.
  const later = await setup({ tasks: () => [{ ...summary, workflow: { approved: true } }] }).goals.view();
  assert.equal(byId(later)['workflow:wf-1'].blockedReason, 'waiting_for_answer');
});

test('to-dos, commitments, follow-ups', async () => {
  const it = byId(await setup().goals.view());
  assert.deepEqual([it['todo:todo-1'].state, it['todo:todo-1'].priority, it['todo:todo-1'].deadline, it['todo:todo-1'].waitsOn], ['pending', 'focus', new Date('2026-12-18T18:00:00').getTime(), 'the user']);
  // A ticked to-do with no record of who ticked it is not "done, verified by the user".
  assert.deepEqual([it['todo:todo-2'].state, it['todo:todo-2'].verified, it['todo:todo-2'].verifiedBy, it['todo:todo-2'].unverified], ['finished_unverified', false, null, 'author_not_recorded']);
  assert.equal(it['todo:todo-3'], undefined); // archived

  assert.deepEqual([it['commitment:c-aaa'].state, it['commitment:c-aaa'].deadline, it['commitment:c-aaa'].nextStep], ['pending', NOW + 2 * HOUR, 'one nudge when it is due']);
  assert.deepEqual([it['commitment:c-bbb'].deadline, it['commitment:c-bbb'].nextStep], [null, null]);
  assert.deepEqual([it['commitment:c-ccc'].state, it['commitment:c-ccc'].nextStep], ['pending', null]); // already nudged, never again

  assert.deepEqual([it['follow_up:f-1'].state, it['follow_up:f-1'].waitsOn, it['follow_up:f-1'].nextStep], ['pending', 'the event being over', 'ask once how it went']);
  assert.deepEqual([it['follow_up:f-2'].state, it['follow_up:f-2'].waitsOn, it['follow_up:f-2'].nextStep], ['pending', 'the user saying how it went', null]);
  assert.equal(it['follow_up:f-3'], undefined); // a timed one is a commitment, not a follow-up
  assert.deepEqual([it['follow_up:f-4'].state, it['follow_up:f-4'].unverified], ['finished_unverified', 'closed_without_check']);
});

test('a due follow-up is blocked by the lock only when the lock is known to be on', async () => {
  const followUps = () => ({ ok: true, items: [{ id: 1, uid: 'f', what: 'Dentist', cue_type: 'event', status: 'open', due_ts: NOW - HOUR, surfaced_count: 0 }] });
  const locked = byId(await setup({ followUps, isLocked: () => true }).goals.view())['follow_up:f'];
  assert.deepEqual([locked.state, locked.blockedReason], ['blocked', 'waiting_for_unlock']);
  for (const isLocked of [() => false, undefined, () => { throw new Error('x'); }]) {
    const free = byId(await setup({ followUps, isLocked }).goals.view())['follow_up:f'];
    assert.deepEqual([free.state, free.blockedReason, free.waitsOn], ['pending', null, null]);
  }
});

test('routines and reminders', async () => {
  const it = byId(await setup().goals.view());
  assert.deepEqual([it['routine:r-1'].state, it['routine:r-1'].deadline, it['routine:r-1'].waitsOn], ['pending', NOW + 20 * HOUR, 'its next time']);
  assert.deepEqual([it['routine:r-2'].state, it['routine:r-2'].blockedReason, it['routine:r-2'].waitsOn, it['routine:r-2'].deadline, it['routine:r-2'].failure],
    ['blocked', 'step_failed', 'a rest after 3 failed runs in a row', NOW + 2 * HOUR, 'timeout']);
  assert.deepEqual([it['routine:r-3'].state, it['routine:r-3'].blockedReason, it['routine:r-3'].nextStep], ['blocked', 'waiting_for_unlock', 'run once after unlock']);
  assert.deepEqual([it['routine:r-4'].state, it['routine:r-4'].waitsOn], ['pending', 'being resumed']);
  assert.deepEqual([it['routine:r-5'].state, it['routine:r-5'].unverified], ['finished_unverified', 'receipt_only']);
  assert.equal(it['routine:r-6'].state, 'active');
  assert.deepEqual([it['reminder:rem-1'].state, it['reminder:rem-1'].title, it['reminder:rem-1'].nextStep], ['pending', 'Stand-up meeting', 'fire on schedule 0 9 * * 1 (repeats)']);
  assert.deepEqual([it['context_reminder:ctx-1'].state, it['context_reminder:ctx-1'].waitsOn], ['pending', 'the app Outlook coming to the front']);
});

test('totals, order and the shape of every item', async () => {
  const view = await setup().goals.view();
  assert.deepEqual(view.totals, { active: 2, pending: 13, blocked: 6, done: 1, finished_unverified: 6, failed: 2, cancelled: 1 });
  assert.equal(Object.values(view.totals).reduce((a, b) => a + b, 0), view.items.length);
  assert.deepEqual(Object.keys(view.totals), [...STATES]);
  assert.deepEqual(Object.keys(view.sources), [...SOURCES]);
  // People is off: there is no other person, so "hidden" is not a count at all (null, reason "off").
  assert.deepEqual([view.partial, view.unread, view.hiddenOtherPerson], [false, [], null]);
  assert.deepEqual(view.ownership, { checked: false, reason: 'off', deviceWide: null });
  for (const name of SOURCES) assert.deepEqual([view.sources[name].ok, view.sources[name].at], [true, NOW]);
  assert.equal(view.sources.todos.skipped, 1);
  assert.equal(view.sources.followUps.skipped, 1);
  const rank = ['blocked', 'active', 'pending', 'failed', 'finished_unverified', 'done', 'cancelled'];
  const ranks = view.items.map((it) => rank.indexOf(it.state));
  assert.deepEqual(ranks, [...ranks].sort((a, b) => a - b));
  const keys = ['id', 'source', 'kind', 'title', 'state', 'verified', 'verifiedBy', 'unverified', 'priority', 'deadline', 'waitsOn', 'blockedReason', 'nextStep', 'failure', 'updatedAt', 'profileId'];
  for (const it of view.items) {
    assert.deepEqual(Object.keys(it), keys);
    assert.ok(STATES.includes(it.state));
    // Blocked always says exactly why; nothing else carries a blocked reason.
    if (it.state === 'blocked') assert.ok(BLOCKED_REASONS.includes(it.blockedReason), it.id);
    else assert.equal(it.blockedReason, null, it.id);
    // "done" always has its proof; nothing unfinished claims to be verified.
    if (it.state === 'done') assert.ok(it.verified === true && it.verifiedBy, it.id);
    else assert.notEqual(it.verified, true, it.id);
  }
  assert.deepEqual(JSON.parse(JSON.stringify(view)), view);
});

test('a source that is missing, fails, throws or hangs is named, and the totals say they are partial', async (t) => {
  // Something here never answers and the code's wait timers are unref'd: keep the event loop alive, or
  // node:test cancels the rest of the file.
  const keepAlive = setInterval(() => {}, 1000);
  t.after(() => clearInterval(keepAlive));
  const { goals } = setup({
    tasks: undefined,
    todos: () => { throw new Error('boom'); },
    commitments: () => ({ ok: false, reason: 'off', items: [] }),
    followUps: () => ({ ok: false, code: 'engine_off' }),
    routines: () => new Promise(() => {}),
    reminders: () => 'nonsense',
    timeoutMs: 20,
  });
  const view = await goals.view();
  assert.equal(view.ok, true);
  assert.deepEqual(view.sources.tasks, { at: NOW, ok: false, reason: 'not_measured' });
  assert.deepEqual(view.sources.todos, { at: NOW, ok: false, reason: 'error' });
  assert.deepEqual(view.sources.commitments, { at: NOW, ok: false, reason: 'off', why: 'off' });
  assert.deepEqual(view.sources.followUps, { at: NOW, ok: false, reason: 'error', why: 'engine_off' });
  assert.deepEqual(view.sources.routines, { at: NOW, ok: false, reason: 'timeout' });
  assert.deepEqual(view.sources.reminders, { at: NOW, ok: false, reason: 'error' });
  assert.equal(view.sources.contextReminders.ok, true);
  assert.equal(view.partial, true);
  assert.deepEqual(view.unread, ['tasks', 'todos', 'commitments', 'followUps', 'routines', 'reminders']);
  assert.deepEqual(view.items.map((it) => it.id), ['context_reminder:ctx-1']);
  assert.deepEqual(view.totals, { active: 0, pending: 1, blocked: 0, done: 0, finished_unverified: 0, failed: 0, cancelled: 0 });
});

test('nothing wired at all: every source "not_measured", no items, no invented counts', async () => {
  const view = await createGoals({ getConfig: on, people: peopleOff, now: () => NOW }).view();
  assert.equal(view.ok, true);
  assert.deepEqual(view.unread, [...SOURCES]);
  assert.deepEqual(view.items, []);
  for (const name of SOURCES) assert.deepEqual(view.sources[name], { at: NOW, ok: false, reason: 'not_measured' });
});

test('async readers, bad rows and long lists', async () => {
  const many = Array.from({ length: 260 }, (_, i) => ({ id: `t${i}`, goal: `Task ${i}`, status: 'queued' }));
  const { goals } = setup({
    tasks: async () => many,
    todos: async () => ({ rows: [null, 'x', { title: 'no id' }, { id: 'ok', title: '   ' }, { id: 'fine', title: 'Fine', status: 'open' }] }),
  });
  const view = await goals.view();
  assert.deepEqual(view.sources.tasks, { at: NOW, ok: true, count: 200, truncated: true });
  assert.deepEqual(view.sources.todos, { at: NOW, ok: true, count: 1, skipped: 4 });
});

test('every text goes through the redaction and is cut', async () => {
  const key = 'sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWX';
  const { goals } = setup({
    tasks: () => [
      { id: 'a', goal: `Use ${key} to log in\u0000\nnow`, status: 'needs_input', question: `token=${key}`, steps: [step(`paste ${key}`, 'pending')] },
      { id: 'b', goal: 'x'.repeat(900), status: 'failed', reason: `Bearer ${key}` },
    ],
    routines: () => ({ routines: [{ id: 'r', name: `Check ${key}`, backoff: { until: NOW + HOUR, failures: 3 }, lastError: `api_key=${key}` }] }),
    reminders: () => ({ items: [{ id: 'm', prompt: `Remind ${key}`, cron: '0 9 * * *' }] }),
  });
  const view = await goals.view();
  assert.equal(JSON.stringify(view).includes(key), false);
  assert.equal(JSON.stringify(await goals.brief()).includes(key), false);
  const it = byId(view);
  assert.equal(it['task:a'].title, 'Use <anthropic-key> to log in now');
  assert.equal(it['task:b'].title.length, 200);

  // A redaction that throws: the text is dropped (and an item with no title is not listed).
  const broken = await setup({ redact: () => { throw new Error('no'); } }).goals.view();
  assert.deepEqual(broken.items, []);
});

test('brief: working on, unfinished, blocked', async () => {
  const brief = await setup().goals.brief({ limit: 3 });
  assert.equal(brief.ok, true);
  assert.deepEqual(brief.workingOn.map((it) => it.id).sort(), ['routine:r-6', 'task:task-run']);
  assert.equal(brief.unfinishedCount, 21);
  assert.equal(brief.unfinished.length, 3);
  assert.equal(brief.blocked.length, 3);
  assert.ok(brief.blocked.every((it) => it.state === 'blocked' && BLOCKED_REASONS.includes(it.blockedReason)));
  assert.ok(brief.finishedUnverified.every((it) => it.state === 'finished_unverified'));
  assert.deepEqual(Object.keys(brief.blocked[0]), ['id', 'kind', 'title', 'state', 'deadline', 'waitsOn', 'blockedReason', 'nextStep']);
  assert.equal((await setup().goals.brief()).blocked.length, 6);
});

test('read-only: every reader is told only the asking channel, and the module has no write function', async () => {
  const seen = [];
  const reader = (...args) => { seen.push(args); return []; };
  const goals = createGoals({ getConfig: on, people: peopleOff, now: () => NOW, tasks: reader, todos: reader, commitments: reader, followUps: reader, routines: reader, reminders: reader, contextReminders: reader });
  await goals.view();
  assert.deepEqual(seen, Array.from({ length: 7 }, () => [{ channel: 'typed' }]));
  seen.length = 0;
  await goals.brief({ channel: 'voice' });
  assert.deepEqual(seen, Array.from({ length: 7 }, () => [{ channel: 'voice' }]));
  seen.length = 0;
  await goals.view({ channel: 'page' }); // anything else is the screen
  assert.deepEqual(seen[0], [{ channel: 'typed' }]);
  assert.deepEqual(Object.keys(goals), ['view', 'brief']);
});

// ── review fixes (20 Dec 2026) ───────────────────────────────────────────────

const ONLY_TASKS = { todos: undefined, commitments: undefined, followUps: undefined, routines: undefined, reminders: undefined, contextReminders: undefined };

test('a workflow whose plan is not approved is blocked on the approval, whatever its status', async () => {
  // workflow.py _await_plan: asked again after a restart or a steer note it stays `queued` (there
  // is no queued -> needs_input), and _advance waits for the same yes while `running`.
  const flow = (id, status, workflow) => ({ id, agent: 'workflow', goal: 'Rename photos', status, question: 'This plan has 3 steps. Approve?', ...(workflow ? { workflow } : null), steps: [step('Open the folder', 'pending')], updated: NOW / 1000 });
  const view = await setup({ ...ONLY_TASKS, tasks: () => [
    flow('wf-queued', 'queued', { approved: false }),
    flow('wf-running', 'running', { approved: false }),
    flow('wf-asked', 'needs_input', { approved: false }),
    flow('wf-approved', 'queued', { approved: true }),
    flow('wf-going', 'running', { approved: true }),
    flow('wf-paused', 'paused', { approved: false }),
    flow('wf-old', 'queued', null), // an engine that sent no workflow field: nothing is assumed
    { id: 'task-q', agent: 'researcher', goal: 'Read the article', status: 'queued', workflow: { approved: false }, steps: [], updated: NOW / 1000 },
  ] }).goals.view();
  const it = byId(view);
  for (const id of ['workflow:wf-queued', 'workflow:wf-running', 'workflow:wf-asked']) {
    assert.deepEqual([it[id].state, it[id].blockedReason, it[id].waitsOn], ['blocked', 'waiting_for_approval', 'the user approving the plan'], id);
  }
  assert.deepEqual([it['workflow:wf-approved'].state, it['workflow:wf-approved'].waitsOn], ['pending', 'its turn to run']);
  assert.equal(it['workflow:wf-going'].state, 'active');
  assert.deepEqual([it['workflow:wf-paused'].state, it['workflow:wf-paused'].waitsOn], ['pending', 'being resumed']);
  assert.deepEqual([it['workflow:wf-old'].state, it['workflow:wf-old'].waitsOn], ['pending', 'its turn to run']);
  // Only a workflow has a plan to approve.
  assert.deepEqual([it['task:task-q'].state, it['task:task-q'].blockedReason], ['pending', null]);
  assert.equal(view.totals.blocked, 3);
});

test('the queued, unapproved workflow as the engine and the app really hand it on', async () => {
  // tasks/store.py summary() sends workflow.approved false; taskSummary keeps it only while the switch is on.
  const raw = { id: 'wf-9', agent: 'workflow', goal: 'Rename the photos', status: 'queued', question: 'This plan has 3 steps. Approve?', workflow: { approved: false }, steps: [{ id: 1, text: 'Open the folder', status: 'pending' }], updated: NOW / 1000 };
  const withSwitch = await setup({ ...ONLY_TASKS, tasks: () => [taskSummary(raw, { self: true })] }).goals.view();
  assert.deepEqual([withSwitch.items[0].state, withSwitch.items[0].blockedReason], ['blocked', 'waiting_for_approval']);
});

test('a ticked to-do is "done" only when its row says the user ticked it', async () => {
  const todos = () => [
    { id: 1, title: 'Pay rent', status: 'done', completed_at: '2026-12-20T09:00:00Z' }, // manage_tasks can write exactly this
    { id: 2, title: 'Call mum', status: 'done', completed_by: 'user' },
    { id: 3, title: 'Send report', status: 'done', completed_by: 'assistant' },
    { id: 4, title: 'Buy milk', status: 'open' },
  ];
  const it = byId(await setup({ todos, tasks: undefined, commitments: undefined, followUps: undefined, routines: undefined, reminders: undefined, contextReminders: undefined }).goals.view());
  assert.deepEqual([it['todo:1'].state, it['todo:1'].verified, it['todo:1'].verifiedBy, it['todo:1'].unverified], ['finished_unverified', false, null, 'author_not_recorded']);
  assert.deepEqual([it['todo:2'].state, it['todo:2'].verified, it['todo:2'].verifiedBy, it['todo:2'].unverified], ['done', true, 'user_marked', null]);
  assert.deepEqual([it['todo:3'].state, it['todo:3'].verified], ['finished_unverified', false]);
  assert.deepEqual([it['todo:4'].state, it['todo:4'].verified, it['todo:4'].unverified], ['pending', null, null]);
});

test('People on: device-wide lists say so; "hidden" is a number only when every item names its person', async () => {
  const people = () => ({ enabled: true });
  // What the sources really send today: no profile id anywhere.
  const admin = await setup({ people, ...ONLY_TASKS, tasks: () => [{ id: 'own-1', agent: 'research', goal: 'Owner private research', status: 'running', updated: NOW / 1000 }] }).goals.view({ role: 'admin', profileId: 'p2' });
  assert.deepEqual(admin.items.map((it) => it.title), ['Owner private research']);
  assert.equal(admin.hiddenOtherPerson, null, 'nothing measured it, so it is not 0');
  assert.equal(admin.ownership.checked, false);
  assert.equal(admin.ownership.reason, 'not_measured');
  assert.equal(admin.ownership.deviceWide, 1);
  assert.match(admin.ownership.note, /kept for this device, not per person/);
  // The same plain statement reaches the my_work tool.
  const brief = await setup({ people, ...ONLY_TASKS, tasks: () => [{ id: 'own-1', agent: 'research', goal: 'Owner private research', status: 'running', updated: NOW / 1000 }] }).goals.brief({ role: 'admin', profileId: 'p2' });
  assert.equal(brief.ownership.reason, 'not_measured');

  // Commitments and follow-ups come from the asking person's own memory: they are not device-wide.
  const mine = await setup({ people, tasks: undefined, todos: undefined, routines: undefined, reminders: undefined, contextReminders: undefined }).goals.view({ role: 'admin', profileId: 'p2' });
  assert.ok(mine.items.length > 0);
  assert.deepEqual(mine.ownership, { checked: true, deviceWide: 0 });
  assert.equal(mine.hiddenOtherPerson, 0);
});

test('a memory the asking person may not use now is "not_allowed" for that list, with the scope\'s own word', async () => {
  for (const reason of ['not_private', 'unknown_person', 'no_consent']) {
    const view = await setup({ commitments: () => ({ ok: false, reason }), followUps: () => ({ ok: false, code: reason }) }).goals.view();
    assert.deepEqual({ ok: view.sources.commitments.ok, reason: view.sources.commitments.reason, why: view.sources.commitments.why }, { ok: false, reason: 'not_allowed', why: reason });
    assert.equal(view.sources.followUps.reason, 'not_allowed');
    assert.equal(view.items.some((it) => it.kind === 'commitment' || it.kind === 'follow_up'), false);
    assert.equal(view.partial, true);
  }
});

test('a routine resting after failures states the count only when the routine gave one', async () => {
  const rest = (backoff) => ({ ok: true, routines: [{ id: 'r', name: 'Brief', backoff, lastError: 'timeout' }] });
  const of = async (backoff) => byId(await setup({ routines: () => rest(backoff) }).goals.view())['routine:r'];
  assert.equal((await of({ until: NOW + 60000 })).waitsOn, 'a rest after failed runs');
  assert.equal((await of({ until: NOW + 60000, failures: 0 })).waitsOn, 'a rest after failed runs');
  assert.equal((await of({ until: NOW + 60000, failures: 'x' })).waitsOn, 'a rest after failed runs');
  assert.equal((await of({ until: NOW + 60000, failures: 1 })).waitsOn, 'a rest after 1 failed run');
  assert.equal((await of({ until: NOW + 60000, failures: 4 })).waitsOn, 'a rest after 4 failed runs in a row');
  assert.equal((await of({ until: NOW + 60000 })).state, 'blocked');
});
