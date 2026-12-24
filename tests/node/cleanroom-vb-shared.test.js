'use strict';
// Clean-room black-box tests for electron/services/voice-beta/shared.js (docs/cleanroom/voice-beta.md, section 1).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const vb = require('../../electron/services/voice-beta/shared');

test('fixed lists and patterns keep their values and order', () => {
  assert.deepEqual(vb.PROVIDERS, ['anthropic', 'gemini', 'groq', 'openrouter', 'ollama']);
  assert.deepEqual(vb.AVAILABLE_PROVIDERS, ['anthropic', 'openrouter', 'gemini']);
  assert.deepEqual(vb.EXTRA_PROVIDERS, ['ollama']);
  assert.deepEqual(vb.KEY_NAMES, ['gemini', 'geminiBackup', 'anthropic', 'groq', 'openrouter']);
  assert.deepEqual(vb.AIMS, ['off', 'claude', 'uitars']);
  assert.deepEqual(vb.THINKING, ['low', 'medium', 'high']);
  assert.deepEqual(vb.MODES, ['cloud', 'custom']);
  assert.deepEqual(vb.VOICES, ['live', 'tts']);
  assert.deepEqual(vb.SPEECH, ['cloud', 'offline', 'auto']);
  assert.deepEqual(vb.APPROVALS, ['full-trust', 'ask']);
  assert.deepEqual(vb.EARS, ['base', 'small']);
  assert.deepEqual(vb.CHARACTER_TOOL_WORDS, ['read_files', 'write_files', 'shell', 'web', 'screen', 'memory', 'messages', 'none']);
  assert.deepEqual(vb.DEFAULT_MODELS, {
    anthropic: 'claude-haiku-5-5', gemini: 'gemini-3.5-flash-lite', groq: 'openai/gpt-oss-120b',
    openrouter: 'anthropic/claude-haiku-5.5', ollama: 'qwen3:4b-instruct',
  });
  assert.equal(vb.MAX_FALLBACK, 3);
  assert.equal(vb.MAX_AGENT_TOOLS, 48);
  assert.equal(vb.MAX_WORLD_SEARCHES, 5);
  assert.equal(vb.ATTACHMENTS_DIR, 'voice-beta-attachments');
  assert.equal(vb.PYCACHE_DIR, 'voice-beta-pycache');
  assert.equal(vb.MAX_ATTACHMENTS, 5);
  assert.equal(vb.MAX_ATTACHMENT_BYTES, 50 * 1024 * 1024);
  assert.equal(vb.ATTACHMENT_KEEP_MS, 14 * 24 * 60 * 60 * 1000);
  assert.equal(vb.GATEWAY_TIMEOUT_MS, 15000);
  assert.equal(vb.OLLAMA_TAGS_TIMEOUT_MS, 3000);
  assert.ok(vb.SESSION_ID.test('0123abcd-0123-4567-89ab-0123456789ab'));
  assert.ok(!vb.SESSION_ID.test('0123ABCD-0123-4567-89ab-0123456789ab'));
  assert.ok(vb.WORK_ID.test('desk_1-a') && !vb.WORK_ID.test('a b'));
  assert.ok(vb.TASK_ID.test('abcd') && !vb.TASK_ID.test('abc'));
  for (const s of ['done', 'failed', 'stopped']) assert.ok(vb.VISUAL_STATUSES.has(s) && vb.WORLD_STATUSES.has(s) && vb.SOUL_STATUSES.has(s));
  assert.deepEqual([...vb.TASK_OPEN].sort(), ['needs_input', 'queued', 'running']);
});

test('env-tunable timings fall back to their defaults', () => {
  assert.equal(vb.num('JARVIS_CR_VB_UNSET_' + Date.now(), 42), 42);
  if (!process.env.JARVIS_VOICE_START_TIMEOUT_MS) assert.equal(vb.START_TIMEOUT_MS, 5 * 60 * 1000);
  if (!process.env.JARVIS_VOICE_KEEP_WARM_MS) assert.equal(vb.KEEP_WARM_MS, 2 * 60 * 1000);
  if (!process.env.JARVIS_VOICE_WORK_KEEP_WARM_MS) assert.equal(vb.WORK_KEEP_WARM_MS, 10 * 60 * 1000);
  if (!process.env.JARVIS_VOICE_WORK_CLOUD_TTL_MS) assert.equal(vb.WORK_CLOUD_TTL_MS, 5 * 60 * 1000);
});

