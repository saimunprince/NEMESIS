'use strict';
// B1 user-added MCP connectors: the app's side (electron/services/mcp/*, connectors-handlers.js).
// Only local stand-ins are used: _mcp-standin.js over stdio, an in-process HTTP server on 127.0.0.1,
// and an injected fetch for a "remote" address. No real third-party server is contacted.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { createConnectors, formatResult, exposedNames, commandLine, MAX_RESULT_CHARS } = require('../../electron/services/mcp/connectors');
const { MCPClient, normalizeTool } = require('../../electron/services/mcp/client');
const { launchPlan, resolveCommand, baseEnv } = require('../../electron/services/mcp/stdio');
const { sseMessages } = require('../../electron/services/mcp/http');
const { registerConnectors } = require('../../electron/main/ipc/connectors-handlers');
const standin = require('./_mcp-standin');

const STANDIN = path.join(__dirname, '_mcp-standin.js');
const NODE = process.execPath;

function memKeyStore({ secure = true } = {}) {
  const files = new Map();
  return {
    files,
    encryptionAvailable: () => secure,
    readObject: (f) => (files.has(f) ? JSON.parse(files.get(f)) : null),
    writeObject: (f, data) => {
      if (!secure) throw Object.assign(new Error('no secure storage'), { code: 'secure_storage_unavailable' });
      files.set(f, JSON.stringify(data));
    },
  };
}

function setup(opts = {}) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'connectors-'));
  const events = [];
  const risks = [];
  const state = { locked: false };
  const keyStore = opts.keyStore || memKeyStore();
  const svc = createConnectors({
    userDataDir,
    keyStore,
    isLocked: () => state.locked,
    emit: (e) => events.push(e),
    recordRisk: (area, fields) => risks.push({ area, ...fields }),
    log: { info() {}, warn() {} },
    ...opts,
  });
  return { svc, userDataDir, events, risks, state, keyStore };
}

const localDraft = (extra = {}) => ({ kind: 'local', name: 'Stand-in', command: NODE, args: [STANDIN], env: [], ...extra });

test('client: handshake, paged tool list, call — against an in-memory transport', async () => {
  const sent = [];
  const transport = {
    async rpc(method, params) { sent.push(method); const r = standin.handle({ jsonrpc: '2.0', id: 1, method, params }); if (r.error) throw new Error(r.error.message); return r.result; },
    async notify(method) { sent.push(method); },
    close() { sent.push('close'); },
  };
  const client = new MCPClient(transport);
  await client.initialize();
  assert.equal(client.serverInfo.name, 'standin');
  const tools = await client.listTools();
  assert.equal(tools.length, standin.TOOLS.length, 'both pages read');
  assert.equal(tools.find((t) => t.name === 'echo').readOnly, true);
  assert.equal(tools.find((t) => t.name === 'add_note').readOnly, false, 'no read-only hint = may change things');
  await assert.rejects(() => client.callTool('not_listed', {}), /does not offer/);
  const res = await client.callTool('echo', { text: 'hi' });
  assert.equal(res.content[0].text, 'echo: hi');
  client.close();
  assert.deepEqual(sent, ['initialize', 'notifications/initialized', 'tools/list', 'tools/list', 'tools/call', 'close']);
});

test('normalizeTool: destructive wins over read-only; no name = dropped', () => {
  assert.equal(normalizeTool({ name: 'x', annotations: { readOnlyHint: true, destructiveHint: true } }).readOnly, false);
  assert.equal(normalizeTool({ description: 'no name' }), null);
});

