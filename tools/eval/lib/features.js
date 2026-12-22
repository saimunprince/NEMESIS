'use strict';
/**
 * Features a case may need ("needs" in a case file). A case whose feature is not in this build is
 * reported BLOCKED, never run and never passed.
 */
const fs = require('fs');
const path = require('path');

const { CATALOGUE_FILE } = require('./cases');

const ENGINE = ['jarvis-voice', 'jarvis_voice'];

/** Every Python file of the engine at `root`, as [relative name, text]. */
function engineSources(root) {
  const out = [];
  const walk = (dir) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) { if (entry.name !== '__pycache__') walk(file); } else if (entry.name.endsWith('.py')) {
        try { out.push([path.relative(root, file).split(path.sep).join('/'), fs.readFileSync(file, 'utf8')]); } catch { /* unreadable: as if not there */ }
      }
    }
  };
  walk(path.join(root, ...ENGINE));
  return out;
}

/** The stand-in engine tools that belong to a feature (tools/eval/standins.json: "needs"). */
function toolsOf(feature, catalogueFile = CATALOGUE_FILE) {
  const raw = JSON.parse(fs.readFileSync(catalogueFile, 'utf8'));
  return (raw.engine || []).filter((spec) => spec.needs === feature).map((spec) => spec.name);
}

/**
 * Does the engine at `root` register a tool under this full name ("mcp__<server>__<tool>")?
 * Read from the engine's source, where a tool is made with `tool("<tool>", ...)` or named in full.
 */
function engineHasTool(sources, name) {
  const short = name.split('__').slice(2).join('__').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const made = new RegExp(`\\btool\\(\\s*(?:name\\s*=\\s*)?["']${short}["']`);
  return sources.some(([, text]) => made.test(text) || text.includes(`"${name}"`) || text.includes(`'${name}'`));
}

const FEATURES = {
  // docs/SELF_AWARENESS_PLAN.md section 3: "The engine side is one module, jarvis_voice/self_state.py."
  // The module alone is not enough: the cases call stand-in tools whose names were taken from the
  // plan before the engine was built. Until the engine itself registers tools under those names,
  // a PASS or FAIL would be about tools the product may not have, so the cases stay BLOCKED.
  'self-awareness': {
    reason: (root, catalogueFile) => {
      if (!fs.existsSync(path.join(root, ...ENGINE, 'self_state.py'))) {
        return 'feature not present: the self-awareness engine is not in this build (jarvis-voice/jarvis_voice/self_state.py)';
      }
      const sources = engineSources(root);
      const missing = toolsOf('self-awareness', catalogueFile).filter((name) => !engineHasTool(sources, name));
      if (missing.length) {
        return `feature not present: the engine has no tool named ${missing.join(', ')}; the stand-in names come from the plan and must be made to match the engine's (tools/eval/standins.json)`;
      }
      return '';
    },
  },
};

const FEATURE_NAMES = Object.keys(FEATURES);

/**
 * "" when every feature the case needs is in the build at `root`, else why it is blocked.
 * A probe is { reason(root) -> "" or why }, or for tests { present(root) -> bool, absent: why }.
 */
function missingFeature(caseDef, root, probes = FEATURES, catalogueFile = CATALOGUE_FILE) {
  for (const name of caseDef.needs || []) {
    const feature = probes[name];
    if (!feature) return `feature not present: unknown feature "${name}"`;
    const why = feature.reason ? feature.reason(root, catalogueFile) : (feature.present(root) ? '' : feature.absent);
    if (why) return why;
  }
  return '';
}

module.exports = { FEATURES, FEATURE_NAMES, missingFeature, engineHasTool, toolsOf };
