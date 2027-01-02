'use strict';
// Clean-room black-box tests for electron/services/voice-beta/config.js (docs/cleanroom/voice-beta.md, section 2).
// The parts are reached through VoiceBetaManager (they are mixed into its prototype). No engine runs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');
const { modelKind, modelExtras, routingExtras, LITE_SUGGEST_DEFAULT_B, ConfigPart } = require('../../electron/services/voice-beta/config');
const localOnly = require('../../electron/services/local-only');

const dirs = [];
test.after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); localOnly.set(false); });

// Key-shaped strings are built from pieces so nothing here looks like a real secret.
const fakeKey = (tag) => ['test', tag, 'k3y', '0000'].join('-');

function manager(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-cr-vb-config-'));
  dirs.push(dir);
  const mgr = new VoiceBetaManager({ userDataDir: dir, ...opts });
  const sent = [];
  mgr._sendToWindow = (channel, payload) => sent.push({ channel, payload });
  return { mgr, dir, sent };
}
const quietly = (fn) => {
  const { log, warn, error } = console;
  console.log = () => {}; console.warn = () => {}; console.error = () => {};
  try { return fn(); } finally { console.log = log; console.warn = warn; console.error = error; }
};

test('exports', () => {
  assert.equal(typeof ConfigPart, 'function');
  assert.equal(LITE_SUGGEST_DEFAULT_B, 8);
});

test('modelKind', () => {
  assert.equal(modelKind('anthropic', 'claude-haiku-5-5'), 'haiku');
  assert.equal(modelKind('openrouter', 'anthropic/claude-sonnet-5'), 'sonnet');
  assert.equal(modelKind('anthropic', 'claude-opus-5'), 'opus');
  assert.equal(modelKind('anthropic', 'haiku-only'), '');
  assert.equal(modelKind('anthropic', 'claude-haiku-sonnet'), '');
  assert.equal(modelKind('gemini', 'gemini-3.5-flash-lite'), 'flash-lite');
  assert.equal(modelKind('gemini', 'gemini-3.8-flash'), 'flash');
  assert.equal(modelKind('gemini', 'gemini-3-pro-preview'), 'pro');
  assert.equal(modelKind('ollama', 'claude-haiku'), '');
});

test('modelExtras and routingExtras defaults and cleaning', () => {
  assert.deepEqual(modelExtras({}), { lite: false, liteSuggestB: 8, localVision: { ollama: 'unset' }, replaceRetired: false, tokensOnHome: false });
  assert.deepEqual(modelExtras({ lite: true, liteSuggestB: 12.34, localVision: { ollama: 'yes' }, replaceRetired: 'yes', tokensOnHome: true }),
    { lite: true, liteSuggestB: 12.3, localVision: { ollama: 'yes' }, replaceRetired: false, tokensOnHome: true });
  assert.equal(modelExtras({ liteSuggestB: 500 }).liteSuggestB, 8);
  assert.equal(modelExtras({ localVision: { ollama: 'maybe' } }).localVision.ollama, 'unset');
  assert.deepEqual(routingExtras({}), { strongBrain: '', summaryLocal: false });
  assert.deepEqual(routingExtras({ strongBrain: 'gemini', summaryLocal: true }), { strongBrain: 'gemini', summaryLocal: true });
  assert.equal(routingExtras({ strongBrain: 'nope' }).strongBrain, '');
});

test('getConfig: defaults, no key values, screen off by default', () => {
  const { mgr } = manager();
  const c = mgr.getConfig();
  assert.equal(c.ok, true);
  assert.equal(c.mode, 'custom');
  assert.equal(c.modeChosen, false);
  assert.deepEqual(c.screen, { aim: 'off', chosen: false });
  assert.deepEqual(c.keys.gemini, { set: false, hint: '', source: null });
  assert.deepEqual(c.keys.anthropic, { set: false, hint: '' });
  assert.deepEqual(c.availableProviders, ['anthropic', 'openrouter', 'gemini']);
  assert.equal(c.provider, 'gemini');
  assert.deepEqual(c.ollama, { url: '', set: false });
  assert.deepEqual(c.fallback, []);
  assert.equal(c.liteSuggestB, 8);
  assert.equal(c.strongBrain, '');
  for (const k of ['lite', 'replaceRetired', 'tokensOnHome', 'summaryLocal', 'attachedFiles', 'walkthrough', 'drawOnScreen', 'pointerPreview', 'elementTable', 'textLane', 'windowSwitch']) assert.equal(c[k], false, k);
  assert.deepEqual(c.missing, ['gemini']);
  assert.equal(c.ready, false);
});