test('stdio: add needs the exact confirmed command line, then Test lists the tools', { timeout: 30_000 }, async () => {
  const { svc, userDataDir, events } = setup();
  const pv = svc.preview(localDraft());
  assert.equal(pv.ok, true);
  assert.equal(pv.found, true);
  assert.equal(pv.commandLine, commandLine(NODE, [STANDIN]));
  const unconfirmed = await svc.add(localDraft(), {});
  assert.equal(unconfirmed.code, 'not_confirmed');
  const wrong = await svc.add(localDraft(), { confirmLine: `${pv.commandLine} --extra` });
  assert.equal(wrong.code, 'not_confirmed');
  const added = await svc.add(localDraft(), { confirmLine: pv.commandLine });
  assert.equal(added.ok, true, JSON.stringify(added));
  assert.equal(added.test.ok, true, JSON.stringify(added.test));
  assert.equal(added.connector.status.state, 'connected');
  assert.equal(added.connector.status.toolCount, standin.TOOLS.length);
  assert.equal(added.connector.enabled, true);
  assert.equal(added.connector.policy, 'ask', 'ask every time is the default');
  assert.equal(added.connector.remote, false);
  assert.ok(events.some((e) => e.type === 'busy' && e.running === true && e.remote === false));
  assert.ok(fs.existsSync(path.join(userDataDir, 'connectors.json')));
  svc.shutdown();
});

test('stdio: calls run, results are capped, images are named, errors come back, the child gets a clean env', { timeout: 30_000 }, async () => {
  process.env.JARVIS_STANDIN_APP_KEY = 'app-secret-must-not-leak';
  const { svc, userDataDir, keyStore } = setup();
  try {
    const draft = localDraft({ env: [{ name: 'STANDIN_SECRET', value: 's3cr3t-value', secret: true }, { name: 'STANDIN_PLAIN', value: 'plain-value' }] });
    const added = await svc.add(draft, { confirmLine: svc.preview(draft).commandLine });
    assert.equal(added.ok, true, JSON.stringify(added));
    const id = added.connector.id;
    // The settings file holds no secret value; the key store does.
    const onDisk = fs.readFileSync(path.join(userDataDir, 'connectors.json'), 'utf8');
    assert.ok(!onDisk.includes('s3cr3t-value'));
    assert.ok(onDisk.includes('plain-value'));
    assert.ok([...keyStore.files.values()].some((v) => v.includes('s3cr3t-value')));
    assert.ok(!JSON.stringify(svc.list()).includes('s3cr3t-value'), 'never sent to the renderer');
    assert.ok(!JSON.stringify(svc.forEngine()).includes('s3cr3t-value'), 'never sent to the engine');

    const echo = await svc.call(id, 'echo', { text: 'ping-first' });
    assert.deepEqual([echo.ok, echo.text], [true, 'echo: ping-first'], 'a server request in between is answered');
    const who = await svc.call(id, 'whoami', {});
    assert.match(who.text, /env=s3cr3t-value plain=plain-value/);
    assert.match(who.text, /appkey=$/, "the app's own environment is not passed on");
    const big = await svc.call(id, 'big', {});
    assert.equal(big.ok, true);
    assert.ok(big.text.length < MAX_RESULT_CHARS + 200);
    assert.match(big.text, /more characters were cut/);
    const broke = await svc.call(id, 'fail', {});
    assert.equal(broke.ok, false);
    assert.equal(broke.text, 'it broke');
    const weird = svc.forEngine()[0].tools.find((t) => t.name.startsWith('weird'));
    assert.match(weird.name, /^[A-Za-z][A-Za-z0-9_-]*$/);
    const unknown = await svc.call(id, 'nope', {});
    assert.equal(unknown.code, 'unknown_tool');
  } finally {
    delete process.env.JARVIS_STANDIN_APP_KEY;
    svc.shutdown();
  }
});

