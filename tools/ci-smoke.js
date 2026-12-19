'use strict';
/**
 * Electron smoke run for CI: starts the development build once in a throwaway profile, waits for the
 * page and the smoke harness's closing screenshot (electron/main.js, AXE_SMOKE), and fails on a
 * start error, a crashed page or a hang. On Linux CI it runs under xvfb-run (no real screen).
 *
 *   xvfb-run -a node tools/ci-smoke.js          (CI only)
 *
 * It refuses to run outside CI (CI=true) unless --allow-local is given: a smoke run starts the real
 * app, which may reach the microphone and the network, and on a person's PC that is their call.
 * The profile is always jarvis-ci-smoke (never the real "jarvis" profile), and onboarding and the
 * sign-in screen are skipped the way the smoke harness allows. No key, account or provider is used.
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PROFILE = 'jarvis-ci-smoke';
const RUN_MS = 20000; // first value: the harness quits after this; enough for the page on a hosted runner
const HARD_LIMIT_MS = 120000; // first value: a run still alive after this is a hang

const REQUIRED = [/\[Main\] Renderer loaded:/, /\[Smoke\] screenshot (?!failed)\S+\.png/];
const FATAL = [/\[Smoke\] screenshot failed/, /\[Main\] start failed/, /\[Main\] Renderer gone:/, /\[Main\] Renderer load failed/];

/** What a finished run's output says: { ok, missing: [...], fatal: [...], screenshot } */
function judge(output, code) {
  const missing = REQUIRED.filter((r) => !r.test(output)).map(String);
  const fatal = FATAL.filter((r) => r.test(output)).map(String);
  const shot = (output.match(/\[Smoke\] screenshot (\S+\.png)/) || [])[1] || null;
  return { ok: code === 0 && !missing.length && !fatal.length, code, missing, fatal, screenshot: shot };
}

function allowed(env = process.env, argv = process.argv) {
  return env.CI === 'true' || argv.includes('--allow-local');
}

function main() {
  if (!allowed()) {
    console.error('ci-smoke: CI only (CI=true). It starts the real app; on a PC use the smoke harness by hand (docs/TESTING_STRATEGY.md).');
    process.exit(2);
  }
  if (!fs.existsSync(path.join(ROOT, 'dist', 'next', 'index.html'))) { console.error('ci-smoke: run pnpm ui:build first'); process.exit(2); }
  const electron = require('electron');
  const env = {
    ...process.env,
    AXE_SMOKE: '1',
    AXE_PROFILE: PROFILE,
    AXE_SMOKE_SKIP_ONBOARDING: '1',
    AXE_SMOKE_MS: String(RUN_MS),
  };
  delete env.ELECTRON_RUN_AS_NODE;
  let out = '';
  const child = spawn(electron, ['.'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const take = (b) => { const s = b.toString(); out += s; process.stdout.write(s); };
  child.stdout.on('data', take);
  child.stderr.on('data', take);
  const timer = setTimeout(() => { out += '\n[ci-smoke] hang: killed\n'; child.kill('SIGKILL'); }, HARD_LIMIT_MS);
  child.on('close', (code) => {
    clearTimeout(timer);
    const r = judge(out, code);
    if (r.screenshot && fs.existsSync(r.screenshot)) {
      const dest = path.join(ROOT, 'release', 'ci-smoke');
      fs.mkdirSync(dest, { recursive: true });
      fs.copyFileSync(r.screenshot, path.join(dest, 'smoke.png'));
    }
    console.log(`\n[ci-smoke] exit ${code}; missing ${JSON.stringify(r.missing)}; fatal ${JSON.stringify(r.fatal)}`);
    process.exit(r.ok ? 0 : 1);
  });
}

if (require.main === module) main();

module.exports = { judge, allowed, PROFILE };