test('saveConfig: keys stored cleaned, only hints come back, app key wins', () => {
  const appKey = fakeKey('app');
  const { mgr } = manager({ getAppGeminiKey: () => appKey });
  const own = fakeKey('own');
  const out = mgr.saveConfig({ keys: { anthropic: ` ${own} `, gemini: fakeKey('beta') } });
  assert.equal(out.ok, true);
  assert.deepEqual(out.keys.anthropic, { set: true, hint: '\u2026' + own.slice(-4) });
  assert.equal(out.keys.gemini.source, 'jarvis');
  assert.ok(!JSON.stringify(out).includes(own));
  assert.equal(mgr.savedKey('anthropic'), own);
  assert.equal(mgr.savedKey('gemini'), appKey);
  assert.equal(mgr.savedKey('nope'), '');
  // With an Anthropic key and no choice, the brain is Claude.
  assert.equal(out.provider, 'anthropic');
  assert.deepEqual(out.missing, []);
  assert.equal(out.ready, true);
  // An empty string removes the key.
  assert.equal(mgr.saveConfig({ keys: { anthropic: '' } }).keys.anthropic.set, false);
});

test('saveConfig: refusal codes write nothing', () => {
  const { mgr } = manager();
  const cases = [
    [{ provider: 'groq' }, 'bad_provider'],
    [{ ollamaUrl: 'ftp://x' }, 'bad_ollama_url'],
    [{ fallback: ['nope'] }, 'bad_fallback'],
    [{ fallback: ['groq'] }, 'bad_fallback'],
    [{ provider: 'ollama' }, 'ollama_url_missing'],
    [{ strongBrain: 'gemini' }, 'bad_strong_brain'],
    [{ strongBrain: 5 }, 'bad_strong_brain'],
    [{ models: { openrouter: 'openai/gpt-5' } }, 'bad_model'],
    [{ thinking: 'max' }, 'bad_thinking'],
    [{ mode: 'x' }, 'bad_mode'],
    [{ voice: 'x' }, 'bad_voice'],
    [{ screen: 'x' }, 'bad_screen'],
    [{ stayQuiet: 'yes' }, 'bad_stay_quiet'],
    [{ offlineEars: 'huge' }, 'bad_offline_ears'],
    [{ imageModel: 'Bad Model!' }, 'bad_image_model'],
    [{ imageModel: 3 }, 'bad_image_model'],
    [{ speech: 'x' }, 'bad_speech'],
    [{ approvals: 'x' }, 'bad_approvals'],
    [{ askBeforeIrreversible: 1 }, 'bad_ask_before_irreversible'],
    [{ lite: 'on' }, 'bad_lite'],
    [{ pointerPreview: 1 }, 'bad_pointerPreview'],
    [{ textLane: 'x' }, 'bad_textLane'],
    [{ liteSuggestB: '8' }, 'bad_lite_suggest'],
    [{ liteSuggestB: 0.5 }, 'bad_lite_suggest'],
    [{ localVision: { lmstudio: 'yes' } }, 'bad_local_vision'],
    [{ localVision: { ollama: 'maybe' } }, 'bad_local_vision'],
    [{ localVision: null }, 'bad_local_vision'],
  ];
  for (const [patch, code] of cases) assert.deepEqual(mgr.saveConfig(patch), { ok: false, code }, JSON.stringify(patch));
  assert.equal(fs.existsSync(mgr.configPath), false);
});