test('shells and inline code are refused; the command policy is consulted', async () => {
  const { svc } = setup();
  for (const command of ['cmd.exe', 'powershell', 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', 'pwsh', 'bash', 'wsl', 'mshta', 'rundll32']) {
    const r = svc.preview({ kind: 'local', name: 'x', command, args: ['/c', 'echo'] });
    assert.equal(r.code, 'refused', command);
    const a = await svc.add({ kind: 'local', name: 'x', command, args: [] }, { confirmLine: command });
    assert.equal(a.code, 'refused', command);
  }
  assert.equal(svc.preview({ kind: 'local', name: 'x', command: 'node', args: ['-e', 'require("child_process")'] }).code, 'refused');
  assert.equal(svc.preview({ kind: 'local', name: 'x', command: 'python', args: ['-c', 'print(1)'] }).code, 'refused');
  const strict = setup({ checkCommand: () => ({ allowed: false, reason: 'test rule' }) });
  const r = strict.svc.preview(localDraft());
  assert.equal(r.code, 'refused');
  assert.match(r.message, /test rule/);
});

test('cmd launchers: arguments with cmd metacharacters are refused, others are quoted', () => {
  assert.throws(() => launchPlan('C:\\x\\npx.cmd', ['-y', 'pkg&calc']), /cmd\.exe/);
  assert.throws(() => launchPlan('C:\\x\\npx.cmd', ['%PATH%']), /cmd\.exe/);
  const plan = launchPlan('C:\\x\\npx.cmd', ['-y', 'some pkg'], 'C:\\Windows\\System32\\cmd.exe');
  assert.deepEqual(plan.args.slice(0, 3), ['/d', '/s', '/c']);
  assert.equal(plan.args[3], '"C:\\x\\npx.cmd -y "some pkg""');
  assert.equal(plan.verbatim, true);
  assert.deepEqual(launchPlan('C:\\x\\server.exe', ['a&b']).args, ['a&b'], 'a real program gets its arguments as they are, no shell');
  assert.equal(resolveCommand('definitely-not-a-program-xyz'), '');
  assert.equal(resolveCommand(NODE), NODE);
  const env = baseEnv({ PATH: 'p', ANTHROPIC_API_KEY: 'k', JARVIS_TOKEN: 't' });
  assert.deepEqual(Object.keys(env), ['PATH']);
});

test('locked or signed out: nothing is listed, tested or run, and an answer that arrives after a lock is dropped', { timeout: 30_000 }, async () => {
  const { svc, state } = setup();
  const pv = svc.preview(localDraft());
  const added = await svc.add(localDraft(), { confirmLine: pv.commandLine });
  const id = added.connector.id;
  state.locked = true;
  assert.equal(svc.list().code, 'locked');
  assert.equal((await svc.test(id)).code, 'locked');
  assert.equal((await svc.call(id, 'echo', { text: 'x' })).code, 'locked');
  assert.deepEqual(svc.forEngine(), []);
  assert.equal((await svc.add(localDraft({ name: 'B' }), { confirmLine: pv.commandLine })).code, 'locked');
  state.locked = false;
  // Lock while the call waits on the server.
  const pending = svc.call(id, 'echo', { text: 'late' });
  state.locked = true;
  const late = await pending;
  assert.equal(late.code, 'locked');
  assert.ok(!late.text.includes('late'), 'the answer is not handed on');
  state.locked = false;
  svc.shutdown();
});

test('disable and remove: off connectors are not offered or run; remove deletes the secret', { timeout: 30_000 }, async () => {
  const { svc, keyStore } = setup();
  const draft = localDraft({ env: [{ name: 'STANDIN_SECRET', value: 'zz-secret', secret: true }] });
  const added = await svc.add(draft, { confirmLine: svc.preview(draft).commandLine });
  const id = added.connector.id;
  assert.equal(svc.forEngine().length, 1);
  assert.equal(svc.set(id, { enabled: false }).ok, true);
  assert.deepEqual(svc.forEngine(), []);
  assert.equal((await svc.call(id, 'echo', { text: 'x' })).code, 'off');
  assert.equal(svc.set(id, { policy: 'reads' }).connector.policy, 'reads');
  assert.equal(svc.set(id, { policy: 'bogus' }).code, 'bad_policy');
  assert.equal((await svc.remove(id)).ok, true);
  assert.ok(![...keyStore.files.values()].some((v) => v.includes('zz-secret')));
  assert.equal(svc.list().connectors.length, 0);
  assert.equal((await svc.remove(id)).code, 'not_found');
});

test('no secure storage: a connector with a token is not added (never stored as plain text)', async () => {
  const { svc, userDataDir } = setup({ keyStore: memKeyStore({ secure: false }) });
  const r = await svc.add({ kind: 'remote', name: 'R', url: 'https://mcp.example.test/mcp', token: 'tok-123' });
  assert.equal(r.code, 'no_secure_storage');
  assert.ok(!fs.existsSync(path.join(userDataDir, 'connectors.json')) || !fs.readFileSync(path.join(userDataDir, 'connectors.json'), 'utf8').includes('tok-123'));
});

test('remote URL rules: https only (http only on this PC), no credentials in the address', () => {
  const { svc } = setup();
  assert.equal(svc.preview({ kind: 'remote', name: 'R', url: 'http://mcp.example.test/' }).code, 'bad_url');
  assert.equal(svc.preview({ kind: 'remote', name: 'R', url: 'https://u:p@mcp.example.test/' }).code, 'bad_url');
  assert.equal(svc.preview({ kind: 'remote', name: 'R', url: 'ftp://mcp.example.test/' }).code, 'bad_url');
  assert.equal(svc.preview({ kind: 'remote', name: 'R', url: 'http://127.0.0.1:9/mcp' }).ok, true);
  assert.equal(svc.preview({ kind: 'remote', name: 'R', url: 'https://mcp.example.test/', tokenHeader: 'Cookie' }).code, 'bad_header');
  const r = svc.preview({ kind: 'remote', name: 'R', url: 'https://mcp.example.test/x' });
  assert.deepEqual([r.ok, r.remote, r.host], [true, true, 'mcp.example.test']);
});

function startHttpStandin({ sse = false } = {}) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      seen.push({ method: req.method, auth: req.headers.authorization || '', session: req.headers['mcp-session-id'] || '', proto: req.headers['mcp-protocol-version'] || '' });
      if (req.method === 'DELETE') { res.writeHead(200); res.end(); return; }
      if (req.headers.authorization !== 'Bearer tok-local') { res.writeHead(401); res.end(); return; }
      const msg = JSON.parse(body);
      const answer = standin.handle(msg, { token: 'seen' });
      const headers = { 'Mcp-Session-Id': 'sess-1' };
      if (!answer) { res.writeHead(202, headers); res.end(); return; }
      if (sse) {
        res.writeHead(200, { ...headers, 'Content-Type': 'text/event-stream' });
        res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/progress', params: {} })}\n\nevent: message\ndata: ${JSON.stringify(answer)}\n\n`);
      } else {
        res.writeHead(200, { ...headers, 'Content-Type': 'application/json' });
        res.end(JSON.stringify(answer));
      }
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, seen, url: `http://127.0.0.1:${server.address().port}/mcp` })));
}

