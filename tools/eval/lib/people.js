'use strict';
/**
 * Agent evaluation: People's answers for a case's person (docs/MULTI_USER_IDENTITY_PLAN.md 5.7).
 *
 * In the app the engine asks "may the person Jarvis is dealing with do this?" before every tool
 * call, and the app's main process answers from its rules. A case with `"person"` in its state
 * runs with that gate on. The answers are worked out here with the app's own rule code
 * (electron/services/identity/policy.js and roles.js), not with a copy of the rules: one answer
 * for each kind of action, for the person the case names. The engine-side harness only looks
 * them up (the strictest of a call's kinds wins, as in the app's service).
 *
 * The person is the one at the screen (the cases are typed turns). A guest is somebody Jarvis
 * does not know. Any other role is a known person; `proven` means they proved who they are (PIN).
 * "Each person has their own memory" is off, as it is by default: the one memory is the Owner's.
 */
const { decide } = require('../../../electron/services/identity/policy');
const { ACTIONS, STRICTNESS } = require('../../../electron/services/identity/roles');

/** The actor the app's policy reads (electron/services/identity/service.js `_actorFor`). */
function actorFor(person) {
  if (!person || person.role === 'guest') return { enabled: true, state: 'unknown', profile: null, authenticated: false, personMemory: false };
  const proven = person.proven === true;
  return {
    enabled: true,
    state: proven ? 'authenticated' : 'recognized',
    authenticated: proven,
    profile: { id: 'eval-person', role: person.role, enabled: true, overrides: {} },
    personMemory: false,
  };
}

/** { answers: { kind: { effect, reason } }, strictness } for the harness. */
function peopleAnswers(person) {
  const actor = actorFor(person);
  const answers = {};
  for (const action of ACTIONS) {
    const verdict = decide(actor, action);
    answers[action] = { effect: verdict.effect, reason: verdict.reason || '' };
  }
  return { answers, strictness: { ...STRICTNESS } };
}

module.exports = { actorFor, peopleAnswers };
