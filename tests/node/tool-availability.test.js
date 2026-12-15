'use strict';
// Plan S6: only tools that can work are offered; the list is fixed when a conversation starts.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { unavailableTools, MAIL_TOOLS, CALENDAR_TOOLS, HOME_TOOLS } = require('../../electron/services/tool-availability');
const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');

const mail = (connected, ics = 0) => ({ status: () => ({ providers: [{ id: 'google', connected }], icsCalendars: ics }) });
const home = (configured) => ({ status: () => ({ configured }) });

test('nothing connected: mail, calendar and home tools are left out', () => {
  const out = unavailableTools({ mail: mail(false), home: home(false) });
  for (const name of [...MAIL_TOOLS, ...CALENDAR_TOOLS, ...HOME_TOOLS]) assert.ok(out.has(name), name);
});

test('a calendar file keeps the calendar readers; an account keeps everything', () => {
  let out = unavailableTools({ mail: mail(false, 1), home: home(true) });
  assert.ok(out.has('send_mail'));
  assert.ok(!out.has('read_calendar'));
  assert.ok(!out.has('home_state'));
  out = unavailableTools({ mail: mail(true), home: home(true) });
  assert.equal(out.size, 0);
});

test('a service that cannot say leaves its tools offered', () => {
  assert.equal(unavailableTools({ mail: { status: () => { throw new Error('x'); } }, home: {} }).size, 0);
  assert.equal(unavailableTools({}).size, 0);
});

test('the manager drops the unavailable tools from the conversation', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-avail-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const mgr = new VoiceBetaManager({ userDataDir: dir, getAppGeminiKey: () => 'g-test' });
  mgr.setToolAvailability(() => new Set(['send_mail']));
  const tool = (name) => ({ name, description: `the ${name} tool`, parameters: {} });
  const out = mgr._agentPayload({ tools: [tool('send_mail'), tool('web_search')] });
  assert.deepEqual(out.tools.map((x) => x.name), ['web_search']);
  mgr.setToolAvailability(() => { throw new Error('boom'); });
  assert.equal(mgr._agentPayload({ tools: [tool('send_mail')] }).tools.length, 1);
});