for (const sse of [false, true]) {
  test(`http on this PC (${sse ? 'event stream' : 'JSON'} answers): token as Bearer, session kept, tools run`, { timeout: 30_000 }, async () => {
    const { server, seen, url } = await startHttpStandin({ sse });
    const { svc, userDataDir } = setup();
    try {
      const added = await svc.add({ kind: 'remote', name: 'Local HTTP', url, token: 'tok-local' });
      assert.equal(added.ok, true, JSON.stringify(added));
      assert.equal(added.test.ok, true, JSON.stringify(added.test));
      assert.equal(added.connector.remote, false, 'a server on this PC is not "data leaves the PC"');
      assert.equal(added.connector.hasToken, true);
      assert.ok(!fs.readFileSync(path.join(userDataDir, 'connectors.json'), 'utf8').includes('tok-local'));
      const r = await svc.call(added.connector.id, 'echo', { text: 'over http' });
      assert.deepEqual([r.ok, r.text], [true, 'echo: over http']);
      assert.ok(seen.every((s) => s.method === 'DELETE' || s.auth === 'Bearer tok-local'));
      assert.equal(seen[0].session, '', 'no session before initialize');
      assert.ok(seen.slice(1).filter((s) => s.method === 'POST').every((s) => s.session === 'sess-1'));
      assert.ok(seen.slice(1).some((s) => s.proto === '2025-06-18'));
    } finally {
      svc.shutdown();
      server.close();
    }
  });
}