test('saveConfig: ollama, fallback ladder and strong brain rules', () => {
  const { mgr } = manager();
  let c = mgr.saveConfig({ provider: 'ollama', ollamaUrl: 'http://127.0.0.1:11434/v1', models: { ollama: 'qwen3:8b' } });
  assert.equal(c.ok, true);
  assert.equal(c.provider, 'ollama');
  assert.deepEqual(c.ollama, { url: 'http://127.0.0.1:11434', set: true });
  c = mgr.saveConfig({ fallback: ['ollama', 'gemini', 'anthropic'] });
  assert.deepEqual(c.fallback, ['gemini', 'anthropic'], 'the main brain is never its own spare');
  c = mgr.saveConfig({ strongBrain: ' Anthropic ' });
  assert.equal(c.strongBrain, 'anthropic');
  c = mgr.saveConfig({ fallback: ['gemini'] });
  assert.equal(c.strongBrain, '', 'a brain taken off the ladder is no longer the strong one');
  c = mgr.saveConfig({ characterId: 'not valid!' });
  assert.equal(c.characterId, null);
  c = mgr.saveConfig({ characterId: 'male_jarvis', captions: 0, liteSuggestB: 3.14, localVision: { ollama: 'no' }, imageModel: ' Flux-1 ' });
  assert.equal(c.characterId, 'male_jarvis');
  assert.equal(c.captions, false);
  assert.equal(c.liteSuggestB, 3.1);
  assert.deepEqual(c.localVision, { ollama: 'no' });
  assert.equal(c.imageModel, 'flux-1');
  const stored = JSON.stringify(require('../../electron/services/key-store').readObject(mgr.configPath));
  assert.match(stored, /"version":1/);
});

test('route rules: _mode, _provider, _acts, _brainKey, _aim, _missing', () => {
  const { mgr } = manager({ getCloudState: () => ({ signedIn: true, active: true }) });
  let cfg = mgr._read();
  assert.equal(mgr._mode(cfg), 'cloud', 'an active plan and no choice means Jarvis Cloud');
  assert.deepEqual(mgr._missing(cfg), []);
  assert.deepEqual(mgr._cloudState(), { signedIn: true, active: true });
  assert.equal(mgr.getConfig().ready, true);
  mgr.saveConfig({ mode: 'custom', screen: 'uitars', models: { openrouter: 'anthropic/claude-sonnet-5' } });
  cfg = mgr._read();
  assert.equal(mgr._mode(cfg), 'custom');
  assert.equal(mgr._aim(cfg), 'claude');
  assert.equal(mgr._aim(), 'claude');
  assert.equal(mgr._acts(cfg, 'openrouter'), true);
  assert.equal(mgr._acts(cfg, 'groq'), false);
  mgr.saveConfig({ models: { openrouter: 'anthropic/claude-haiku-5.5' }, screen: 'off' });
  assert.equal(mgr._aim(), 'off');
  cfg = mgr._read();
  assert.equal(mgr._brainKey(cfg, 'ollama'), '');
  assert.equal(mgr._selectable('ollama'), true);
  assert.equal(mgr._selectable('groq'), false);
  mgr.saveConfig({ speech: 'offline' });
  assert.deepEqual(mgr._missing(mgr._read()), ['gemini'], 'the brain key is still missing');
});

test('Local-only: never cloud, missing is the Ollama server, token use hidden', (t) => {
  const { mgr } = manager({ getCloudState: () => ({ signedIn: true, active: true }) });
  mgr.saveConfig({ mode: 'cloud', tokensOnHome: true });
  localOnly.load('');
  localOnly.set(true);
  t.after(() => localOnly.set(false));
  const cfg = mgr._read();
  assert.equal(mgr._mode(cfg), 'custom');
  assert.deepEqual(mgr._missing(cfg), ['ollama']);
  assert.deepEqual(mgr.tokenUse(), { ok: true, show: false, reason: 'local' });
});

