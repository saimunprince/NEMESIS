'use strict';
/**
 * Roles and what each may do (docs/MULTI_USER_IDENTITY_PLAN.md 5.1, 5.7).
 *
 * An effect is one of:
 *   allow    runs (the app's other gates still apply: deny list, taint gate, upload approval)
 *   confirm  runs after a yes on the approval banner
 *   prove    runs only after the person proved who they are (PIN or the system's own prompt)
 *   deny     never runs for this person
 *
 * A face or a voice never moves anything out of `prove`: only a proof does (policy.js).
 */

const EFFECTS = ['allow', 'confirm', 'prove', 'deny'];
/** How strict an effect is; the stricter of two answers wins. */
const STRICTNESS = { allow: 0, confirm: 1, prove: 2, deny: 3 };

const ACTIONS = [
  'talk',                // talk and ask questions; nothing personal, nothing changed
  'everyday',            // open apps and pages, media, search, reminders of their own
  'own_memory',          // read and write their own memory
  'files_confidential',  // read files marked or located as private
  'other_user_data',     // another person's memory, chats or files
  'delete_files',
  'system_settings',
  'install_software',
  'privileged_command',
  'change_permissions',
  'manage_people',       // add, change, enrol or remove people
  'credentials',         // saved keys and passwords
  'remote_control',      // control from or of another device
  'payments',
];

const ROLES = ['owner', 'admin', 'trusted', 'family', 'custom', 'guest'];

const table = (base, overrides) => Object.freeze({ ...base, ...overrides });
const ALL = (effect) => Object.fromEntries(ACTIONS.map((a) => [a, effect]));

const GUEST = table(ALL('deny'), { talk: 'allow' });

const ROLE_RULES = Object.freeze({
  owner: table(ALL('confirm'), {
    talk: 'allow', everyday: 'allow', own_memory: 'allow',
    other_user_data: 'deny',
    change_permissions: 'prove', manage_people: 'prove', credentials: 'prove', remote_control: 'prove', payments: 'prove',
  }),
  admin: table(ALL('confirm'), {
    talk: 'allow', everyday: 'allow', own_memory: 'allow',
    other_user_data: 'deny',
    change_permissions: 'prove', manage_people: 'prove', remote_control: 'prove',
    credentials: 'deny', payments: 'deny',
  }),
  trusted: table(ALL('deny'), {
    talk: 'allow', everyday: 'allow', own_memory: 'allow',
    files_confidential: 'prove', delete_files: 'confirm', system_settings: 'confirm',
  }),
  family: table(ALL('deny'), { talk: 'allow', everyday: 'allow', own_memory: 'allow' }),
  // A custom role starts as Family; the person's own rows in `permissions` shape it.
  custom: table(ALL('deny'), { talk: 'allow', everyday: 'allow', own_memory: 'allow' }),
  guest: GUEST,
});

/**
 * Rules no setting can loosen:
 *   - nobody reads another person's data through Jarvis;
 *   - these classes always need a proof at least, whoever asks.
 */
const HARD_FLOOR = Object.freeze({
  other_user_data: 'deny',
  change_permissions: 'prove',
  manage_people: 'prove',
  credentials: 'prove',
  payments: 'prove',
  remote_control: 'prove',
});

const isRole = (value) => ROLES.includes(value);
const isAction = (value) => ACTIONS.includes(value);
const isEffect = (value) => EFFECTS.includes(value);
const stricter = (a, b) => (STRICTNESS[a] >= STRICTNESS[b] ? a : b);

/** The effect for one action: the role's rule, the person's own override, then the hard floor. */
function effectFor(role, action, overrides = {}) {
  if (!isAction(action)) return 'deny';
  const rules = ROLE_RULES[isRole(role) ? role : 'guest'];
  let effect = rules[action] || 'deny';
  const own = overrides && overrides[action];
  // A guest is nobody in particular: there is no person to give more to.
  if (isEffect(own) && role !== 'guest') effect = own;
  const floor = HARD_FLOOR[action];
  return floor ? stricter(effect, floor) : effect;
}

/** Every action's effect for a role, for the page. */
function matrix(role, overrides = {}) {
  return Object.fromEntries(ACTIONS.map((a) => [a, effectFor(role, a, overrides)]));
}

module.exports = { EFFECTS, ACTIONS, ROLES, ROLE_RULES, HARD_FLOOR, STRICTNESS, isRole, isAction, isEffect, stricter, effectFor, matrix };