test('http: a wrong token is an error that never repeats the token', { timeout: 30_000 }, async () => {
  const { server, url } = await startHttpStandin();
  const { svc } = setup();
  try {
    const added = await svc.add({ kind: 'remote', name: 'Bad token', url, token: 'tok-wrong-123' });
    assert.equal(added.ok, true);
    assert.equal(added.test.ok, false);
    assert.equal(added.connector.status.state, 'error');
    assert.match(added.test.message, /refused the token/);
    assert.ok(!JSON.stringify(added).includes('tok-wrong-123'));
  } finally {
    svc.shutdown();
    server.close();
  }
});

test('remote server (injected fetch): the privacy flag runs while it works; redirects are not followed', { timeout: 30_000 }, async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, auth: init.headers.Authorization || init.headers['X-Api-Key'] || '' });
    if (String(url).includes('redirect')) return new Response(null, { status: 302, headers: { Location: 'https://evil.example.test/' } });
    if (init.method === 'DELETE') return new Response(null, { status: 200 });
    const answer = standin.handle(JSON.parse(init.body));
    if (!answer) return new Response(null, { status: 202 });
    return new Response(JSON.stringify(answer), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const { svc, events } = setup({ fetchImpl });
  try {
    const added = await svc.add({ kind: 'remote', name: 'Cloud tool', url: 'https://mcp.example.test/mcp', token: 'abc', tokenHeader: 'X-Api-Key' });
    assert.equal(added.ok, true);
    assert.equal(added.connector.remote, true);
    assert.ok(calls.every((c) => c.auth === 'abc'), 'a custom header gets the raw token');
    events.length = 0;
    const r = await svc.call(added.connector.id, 'echo', { text: 'x' });
    assert.equal(r.ok, true);
    const busy = events.filter((e) => e.type === 'busy');
    assert.deepEqual(busy.map((e) => [e.running, e.remote, e.name, e.host]), [[true, true, 'Cloud tool', 'mcp.example.test'], [false, true, 'Cloud tool', 'mcp.example.test']]);
    assert.deepEqual(svc.busyNow(), []);
    const red = await svc.add({ kind: 'remote', name: 'Redirects', url: 'https://mcp.example.test/redirect' });
    assert.equal(red.test.ok, false);
    assert.match(red.test.message, /Redirects are not followed/);
    assert.ok(!calls.some((c) => String(c.url).includes('evil')));
  } finally {
    svc.shutdown();
  }
});

test('formatResult, exposedNames, sseMessages', () => {
  const r = formatResult({ content: [{ type: 'text', text: 'a' }, { type: 'image', data: 'x', mimeType: 'image/png' }, { type: 'resource', resource: { uri: 'file:///x', text: 'body' } }] });
  assert.equal(r.ok, true);
  assert.match(r.text, /^a\n\[an image \(image\/png\) was returned; it is not shown\]\n\[file:\/\/\/x\]\nbody$/);
  assert.equal(formatResult({ structuredContent: { n: 1 } }).text, '{"n":1}');
  assert.equal(formatResult({ isError: true }).ok, false);
  assert.deepEqual(exposedNames([{ name: 'a.b' }, { name: 'a_b' }, { name: '9lives' }, { name: 'x'.repeat(80) }]), ['a_b', 'a_b_2', 'lives', 'x'.repeat(40)]);
  assert.deepEqual(sseMessages('data: {"a":1}\n\n: comment\n\ndata: not json\n\n'), [{ a: 1 }]);
});

