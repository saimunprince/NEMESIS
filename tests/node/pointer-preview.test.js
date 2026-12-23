// Pointer preview (docs/FREEFALL_AUDIT.md, item F15), the app side. The engine's `target` event with
// preview, verb and name (jarvis-voice screen.py) -> voice-beta/screen.js words a status line in the app's
// language -> overlay-marks.js keeps it on the target -> the HUD process gets { preview, status }. Also the
// switch: voice config `pointerPreview`, off by default, and the engine payload's `screen.pointer_preview`.
//
// Stand-ins only: no HUD process, no window, no mouse or keyboard.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { cleanScreenMark, emptyMarks, reduceMarks, marksForHud, previewStatus, PREVIEW_STATUS_CHARS } = require('../../electron/services/overlay-marks');
const { ScreenPart } = require('../../electron/services/voice-beta/screen');
const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');

const TARGET = { step: 2, tool: 'left_click', points: [[900, 500]], preview: true, verb: 'click', name: 'Send' };

test('cleanScreenMark keeps the preview only for an explicit true and a known verb', () => {
  assert.deepEqual(cleanScreenMark('target', TARGET), { phase: 'target', step: 2, tool: 'left_click', points: [[900, 500]], preview: true, verb: 'click', name: 'Send' });
  for (const odd of [{ preview: 'true' }, { preview: 1 }, { verb: 'format_disk' }, { verb: undefined }]) {
    const mark = cleanScreenMark('target', { ...TARGET, ...odd });
    assert.equal(mark.preview, undefined, JSON.stringify(odd));
    assert.equal(mark.verb, undefined);
    assert.equal(mark.name, undefined);
  }
  assert.deepEqual(cleanScreenMark('target', { step: 1, tool: 'left_click', points: [[1, 2]] }), { phase: 'target', step: 1, tool: 'left_click', points: [[1, 2]] });
  const long = cleanScreenMark('target', { ...TARGET, name: 'Send\n\u202eto all ' + 'x'.repeat(80) });
  assert.ok(!/[\n\u202e]/.test(long.name));
  assert.ok(Array.from(long.name).length <= 40);
});

test('previewStatus words the line in English or Bangla, with or without a name', () => {
  assert.equal(previewStatus({ preview: true, verb: 'click', name: 'Send' }), 'Clicking Send');
  assert.equal(previewStatus({ preview: true, verb: 'type', name: 'Subject' }), 'Typing into Subject');
  assert.equal(previewStatus({ preview: true, verb: 'type', name: '' }), 'Typing');
  assert.equal(previewStatus({ preview: true, verb: 'double_click', name: 'Report.docx' }), 'Double-clicking Report.docx');
  assert.equal(previewStatus({ preview: true, verb: 'click', name: 'Send' }, 'bn'), 'Send-এ ক্লিক করছি');
  assert.equal(previewStatus({ preview: true, verb: 'type', name: 'Subject' }, 'bn'), 'Subject-এ লিখছি');
  assert.equal(previewStatus({ preview: true, verb: 'scroll', name: '' }, 'bn'), 'স্ক্রল করছি');
  assert.equal(previewStatus({ verb: 'click', name: 'Send' }), '', 'no preview, no line');
  assert.equal(previewStatus({ preview: true, verb: 'nope', name: 'Send' }), '');
  assert.ok(Array.from(previewStatus({ preview: true, verb: 'click', name: 'y'.repeat(200) })).length <= PREVIEW_STATUS_CHARS);
  for (const line of [previewStatus({ preview: true, verb: 'move', name: '' }), previewStatus({ preview: true, verb: 'move', name: '' }, 'bn')]) {
    assert.doesNotMatch(line, /Jarvis|জার্ভিস/);
  }
});

test('the reducer keeps the line on the target, the HUD gets it, and it goes when the input runs', () => {
  let m = reduceMarks(emptyMarks(), { event: 'screen_mark', ...cleanScreenMark('target', TARGET), preview: true, status: 'Clicking Send' }, 1);
  assert.deepEqual(marksForHud(m).target, { tool: 'left_click', points: [[900, 500]], preview: true, status: 'Clicking Send' });
  m = reduceMarks(m, { event: 'screen_mark', phase: 'acted', step: 2, tool: 'left_click' }, 2);
  assert.equal(marksForHud(m).target, null);
  // A plain target (switch off) goes to the HUD exactly as before.
  const plain = reduceMarks(emptyMarks(), { event: 'screen_mark', phase: 'target', step: 1, tool: 'left_click', points: [[1, 2]] }, 1);
  assert.deepEqual(marksForHud(plain).target, { tool: 'left_click', points: [[1, 2]] });
});

test('a refusal while asking draws the refusal marker where the preview was', () => {
  let m = reduceMarks(emptyMarks(), { event: 'screen_mark', ...cleanScreenMark('target', TARGET), preview: true, status: 'Clicking Send' }, 1);
  m = reduceMarks(m, { event: 'screen_mark', ...cleanScreenMark('check', { step: 2, tool: 'left_click', check: 'risky', ok: false, reason: 'not approved' }) }, 2);
  assert.equal(m.target, null);
  assert.deepEqual([m.refused.x, m.refused.y, m.refused.reason], [900, 500, 'not approved']);
});

