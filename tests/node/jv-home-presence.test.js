// Home screen, round 7 (dist/jv-home.js section G and dist/jv-polish.js section I): the pure helpers
// behind the live activity line, the nodes that react, the background-task line and the headline
// "Ask" button; plus the bundle hooks they rely on. The drawing needs the live app (smoke run).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..');
const home = require(path.join(root, 'dist', 'jv-home.js'));
const polish = require(path.join(root, 'dist', 'jv-polish.js'));

test('activityText: app tools in plain words', () => {
  assert.equal(home.activityText('web_search', ''), 'Searching the web');
  assert.equal(home.activityText('remember', ''), 'Saving to memory');
  assert.equal(home.activityText('take_screenshot'), 'Reading your screen');
  assert.equal(home.activityText('PowerShell', ''), 'Running a command');
  assert.equal(home.activityText('browse_open', ''), 'Using the browser');
  assert.equal(home.activityText('load_skill', ''), 'Loading a skill');
});

test('activityText: the engine\'s own line wins, a bare tool name does not', () => {
  assert.equal(home.activityText('Read', 'Reading notes.md'), 'Reading notes.md');
  assert.equal(home.activityText('PowerShell', 'List the files in Downloads'), 'List the files in Downloads');
  assert.equal(home.activityText('web_search', 'web_search'), 'Searching the web');
  assert.equal(home.activityText('memory_recall', 'memory_recall'), 'Checking memory');
  // The long "summarizing older messages" line keeps its short form.
  assert.equal(home.activityText('compact', 'Summarizing older messages so I keep remembering everything · about a minute'), 'Tidying up our conversation');
});

test('activityText: unknown tools are named in words, quiet ones show nothing, long lines are cut at a word', () => {
  assert.equal(home.activityText('find_weather_now', ''), 'Using find weather now');
  assert.equal(home.activityText('getStockPrice', ''), 'Using get stock price');
  assert.equal(home.activityText('end_session', ''), '');
  assert.equal(home.activityText('close_panel', 'Closing'), '');
  assert.equal(home.activityText('', ''), '');
  const long = home.activityText('PowerShell', 'Copy every photo from the camera folder into the backup drive and rename them by date');
  assert.ok(long.length <= 46, long);
  assert.ok(long.endsWith('…'));
  assert.ok(!/\s…$/.test(long));
});

test('nodeForTool: memory and skill tools light their node, others none', () => {
  for (const t of ['recall', 'remember', 'follow_up', 'memory', 'Grep', 'memory_remember', 'memory_recall', 'memory_forget', 'remember_photo', 'remember_face']) {
    assert.equal(home.nodeForTool(t), 'memory', t);
  }
  assert.equal(home.nodeForTool('load_skill'), 'skills');
  assert.equal(home.nodeForTool('Skill'), 'skills');
  for (const t of ['web_search', 'manage_notes', 'remember_me_not', '', undefined]) assert.equal(home.nodeForTool(t), '', String(t));
});

test('taskSummary: nothing open → null; finished tasks do not count', () => {
  assert.equal(home.taskSummary([]), null);
  assert.equal(home.taskSummary(null), null);
  assert.equal(home.taskSummary([{ id: 'a', status: 'done', goal: 'x' }, { id: 'b', status: 'failed' }]), null);
  assert.equal(home.taskSummary([{ status: 'running' }]), null); // no id
});

test('taskSummary: progress from plan steps, else from rounds, else unknown', () => {
  const steps = home.taskSummary([{ id: 'a', status: 'running', goal: 'Book the flight', steps: [{ status: 'done' }, { status: 'done' }, { status: 'started' }, { status: 'pending' }] }]);
  assert.equal(steps.progress, 0.5);
  assert.equal(steps.label, 'Task running');
  assert.equal(steps.goal, 'Book the flight');
  assert.equal(steps.count, 1);
  assert.equal(home.taskSummary([{ id: 'a', status: 'running', rounds: 3, maxRounds: 12 }]).progress, 0.25);
  assert.equal(home.taskSummary([{ id: 'a', status: 'running', rounds: 30, maxRounds: 12 }]).progress, 1);
  assert.equal(home.taskSummary([{ id: 'a', status: 'queued' }]).progress, null);
});

test('taskSummary: a task that needs the person comes first; paused alone says paused', () => {
  const sum = home.taskSummary([
    { id: 'a', status: 'running', goal: 'Sort the downloads' },
    { id: 'b', status: 'needs_input', goal: 'Pick a hotel' },
  ]);
  assert.equal(sum.needs, true);
  assert.equal(sum.goal, 'Pick a hotel');
  assert.equal(sum.label, 'Task needs you');
  assert.equal(sum.count, 2);
  const paused = home.taskSummary([{ id: 'a', status: 'paused', goal: 'Clean up' }]);
  assert.equal(paused.paused, true);
  assert.equal(paused.label, 'Task paused');
  assert.equal(home.taskSummary([{ id: 'a', status: 'running' }, { id: 'b', status: 'queued' }]).label, '2 tasks running');
});

test('askLine: the headline as a question, spacing cleaned', () => {
  assert.equal(home.askLine('  Rain due   in Dhaka\ntonight '), 'Tell me more about: Rain due in Dhaka tonight');
});

test('windowKey: window names become one data-jv-win word', () => {
  assert.equal(polish.windowKey('Face Lock'), 'face-lock');
  assert.equal(polish.windowKey('Choose her look'), 'choose-her-look');
  assert.equal(polish.windowKey('Memory'), 'memory');
});

test('bundle: the tool runner and the voice steps report to the home screen', () => {
  const bundle = fs.readFileSync(path.join(root, 'dist', 'assets', 'index-jctDx1f9.js'), 'utf8');
  for (const mark of ['/*jv:tool-hook*/', '/*jv:step-hook*/', '/*jv:step-end-hook*/']) assert.ok(bundle.includes(mark), mark);
  // The runner hands the real runner to the hook and calls it straight when the hook is missing.
  assert.ok(bundle.includes('ide=(x,t,e)=>globalThis.__jvTool?globalThis.__jvTool(x,t,e,jvIde):jvIde(x,t,e),jvIde=async(x,t,e)=>{'));
});

