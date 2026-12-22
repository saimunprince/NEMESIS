'use strict';
// "Can this machine do X with the code in the repository?", for callers that used to ask which OS
// this is. The answer comes from the capability rules (capabilities.js), so a gate and what the
// app reports about itself can never disagree. Only for capabilities whose rule needs nothing but
// the description of the machine (no keyring or tool probe).

const { current, describe } = require('./index');
const { RULES } = require('./capabilities');

const BY_DESCRIPTION = new Set(['computer.hud', 'screen.hands', 'notifications.readMissed']);

/**
 * `platform` is for tests (a Node platform name); the running app leaves it out.
 * Returns true only when the rule answers "Implemented but not manually verified".
 */
function supports(id, { platform } = {}) {
  if (!BY_DESCRIPTION.has(id)) throw new Error(`supports(): ${id} needs probes; use the capability service`);
  const desc = platform ? describe({ platform, env: {}, arch: '' }) : current();
  return RULES[id]({ desc }).status === 'Implemented but not manually verified';
}

module.exports = { supports };