test('tokenUse: off by default; no documents folder', () => {
  const { mgr } = manager();
  assert.deepEqual(mgr.tokenUse(), { ok: true, show: false, reason: 'off' });
  mgr.saveConfig({ tokensOnHome: true, provider: 'ollama', ollamaUrl: 'http://127.0.0.1:11434' });
  assert.deepEqual(mgr.tokenUse(), { ok: true, show: false, reason: 'local' });
  mgr.saveConfig({ provider: 'gemini' });
  mgr.documentsDir = '';
  const saved = process.env.JARVIS_DATA_DIR;
  delete process.env.JARVIS_DATA_DIR;
  try { assert.deepEqual(mgr.tokenUse(), { ok: false, code: 'no_documents' }); } finally { if (saved !== undefined) process.env.JARVIS_DATA_DIR = saved; }
  mgr._read = () => { throw new Error('x'); };
  assert.deepEqual(mgr.tokenUse(), { ok: false, code: 'settings_unreadable' });
});

test('_modelExtrasPayload: unchanged with everything off; lite, vision, strong brain, attached files', () => {
  const { mgr } = manager();
  const base = { mode: 'custom', brain: { provider: 'ollama' }, screen: { aim: 'claude' }, fallback: [{ provider: 'gemini' }, { provider: 'ollama' }] };
  const off = mgr._modelExtrasPayload(JSON.parse(JSON.stringify(base)), mgr._read());
  assert.deepEqual(off, base);
  const cfg = { lite: true, localVision: { ollama: 'no' }, strongBrain: 'gemini', summaryLocal: true, attachedFiles: true };
  const out = mgr._modelExtrasPayload(JSON.parse(JSON.stringify(base)), cfg);
  assert.equal(out.brain.lite, true);
  assert.deepEqual(out.screen, { aim: 'off' });
  assert.equal(out.brain.sees_images, false);
  assert.equal(out.fallback[1].sees_images, false);
  assert.ok(!('sees_images' in out.fallback[0]));
  assert.equal(out.strong_brain, 'gemini');
  assert.equal(out.summary_local, true);
  assert.equal(out.attached_files, true);
  const cloud = mgr._modelExtrasPayload({ mode: 'cloud', brain: { provider: 'anthropic' }, fallback: [] }, { strongBrain: 'gemini', summaryLocal: true });
  assert.ok(!('strong_brain' in cloud) && !('summary_local' in cloud));
  assert.equal(mgr._modelExtrasPayload(null, cfg), null);
});

test('_onModelMissing: every refusal, then one save and one notice', () => {
  const { mgr, sent } = manager();
  const notices = [];
  mgr.onModelReplaced = (n) => notices.push(n);
  quietly(() => {
    assert.equal(mgr._onModelMissing({ provider: 'anthropic', model: 'claude-haiku-5-5', using: 'claude-haiku-5-6' }).code, 'replace_off');
    mgr.saveConfig({ replaceRetired: true });
    assert.equal(mgr._onModelMissing({ provider: 'ollama', model: 'qwen3:4b-instruct', using: 'qwen3:8b' }).code, 'bad_provider');
    assert.equal(mgr._onModelMissing({ provider: 'anthropic', model: 'claude-other', using: 'claude-haiku-5-6' }).code, 'not_the_saved_model');
    assert.equal(mgr._onModelMissing({ provider: 'anthropic', model: 'claude-haiku-5-5', using: 'claude-haiku-5-5' }).code, 'bad_model');
    assert.equal(mgr._onModelMissing({ provider: 'anthropic', model: 'claude-haiku-5-5', using: 'claude-sonnet-5' }).code, 'other_kind');
    const ok = mgr._onModelMissing({ provider: 'Anthropic', model: 'claude-haiku-5-5', using: 'claude-haiku-5-6' });
    assert.deepEqual(ok, { ok: true, provider: 'anthropic', from: 'claude-haiku-5-5', to: 'claude-haiku-5-6' });
    assert.equal(mgr.getConfig().models.anthropic, 'claude-haiku-5-6');
    assert.deepEqual(sent, [{ channel: 'voice-beta:model-replaced', payload: { provider: 'anthropic', from: 'claude-haiku-5-5', to: 'claude-haiku-5-6' } }]);
    assert.equal(notices.length, 1);
  });
});