function part(config = { pointerPreview: true }, language = 'en') {
  const events = [];
  const p = Object.create(ScreenPart.prototype);
  Object.assign(p, { _screenRuns: 0, _screen: null, _overlayEvent: (ev) => events.push(ev), _sendToWindow() {}, _read: () => config, _language: () => language });
  p._onScreen({ phase: 'start', task: 'x' });
  return { p, events, config };
}

const marksOf = (events) => events.filter((ev) => ev.event === 'screen_mark');

test('the app words the line in its language, and only while the switch is on', () => {
  const en = part();
  en.p._onScreen({ phase: 'target', ...TARGET });
  assert.deepEqual(marksOf(en.events)[0], { event: 'screen_mark', id: 'beta-1', phase: 'target', step: 2, tool: 'left_click', points: [[900, 500]], preview: true, status: 'Clicking Send' });
  const bn = part({ pointerPreview: true }, 'bn');
  bn.p._onScreen({ phase: 'target', ...TARGET });
  assert.equal(marksOf(bn.events)[0].status, 'Send-এ ক্লিক করছি');
  // Turned off in a running conversation: the engine may still send preview fields; nothing of them is shown.
  en.config.pointerPreview = false;
  en.p._onScreen({ phase: 'target', ...TARGET });
  assert.deepEqual(marksOf(en.events)[1], { event: 'screen_mark', id: 'beta-1', phase: 'target', step: 2, tool: 'left_click', points: [[900, 500]] });
  for (const odd of [{}, { pointerPreview: 'true' }, null]) {
    const off = part(odd);
    off.p._onScreen({ phase: 'target', ...TARGET });
    assert.equal(marksOf(off.events)[0].status, undefined, JSON.stringify(odd));
  }
  const broken = part();
  broken.p._read = () => { throw new Error('unreadable'); };
  broken.p._onScreen({ phase: 'target', ...TARGET });
  assert.equal(marksOf(broken.events)[0].preview, undefined);
});

test('the payload gets screen.pointer_preview only with the switch on and screen hands on', () => {
  const { p } = part();
  assert.deepEqual(p._pointerPreviewPayload({ screen: { aim: 'claude' } }, { pointerPreview: false }), { screen: { aim: 'claude' } });
  assert.deepEqual(p._pointerPreviewPayload({ screen: { aim: 'off' } }, { pointerPreview: true }), { screen: { aim: 'off' } });
  assert.deepEqual(p._pointerPreviewPayload({}, { pointerPreview: true }), {});
  assert.deepEqual(p._pointerPreviewPayload({ screen: { aim: 'claude' } }, { pointerPreview: 'yes' }), { screen: { aim: 'claude' } });
  assert.deepEqual(p._pointerPreviewPayload({ screen: { aim: 'claude' } }, { pointerPreview: true }), { screen: { aim: 'claude', pointer_preview: true } });
});

const CHARACTER = { id: 'jarvis', name: 'Jarvis', gender: 'male', prompt: 'You are Jarvis.' };

test('the switch is off by default, saved only as a boolean, and reaches the engine', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-preview-'));
  try {
    const mgr = new VoiceBetaManager({ userDataDir: dir, getAppGeminiKey: () => 'g-test' });
    mgr._sendToWindow = () => {};
    assert.equal(mgr.getConfig().pointerPreview, false);
    assert.deepEqual(mgr.saveConfig({ pointerPreview: 'on' }), { ok: false, code: 'bad_pointerPreview' });
    mgr.saveConfig({ mode: 'custom', provider: 'anthropic', keys: { anthropic: 'sk-test' } });
    assert.equal(mgr._enginePayload(mgr._read(), CHARACTER).screen.pointer_preview, undefined);
    const saved = mgr.saveConfig({ pointerPreview: true });
    assert.equal(saved.ok, true);
    assert.equal(saved.pointerPreview, true);
    const on = mgr._enginePayload(mgr._read(), CHARACTER);
    assert.equal(on.screen.pointer_preview, on.screen.aim !== 'off' ? true : undefined);
    assert.equal(on.screen.draw, undefined, 'the other screen switches are untouched');
    assert.equal(mgr.saveConfig({ pointerPreview: false }).pointerPreview, false);
    mgr.saveConfig({ pointerPreview: true, lite: true });
    assert.deepEqual(mgr._enginePayload(mgr._read(), CHARACTER).screen, { aim: 'off' }, 'no screen hands, no preview');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a risky-click refusal keeps its name (risky) for the overlay and the step view', () => {
  // screen.py `_risky_no`, sent only with the preview on: check 'risky', ok false, reason 'not approved'.
  const mark = cleanScreenMark('check', { step: 3, tool: 'left_click', check: 'risky', ok: false, reason: 'not approved' });
  assert.deepEqual(mark, { phase: 'check', step: 3, tool: 'left_click', check: 'risky', ok: false, reason: 'not approved' });
  // The HUD draws the refusal at the target, named as the risky-click question.
  const events = [{ event: 'screen_mark', ...cleanScreenMark('target', { ...TARGET, step: 3 }) }, { event: 'screen_mark', ...mark }];
  const hud = marksForHud(events.reduce((m, ev, i) => reduceMarks(m, ev, 1000 + i), emptyMarks()));
  assert.equal(hud.target, null);
  assert.deepEqual({ check: hud.refused.check, reason: hud.refused.reason, x: hud.refused.x, y: hud.refused.y }, { check: 'risky', reason: 'not approved', x: 900, y: 500 });
});