test('markFatal: fatal is true but not enumerable', () => {
  const err = Object.assign(new Error('x'), { code: 'c' });
  assert.equal(vb.markFatal(err), err);
  assert.equal(err.fatal, true);
  assert.ok(!Object.keys(err).includes('fatal'));
});

test('allowedModel and isOpenRouterClaude', () => {
  assert.equal(vb.isOpenRouterClaude('Anthropic/claude-x'), true);
  assert.equal(vb.isOpenRouterClaude('openai/gpt'), false);
  assert.equal(vb.allowedModel('openrouter', 'anthropic/claude-haiku-5.5'), true);
  assert.equal(vb.allowedModel('openrouter', 'openai/gpt-5'), false);
  assert.equal(vb.allowedModel('gemini', 'gemini-3.8-flash'), true);
  assert.equal(vb.allowedModel('gemini', 'claude-haiku'), false);
  assert.equal(vb.allowedModel('anthropic', 'bad model'), false);
  assert.equal(vb.allowedModel('ollama', 'qwen3:4b'), true);
});

test('cleanOllamaUrl', () => {
  assert.equal(vb.cleanOllamaUrl(''), '');
  assert.equal(vb.cleanOllamaUrl('  '), '');
  assert.equal(vb.cleanOllamaUrl('http://192.168.1.5:11434/'), 'http://192.168.1.5:11434');
  assert.equal(vb.cleanOllamaUrl('http://h:11434/v1'), 'http://h:11434');
  assert.equal(vb.cleanOllamaUrl('https://h/ollama/'), 'https://h/ollama');
  assert.equal(vb.cleanOllamaUrl('ftp://h'), null);
  assert.equal(vb.cleanOllamaUrl('http://u:p@h'), null);
  assert.equal(vb.cleanOllamaUrl('http://h/?x=1'), null);
  assert.equal(vb.cleanOllamaUrl('http://h/#a'), null);
  assert.equal(vb.cleanOllamaUrl('not a url'), null);
});

test('localBrainSkipLine: only for the two hold codes', () => {
  assert.equal(vb.localBrainSkipLine('x', 'other'), null);
  assert.match(vb.localBrainSkipLine('world brief', 'local_brain_busy'), /^\[VoiceBeta\] .*background world brief skipped — local brain busy/);
  assert.match(vb.localBrainSkipLine('visual page', 'local_brain_off'), /background visual page skipped — local brain slow/);
});

test('cidOf', () => {
  assert.equal(vb.cidOf({ cid: 'a.b-1' }), 'a.b-1');
  assert.equal(vb.cidOf({ cid: 'bad cid' }), '');
  assert.equal(vb.cidOf(null), '');
});

test('taskSummary: known fields only, self extras only with self', () => {
  assert.equal(vb.taskSummary(null), null);
  assert.equal(vb.taskSummary({ id: 'x' }), null);
  const raw = {
    id: 'task-1', agent: 'a'.repeat(50), goal: 'g', status: 'weird', priority: 'urgent', max_rounds: 3, rounds: 'n',
    steps: [{ text: 't', status: 'ok', check: 'seen' }], workflow: { approved: true }, brain: ' Claude ', secret: 'no',
    role: 'coding', workspace_id: 'w_0123456789abcdef', depends_on: ['dep-1', 'bad id'], locks: ['tab:active', 'nope'],
    history: [{ at: 1, from: 'queued', to: 'running', reason: 'go' }, { to: 'bogus' }], updated: 'yesterday',
  };
  const plain = vb.taskSummary(raw);
  assert.equal(plain.id, 'task-1');
  assert.equal(plain.agent.length, 40);
  assert.equal(plain.status, 'queued');
  assert.equal(plain.priority, 'normal');
  assert.equal(plain.maxRounds, 3);
  assert.equal(plain.rounds, null);
  assert.equal(plain.evidence, 0);
  assert.equal(plain.updated, 'yesterday');
  assert.deepEqual(plain.steps, [{ text: 't', status: 'ok' }]);
  assert.ok(!('workflow' in plain) && !('brain' in plain) && !('secret' in plain));
  assert.equal(plain.role, 'coding');
  assert.equal(plain.workspaceId, 'w_0123456789abcdef');
  assert.deepEqual(plain.dependsOn, ['dep-1']);
  assert.deepEqual(plain.locks, ['tab:active']);
  assert.deepEqual(plain.history, [{ at: 1, from: 'queued', to: 'running', reason: 'go' }]);
  const withSelf = vb.taskSummary(raw, { self: true });
  assert.deepEqual(withSelf.steps, [{ text: 't', status: 'ok', check: 'seen' }]);
  assert.deepEqual(withSelf.workflow, { approved: true });
  assert.equal(withSelf.brain, 'Claude');
  const bare = vb.taskSummary({ id: 'task-2', status: 'done' });
  for (const k of ['role', 'workspaceId', 'dependsOn', 'waiting', 'locks', 'history']) assert.ok(!(k in bare));
});

