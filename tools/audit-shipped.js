'use strict';
/**
 * npm vulnerability gate for what ships. `pnpm audit --prod` skips every devDependency, and some of
 * those ship: the Electron runtime (in every installer) and the packages Vite bundles into dist/next
 * (react, three, ...). So this runs the full audit and sorts each finding by the node SBOM
 * (docs/sbom/node.cdx.json, tools/sbom.js): scope "required" = shipped.
 *
 *   node tools/audit-shipped.js                     runs `pnpm audit --json` (needs the network)
 *   node tools/audit-shipped.js --from <audit.json> reads a saved `pnpm audit --json` report
 *   --level <low|moderate|high|critical>            lowest severity that fails (default high, as the
 *                                                   CI step it replaces: `pnpm audit --prod --audit-level high`)
 *
 * Exit 0: no shipped finding at or above the level (lower shipped findings and build-tool findings
 * are printed). Exit 1: at least one. Exit 2: no usable report (network error, pnpm failure): the
 * gate never passes on a missing answer. Development tool only (tools/ is not in the installer).
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const RANK = { info: 0, low: 1, moderate: 2, high: 3, critical: 4 };

/** Findings of a pnpm/npm-v6 style audit report: [{ id, name, version, severity, paths }]. */
function findings(report) {
  if (!report || typeof report.advisories !== 'object' || report.advisories === null) throw new Error('not an audit report (no "advisories")');
  const out = [];
  for (const a of Object.values(report.advisories)) {
    for (const f of a.findings || []) {
      out.push({ id: a.github_advisory_id || String(a.id), name: a.module_name, version: f.version, severity: a.severity, paths: f.paths || [], fixed: a.patched_versions || '' });
    }
  }
  return out;
}

/** Sorts findings into shipped / build-only by the SBOM; fail = shipped at or above `level`. */
function classify(list, shipped, level = 'high') {
  if (!(level in RANK)) throw new Error(`unknown level ${level}`);
  const ship = list.filter((f) => shipped.has(`${f.name}@${f.version}`));
  const build = list.filter((f) => !shipped.has(`${f.name}@${f.version}`));
  const fail = ship.filter((f) => (RANK[f.severity] ?? RANK.critical) >= RANK[level]);
  return { shipped: ship, build, fail };
}

function runAudit() {
  const r = spawnSync('pnpm', ['audit', '--json'], { cwd: ROOT, encoding: 'utf8', shell: process.platform === 'win32', maxBuffer: 64 * 1024 * 1024 });
  try { return JSON.parse(r.stdout); } catch { throw new Error(`pnpm audit gave no JSON (exit ${r.status}): ${String(r.stderr || r.stdout).slice(0, 400)}`); }
}

function arg(name) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : null;
}

if (require.main === module) {
  const level = arg('--level') || 'high';
  let report;
  try {
    report = arg('--from') ? JSON.parse(fs.readFileSync(arg('--from'), 'utf8')) : runAudit();
    findings(report);
  } catch (e) {
    console.error(`audit-shipped: ${e.message}`);
    process.exit(2);
  }
  const { npmScopes } = require('./sbom.js');
  const { shipped } = npmScopes();
  const r = classify(findings(report), shipped, level);
  const line = (f) => `  ${f.severity.padEnd(8)} ${f.name}@${f.version} ${f.id}${f.fixed ? ` (fixed ${f.fixed})` : ''}  ${f.paths[0] || ''}`;
  console.log(`pnpm audit: ${findings(report).length} findings; shipped (SBOM scope required, ${shipped.size} packages): ${r.shipped.length}; build and test tools only: ${r.build.length}`);
  if (r.shipped.length) { console.log('Shipped:'); r.shipped.forEach((f) => console.log(line(f))); }
  if (r.build.length) { console.log('Build and test tools (not shipped):'); r.build.forEach((f) => console.log(line(f))); }
  console.log(r.fail.length ? `FAIL: ${r.fail.length} shipped finding(s) at ${level} or above` : `no shipped finding at ${level} or above`);
  process.exit(r.fail.length ? 1 : 0);
}

module.exports = { findings, classify, RANK };
