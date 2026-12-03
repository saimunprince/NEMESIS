// Home screen overlay (dist/jv-home.js): the pure helpers. The drawing needs the live app (smoke run).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const home = require(path.join(__dirname, '..', '..', 'dist', 'jv-home.js'));

test('brainLabel: long model ids become a short spoken name that fits, full name for the tooltip', () => {
  const gemini = { ok: true, provider: 'gemini', models: { gemini: 'gemini-3.5-flash-lite' } };
  assert.equal(home.brainLabel(gemini), 'Gemini Flash Lite');
  assert.equal(home.brainTitle(gemini), 'Gemini · gemini-3.5-flash-lite');
  assert.equal(home.shortModel('claude-haiku-4-5-20251001'), 'Claude Haiku');
  assert.equal(home.shortModel('gemini-2.5-pro-preview-05-06'), 'Gemini Pro');
  assert.equal(home.shortModel('models/gemini-3.1-flash-lite-preview'), 'Gemini Flash Lite');
  assert.equal(home.shortModel('qwen3:8b'), 'qwen3 8b');
  assert.equal(home.shortModel('hunter-fast'), 'hunter-fast');
  for (const id of ['gemini-3.5-flash-lite', 'claude-sonnet-4-5-20250929', 'gemini-2.0-flash-thinking-exp-01-21', 'qwen3:8b', 'hunter-fast']) {
    assert.ok(home.brainLabel({ ok: true, provider: 'gemini', models: { gemini: id } }).length <= 18, id);
  }
});

test('brainLabel: provider and model when short, else the model', () => {
  assert.equal(home.brainLabel({ ok: true, provider: 'ollama', models: { ollama: 'qwen3:latest' } }), 'Ollama · qwen3');
  assert.equal(home.brainLabel({ ok: true, provider: 'ollama', models: { ollama: 'hunter-fast:latest' } }), 'hunter-fast');
  assert.equal(home.brainLabel({ ok: true, provider: 'openrouter', models: { openrouter: 'anthropic/claude-haiku' } }), 'Claude Haiku');
  assert.equal(home.brainLabel({ ok: true, provider: 'groq', models: {} }), 'Groq');
  assert.equal(home.brainLabel({ ok: true, provider: 'newthing' }), 'Newthing');
  assert.equal(home.brainLabel({ ok: false, provider: 'gemini' }), '');
  assert.equal(home.brainLabel(null), '');
});

test('memoryLabel: count, paused, off, unknown', () => {
  assert.equal(home.memoryLabel({ ok: true, enabled: true, stats: { memories: 12 } }), '12 memories');
  assert.equal(home.memoryLabel({ ok: true, enabled: true, stats: { memories: 1 } }), '1 memory');
  assert.equal(home.memoryLabel({ ok: true, enabled: true, stats: { memories: 0 } }), '0 memories');
  assert.equal(home.memoryLabel({ ok: true, enabled: true, paused: true, stats: { memories: 3 } }), 'Paused');
  assert.equal(home.memoryLabel({ ok: true, enabled: false }), 'Off');
  assert.equal(home.memoryLabel({ ok: true, enabled: true, stats: {} }), '');
  assert.equal(home.memoryLabel({ ok: false }), '');
});

test('skillsLabel: all on, some off, unknown', () => {
  assert.equal(home.skillsLabel({ success: true, skills: [] }), '0 skills');
  assert.equal(home.skillsLabel({ success: true, skills: [{ enabled: true }] }), '1 skill');
  assert.equal(home.skillsLabel({ success: true, skills: [{ enabled: true }, { enabled: false }, {}] }), '2 of 3 on');
  assert.equal(home.skillsLabel({ error: 'x' }), '');
});

test('characterLabel: built-in role, own name, persona name, none', () => {
  const store = (o) => (key) => (key in o ? o[key] : null);
  assert.equal(home.characterLabel(store({})), '');
  assert.equal(home.characterLabel(store({ JARVIS_ACTIVE_CHARACTER_ID: 'male_jarvis' })), 'Jarvis');
  assert.equal(home.characterLabel(store({ JARVIS_ACTIVE_CHARACTER_ID: 'female_assistant', JARVIS_PERSONA_V1: '{"female_assistant":{"name":"Mira"}}' })), 'Mira · Assistant');
  assert.equal(home.characterLabel(store({ JARVIS_ACTIVE_CHARACTER_ID: 'c1', JARVIS_CHARACTERS_V1: '[{"id":"c1","name":"Nemesis"}]' })), 'Nemesis');
  assert.equal(home.characterLabel(store({ JARVIS_ACTIVE_CHARACTER_ID: 'c1', JARVIS_CHARACTERS_V1: 'not json' })), '');
});