test('plainTask drops the self extras and keeps a plain task as the same object', () => {
  const t = { id: 'a', steps: [{ text: 'x' }] };
  assert.equal(vb.plainTask(t), t);
  const out = vb.plainTask({ id: 'a', brain: 'b', workflow: { approved: true }, steps: [{ text: 'x', check: 'seen' }] });
  assert.deepEqual(out, { id: 'a', steps: [{ text: 'x' }] });
  assert.equal(vb.plainTask(null), null);
});

test('selfRunFacts and selfFact', () => {
  assert.equal(vb.selfRunFacts(null), null);
  assert.equal(vb.selfRunFacts([]), null);
  const f = vb.selfRunFacts({ checks: { seen: 1.7, receipt: 2, asked: 0, missing: 99999 }, fail_kinds: [{ tool: 'Bash', kind: 'timeout' }, { tool: 'bad tool!' }, { tool: 'Read', kind: 'Bad' }], claims_held: 3 });
  assert.deepEqual(f, { checks: { seen: 1, receipt: 2, asked: 0, missing: 10000 }, failKinds: [{ tool: 'Bash', kind: 'timeout' }, { tool: 'Read', kind: '' }], claimsHeld: 3 });
  assert.equal(vb.selfRunFacts({ checks: { seen: 1 } }).checks, null);
  assert.equal(vb.selfFact({ kind: 'other' }), null);
  assert.equal(vb.selfFact({ kind: 'fallback', where: 'turn', failed: 'a' }), null);
  assert.deepEqual(vb.selfFact({ kind: 'fallback', where: 'task', failed: ' gemini ', using: 'claude', reason: 'rate_limit', task: 'task-1' }),
    { kind: 'fallback', where: 'task', failed: 'gemini', using: 'claude', reason: 'rate_limit', task: 'task-1' });
  assert.deepEqual(vb.selfFact({ kind: 'fallback', where: 'turn', failed: 'a', using: 'b', reason: 'Not Valid' }),
    { kind: 'fallback', where: 'turn', failed: 'a', using: 'b', reason: '' });
});

test('safeFileName', () => {
  assert.equal(vb.safeFileName('C:\\x\\..\\a.png', 'image/png'), 'a.png');
  assert.equal(vb.safeFileName('../../etc/passwd', ''), 'passwd');
  assert.equal(vb.safeFileName('', 'image/png'), 'attachment.png');
  assert.equal(vb.safeFileName('...', ''), 'attachment');
  assert.equal(vb.safeFileName('con.txt', ''), '_con.txt');
  assert.equal(vb.safeFileName('a?b*c', 'image/jpeg'), 'a_b_c.jpg');
  assert.equal(vb.safeFileName('name. ', ''), 'name');
  const long = vb.safeFileName('x'.repeat(200) + '.png', '');
  assert.equal(long.length, 120);
  assert.ok(long.endsWith('.png'));
});

test('clean, cleanKey, hint, cleanFallback, characterTools', () => {
  assert.equal(vb.clean('  abc  ', 2), 'ab');
  assert.equal(vb.clean(null, 5), '');
  const k = 'ab ' + 'cd\n' + 'ef';
  assert.equal(vb.cleanKey(k), 'abcdef');
  assert.equal(vb.cleanKey('x'.repeat(500)).length, 400);
  assert.equal(vb.hint(''), '');
  assert.equal(vb.hint('abcdefgh'), '\u2026efgh');
  assert.deepEqual(vb.cleanFallback([' Gemini', 'gemini', 'ollama', 'anthropic', 'groq']), ['gemini', 'ollama', 'anthropic']);
  assert.equal(vb.cleanFallback(['nope']), null);
  assert.equal(vb.cleanFallback('gemini'), null);
  assert.deepEqual(vb.characterTools(['web', 'none', 'shell']), ['shell', 'web']);
  assert.deepEqual(vb.characterTools(['none']), ['none']);
  assert.deepEqual(vb.characterTools('web'), []);
});