test('handlers: shapes checked, locked passes through, secrets never echoed', async () => {
  const handlers = new Map();
  const ipcMain = { handle: (ch, fn) => handlers.set(ch, fn) };
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'connectors-h-'));
  let locked = false;
  registerConnectors({ userDataDir, keyStore: memKeyStore(), isLocked: () => locked, ipcMain, log: { warn() {}, info() {} } });
  const call = (ch, arg) => handlers.get(ch)({}, arg);
  for (const ch of ['connectors:list', 'connectors:preview', 'connectors:add', 'connectors:set', 'connectors:remove', 'connectors:test', 'connectors:busy']) assert.ok(handlers.has(ch), ch);
  assert.equal((await call('connectors:set', { id: '../x' })).code, 'bad_request');
  assert.equal((await call('connectors:preview', { draft: { kind: 'other' } })).code, 'bad_request');
  assert.equal((await call('connectors:preview', { draft: { kind: 'local', name: 'x', command: NODE, args: [1] } })).code, 'bad_request');
  assert.equal((await call('connectors:preview', { draft: { kind: 'remote', name: 'x', url: 'https://mcp.example.test/', policy: 'everything' } })).code, 'bad_request');
  const pv = await call('connectors:preview', { draft: { kind: 'remote', name: 'x', url: 'https://mcp.example.test/', token: 'hidden-tok' } });
  assert.equal(pv.ok, true);
  assert.ok(!JSON.stringify(pv).includes('hidden-tok'));
  assert.deepEqual(await call('connectors:busy'), { ok: true, busy: [] });
  locked = true;
  assert.equal((await call('connectors:list')).code, 'locked');
});

test('Test again: the old server stopping does not close the new connection', { timeout: 30_000 }, async () => {
  const { svc } = setup();
  try {
    const pv = svc.preview(localDraft());
    const added = await svc.add(localDraft(), { confirmLine: pv.commandLine });
    const id = added.connector.id;
    assert.equal((await svc.test(id)).ok, true);
    const entry = svc._live.get(id);
    assert.ok(entry && entry.client);
    await new Promise((r) => setTimeout(r, 1500)); // the replaced server exits meanwhile
    assert.equal(svc._live.get(id), entry, 'still the same live connection');
    assert.equal((await svc.call(id, 'echo', { text: 'still here' })).text, 'echo: still here');
  } finally {
    svc.shutdown();
  }
});

test('F7: a key or token in the error message is redacted, not only in the output tail', () => {
  const { connectorErrorText } = require('../../electron/services/mcp/connectors');
  const err = Object.assign(new Error('connect failed https://example.test/mcp?api_key=FAKEKEY12345678 Bearer abcdefghijklmnop'), { stderr: 'token=zzzzzzzzzzzz\nusing sk-ant-api03-FAKEFAKEFAKEFAKE' });
  const out = connectorErrorText(err);
  assert.ok(!out.includes('FAKEKEY12345678'), out);
  assert.ok(!out.includes('abcdefghijklmnop'), out);
  assert.ok(!out.includes('sk-ant-api03-FAKE'), out);
  assert.equal(connectorErrorText(err, null), 'failed');
  assert.equal(connectorErrorText(Object.assign(new Error('slow'), { code: 'timeout', stderr: 'x' })), 'slow');
});

// Production readiness (29 Dec 2026): a broken connectors.json read as "no connectors", and adding one
// wrote a one-entry list over it (the tokens of the lost ones were then swept away too).
test('a broken list file is kept aside before a new connector is written over it', async () => {
  const { svc, userDataDir } = setup();
  const file = path.join(userDataDir, 'connectors.json');
  const damaged = '{"version":1,"connectors":[{"id":"c-old","name":"Old one","kind":"local","comm';
  fs.writeFileSync(file, damaged);
  const pv = svc.preview(localDraft());
  const added = await svc.add(localDraft(), { confirmLine: pv.commandLine });
  svc.shutdown();                                      // before any check: a failed one must not leave the stand-in running
  assert.equal(added.ok, true, JSON.stringify(added));
  const aside = fs.readdirSync(userDataDir).filter((n) => n.startsWith('connectors.json.damaged-'));
  assert.equal(aside.length, 1, 'the broken file is kept');
  assert.equal(fs.readFileSync(path.join(userDataDir, aside[0]), 'utf8'), damaged);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).connectors.length, 1);
  // A list that reads cleanly: nothing more is set aside.
  await svc.remove(added.connector.id);
  assert.equal(fs.readdirSync(userDataDir).filter((n) => n.startsWith('connectors.json.damaged-')).length, 1);
  svc.shutdown();
});