test('_characterPayload and _appName', () => {
  const { mgr } = manager();
  assert.equal(mgr._appName(), 'Jarvis');
  const p = mgr._characterPayload({ id: 'Male_Jarvis', name: '  Max  ', gender: 'other', prompt: 'p'.repeat(7000), tools: ['web', 'none'] });
  assert.equal(p.id, 'male_jarvis');
  assert.equal(p.name, 'Max');
  assert.equal(p.gender, 'male');
  assert.equal(p.prompt.length, 6000);
  assert.equal(p.app_name, 'Jarvis');
  assert.deepEqual(p.tools, ['web']);
  const q = mgr._characterPayload({ id: 'bad id!', gender: 'female' });
  assert.equal(q.id, 'custom');
  assert.equal(q.gender, 'female');
  assert.ok(!('tools' in q));
  assert.ok(Array.isArray(mgr._blockedPhrases()));
});

test('_agentPayload: tools, history, absent fields stay absent, trims are recorded', () => {
  const { mgr } = manager();
  assert.equal(mgr._agentPayload(null), null);
  const tools = [{ name: 'good_tool', description: 'd', parameters: { a: 1 } }, { name: 'Bad', description: 'd' }, { name: 'no_desc', description: '  ' }];
  for (let i = 0; i < 60; i++) tools.push({ name: `tool_${i}`, description: 'x' });
  const history = [{ role: 'system', text: 'x' }, { role: 'user', text: '' }];
  for (let i = 0; i < 45; i++) history.push({ role: i % 2 ? 'assistant' : 'user', text: `turn ${i}` });
  const out = quietly(() => mgr._agentPayload({ tools, history, memory: 'remember this', user_name: 'Ana', awareness: '  ', session: '0123ABCD-0123-4567-89AB-0123456789AB', greet: false }));
  assert.equal(out.tools.length, 48);
  assert.deepEqual(out.tools[0], { name: 'good_tool', description: 'd', parameters: { a: 1 } });
  assert.equal(out.history.length, 40);
  assert.equal(out.history[39].text, 'turn 44');
  assert.equal(out.memory, 'remember this');
  assert.equal(out.user_name, 'Ana');
  assert.equal(out.greet, false);
  assert.equal(out.session, '0123abcd-0123-4567-89ab-0123456789ab');
  assert.ok(!('awareness' in out) && !('memory_dir' in out));
  assert.deepEqual(mgr._trimmed, []);
  const bare = quietly(() => mgr._agentPayload({ memory: 'm' }));
  for (const k of ['history', 'session', 'greet', 'awareness', 'memory_dir']) assert.ok(!(k in bare), k);
  quietly(() => mgr._agentPayload({ memory: 'x'.repeat(40001), awareness: 'y'.repeat(8001) }));
  assert.deepEqual(mgr._trimmed, ['memory', 'awareness']);
});

test('_fallbackPayload keeps only spares that can run now', () => {
  const { mgr } = manager({ getAppGeminiKey: () => fakeKey('g') });
  mgr.saveConfig({ provider: 'gemini', fallback: ['anthropic', 'ollama', 'openrouter'], ollamaUrl: 'http://127.0.0.1:11434' });
  const cfg = mgr._read();
  assert.deepEqual(mgr._fallbackPayload(cfg, 'gemini'), [{ provider: 'ollama', model: 'qwen3:4b-instruct', url: 'http://127.0.0.1:11434' }]);
});

test('_skillsPayload', () => {
  const { mgr } = manager();
  assert.equal(mgr._skillsPayload(), null);
  mgr.skills = { forEngine: () => ({ dir: 'x' }) };
  // Version 1: always through the app's confirm; no environment variable turns that off.
  const saved = process.env.JARVIS_SKILLS_VIA_APP;
  try {
    for (const value of [undefined, '0', 'off', '1']) {
      if (value === undefined) delete process.env.JARVIS_SKILLS_VIA_APP; else process.env.JARVIS_SKILLS_VIA_APP = value;
      assert.deepEqual(mgr._skillsPayload(), { dir: 'x', saveViaApp: true }, String(value));
    }
  } finally { if (saved === undefined) delete process.env.JARVIS_SKILLS_VIA_APP; else process.env.JARVIS_SKILLS_VIA_APP = saved; }
  mgr.skills = { forEngine: () => { throw new Error('x'); } };
  assert.equal(quietly(() => mgr._skillsPayload()), null);
});