test('placeOf: coordinates first, else the last known town, else null', () => {
  assert.deepEqual(home.placeOf({ location: 'Home', lat: 23.5, lon: 90.1 }), { name: 'Home', lat: 23.5, lon: 90.1 });
  assert.deepEqual(home.placeOf({ location: 'barisal patuakhali' }), { name: 'Patuakhali', lat: 22.36, lon: 90.33 });
  assert.equal(home.placeOf({ location: 'Somewhere unknown' }), null);
  assert.equal(home.placeOf({ location: 'x', lat: 200, lon: 1 }), null);
  assert.equal(home.placeOf(null), null);
});

test('weatherNow: closest point within three hours', () => {
  const now = Date.UTC(2026, 11, 3, 12);
  const res = { ok: true, series: [{ t: now - 3600000, temp: 20.4, sym: 'rain' }, { t: now + 600000, temp: 24.6, sym: 'partlycloudy_day' }] };
  assert.deepEqual(home.weatherNow(res, now), { temp: 25, sky: 'Partly cloudy' });
  assert.equal(home.weatherNow({ ok: true, series: [{ t: now - 5 * 3600000, temp: 1 }] }, now), null);
  assert.equal(home.weatherNow({ ok: false }, now), null);
  assert.equal(home.skyText('lightrainshowers_day'), 'Showers');
  assert.equal(home.skyText('clearsky_night'), 'Clear');
});

test('headlines: https items only, at most n', () => {
  const feed = { ok: true, items: [
    { title: ' A ', url: 'https://a.example/1', source: 'BBC' },
    { title: 'B', url: 'http://b.example/1' },
    { title: '', url: 'https://c.example/1' },
    { title: 'D', url: 'https://d.example/1', domain: 'd.example' },
    { title: 'E', url: 'https://e.example/1' },
  ] };
  assert.deepEqual(home.headlines(feed, 2), [
    { title: 'A', source: 'BBC', url: 'https://a.example/1' },
    { title: 'D', source: 'd.example', url: 'https://d.example/1' },
  ]);
  assert.deepEqual(home.headlines({ ok: false }), []);
});

test('recentChats: newest with messages; "New Chat" takes the first user words', () => {
  const list = [
    { id: 'a', title: 'New Chat', messages: [], timestamp: 50 },
    { id: 'b', title: 'Old talk', messages: [{ role: 'user', text: 'hi' }], timestamp: 10 },
    { id: 'c', title: 'New Chat', messages: [{ role: 'user', text: '  Plan   my day ' }], timestamp: 30 },
    { id: 'd', title: 'Hidden only', messages: [{ role: 'user', text: 'x', isHidden: true }], timestamp: 40 },
  ];
  assert.deepEqual(home.recentChats(list, 3).map((c) => [c.id, c.title]), [['c', 'Plan my day'], ['b', 'Old talk']]);
  assert.deepEqual(home.recentChats(null), []);
});

test('ago: short relative times', () => {
  const now = Date.UTC(2026, 11, 3, 12);
  assert.equal(home.ago(now - 10000, now), 'now');
  assert.equal(home.ago(now - 5 * 60000, now), '5m');
  assert.equal(home.ago(now - 3 * 3600000, now), '3h');
  assert.equal(home.ago(now - 2 * 86400000, now), '2d');
  assert.equal(home.ago(0, now), '');
});

test('projectAvatarPoint: the camera centre lands in the middle; up is up; turn moves sideways', () => {
  const box = { width: 400, height: 320 };
  const view = { rot: 0, cy: 1.3, vh: 1.73, aspect: 1.25 };
  const mid = home.projectAvatarPoint([0, 1.3, 0], view, box);
  assert.ok(Math.abs(mid.x - 200) < 1e-9 && Math.abs(mid.y - 160) < 1e-9);
  const eye = home.projectAvatarPoint([0, 1.592, 0.12], view, box);
  assert.ok(eye.y < 160 && eye.y > 90, `eye y ${eye.y}`);
  const turned = home.projectAvatarPoint([0, 1.592, 0.12], { ...view, rot: 0.3 }, box);
  assert.ok(turned.x > 200);
});

test('pathPoints and polylineSampler follow an M/L path', () => {
  const pts = home.pathPoints('M 0 0 L 10.5 0 L 10.5 -10');
  assert.deepEqual(pts, [[0, 0], [10.5, 0], [10.5, -10]]);
  const s = home.polylineSampler(pts);
  assert.ok(Math.abs(s.total - 20.5) < 1e-9);
  assert.deepEqual(s.at(0), [0, 0]);
  assert.deepEqual(s.at(1), [10.5, -10]);
  const half = s.at(0.5);
  assert.ok(Math.abs(half[0] - 10.25) < 1e-9 && half[1] === 0);
});
