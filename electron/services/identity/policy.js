'use strict';
/**
 * One answer to "may this person do this?" (docs/MULTI_USER_IDENTITY_PLAN.md 5.7).
 *
 * `actor` is the fusion service's own snapshot (fusion.js), never a name the model passed in:
 *   { enabled, state, profile: { id, role, enabled, overrides } | null, authenticated, personMemory }
 *
 * Recognition picks whose rules apply. Only a proof (`authenticated`) satisfies `prove`, and a
 * sensitive kind (roles.SENSITIVE) is never more than `prove` for someone who is not proven,
 * whatever the role or an override says (decision D6).
 *
 * `personMemory`: "each person has their own memory" is on. While it is off there is one memory,
 * the Owner's, and `own_memory` is denied to everyone else (decision D7). Not given counts as off.
 *
 * This answer is added to the app's other gates; the stricter one wins there.
 */
const { effectFor, provenEffect, isAction } = require('./roles');

const STATES = ['unknown', 'candidate', 'ambiguous', 'recognized', 'authentication_required', 'authenticated'];

function decide(actor, action) {
  if (!actor || actor.enabled !== true) return { effect: 'allow', reason: 'identity_off' };
  if (!isAction(action)) return { effect: 'deny', reason: 'unknown_action' };

  const known = actor.profile && (actor.state === 'recognized' || actor.state === 'authenticated' || actor.state === 'authentication_required');
  if (!known) {
    const effect = effectFor('guest', action);
    return { effect, reason: actor.state === 'ambiguous' ? 'ambiguous_identity' : 'not_recognized', role: 'guest' };
  }
  const { profile } = actor;
  if (profile.enabled === false) return { effect: 'deny', reason: 'profile_disabled', role: profile.role };
  // One memory (the person-memory switch off): it is the Owner's.
  if (action === 'own_memory' && actor.personMemory !== true && profile.role !== 'owner') {
    return { effect: 'deny', reason: 'role_denies', role: profile.role };
  }

  if (actor.authenticated === true) {
    const effect = provenEffect(profile.role, action, profile.overrides);
    if (effect === 'deny') return { effect, reason: 'role_denies', role: profile.role };
    return { effect, reason: effect === 'allow' && effectFor(profile.role, action, profile.overrides) === 'prove' ? 'proved' : 'role_rule', role: profile.role };
  }
  const effect = effectFor(profile.role, action, profile.overrides);
  if (effect === 'prove') return { effect: 'prove', reason: 'proof_needed', role: profile.role };
  return { effect, reason: effect === 'deny' ? 'role_denies' : 'role_rule', role: profile.role };
}

module.exports = { decide, STATES };