test('pickMemory', () => {
  const bad = vb.pickMemory(null, []);
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'memory_failed');
  assert.deepEqual(vb.pickMemory({ ok: false, reason: 'no_store', message: 'x'.repeat(500), saved: 'yes' }, ['message', 'saved']),
    { ok: false, code: 'no_store', message: 'x'.repeat(400), saved: 'yes' });
  assert.deepEqual(vb.pickMemory({ ok: true, done: 1 }, ['done', 'missing']), { ok: true, done: false });
});

test('engineLaunch: env, args and removed variables', () => {
  const base = { PATH: process.env.PATH || '', PYTHONHOME: 'x', PYTHONPATH: 'y', ANTHROPIC_API_KEY: 'k', CLAUDE_CONFIG_DIR: 'c', claudecode: '1', PYTHONPYCACHEPREFIX: 'p', PYTHONOPTIMIZE: '2' };
  const userDataDir = path.join('C:', 'ud');
  const shipped = vb.engineLaunch({ runtime: { bytecode: true, server: 'server.py' }, userDataDir, baseEnv: base, token: 't0k', parentPid: 7, logPath: 'log.txt', spawnedAt: 5 });
  assert.equal(shipped.shipped, true);
  assert.deepEqual(shipped.args, ['-B', 'server.py']);
  const env = shipped.env;
  assert.equal(env.PYTHONIOENCODING, 'utf-8');
  assert.equal(env.PYTHONUTF8, '1');
  assert.equal(env.PYTHONUNBUFFERED, '1');
  assert.equal(env.JARVIS_VOICE_TOKEN, 't0k');
  assert.equal(env.JARVIS_VOICE_PARENT_PID, '7');
  assert.equal(env.JARVIS_VOICE_LOG, 'log.txt');
  assert.equal(env.JARVIS_VOICE_SPAWNED_AT, '5');
  assert.equal(env.JARVIS_VOICE_AGENT_HOME, path.join(userDataDir, 'voice-beta-agent'));
  for (const gone of ['PYTHONHOME', 'PYTHONPATH', 'ANTHROPIC_API_KEY', 'CLAUDE_CONFIG_DIR', 'claudecode', 'PYTHONPYCACHEPREFIX', 'PYTHONOPTIMIZE']) assert.ok(!(gone in env), gone);
  const dev = vb.engineLaunch({ runtime: { server: 's.py' }, userDataDir, baseEnv: base, token: 't', parentPid: 1, logPath: 'l' });
  assert.equal(dev.shipped, false);
  assert.deepEqual(dev.args, ['s.py']);
  assert.equal(dev.env.PYTHONPYCACHEPREFIX, path.join(userDataDir, 'voice-beta-pycache'));
});

test('startTiming', () => {
  assert.deepEqual(vb.startTiming({ startedAt: 1000, engineWaitMs: 12.6, gatewayMs: 3.2, now: 2000 }), { engine_wait_ms: 13, gateway_ms: 3, since_click_ms: 1000 });
  assert.deepEqual(vb.startTiming({ startedAt: 'x', engineWaitMs: -5, now: 2000 }), { engine_wait_ms: 0 });
  assert.deepEqual(vb.startTiming({ startedAt: 0, engineWaitMs: 1, now: 11 * 60 * 1000 }), { engine_wait_ms: 1 });
});

test('legacyBytecodeDir', () => {
  assert.equal(vb.legacyBytecodeDir('', 'x'), null);
  assert.equal(vb.legacyBytecodeDir('ud', ''), null);
  const root = path.resolve('some', 'resources');
  const out = vb.legacyBytecodeDir(path.resolve('ud'), root);
  assert.equal(out.prefix, path.join(path.resolve('ud'), 'voice-beta-pycache'));
  assert.ok(out.target.startsWith(out.prefix + path.sep));
  assert.ok(out.target.endsWith(path.join('some', 'resources')));
});
