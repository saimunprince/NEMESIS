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
 *
 * Sensitive kinds (SENSITIVE below) always need a proof, whatever the role or an override says:
 * a role's or an override's `allow` or `confirm` applies only to a proven person; anyone else gets
 * `prove`. `effectFor` answers for a person who is not proven, `provenEffect` for one who is.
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
  'run_command',         // a shell command that is not on the harmless list
  'change_files',        // create or change a file
  'control_screen',      // mouse, keyboard, the screen, the browser, Chrome control
  'personal_accounts',   // mail, calendar, connectors, other signed-in accounts
  'device_control',      // write a pin of a board on USB (docs/ARDUINO_SENSORS_PLAN.md A3): asked every time
];

/**
 * Kinds that need a proof whatever the role or an override says (plan 5.7; decision D6).
 * other_user_data is not here: it is `deny` for everyone (HARD_FLOOR).
 */
const SENSITIVE = Object.freeze([
  'files_confidential', 'delete_files', 'system_settings', 'install_software', 'privileged_command',
  'change_permissions', 'manage_people', 'credentials', 'remote_control', 'payments',
]);

/** Kinds the Owner always keeps: no override on the Owner's own profile is stored or read for them. */
const OWNER_KEEPS = Object.freeze(['change_permissions', 'manage_people']);

const ROLES = ['owner', 'admin', 'trusted', 'family', 'custom', 'guest'];

const table = (base, overrides) => Object.freeze({ ...base, ...overrides });
const ALL = (effect) => Object.fromEntries(ACTIONS.map((a) => [a, effect]));

const GUEST = table(ALL('deny'), { talk: 'allow' });

// The rows say what a PROVEN person of that role gets. For a sensitive kind `prove` and `allow`
// both mean "runs after a proof", `confirm` "runs after a proof and a yes on the banner".
const ROLE_RULES = Object.freeze({
  owner: table(ALL('confirm'), {
    talk: 'allow', everyday: 'allow', own_memory: 'allow',
    other_user_data: 'deny',
    change_permissions: 'prove', manage_people: 'prove', credentials: 'prove', remote_control: 'prove', payments: 'prove',
    run_command: 'confirm', change_files: 'allow', control_screen: 'allow', personal_accounts: 'allow',
    device_control: 'confirm',
  }),
  admin: table(ALL('confirm'), {
    talk: 'allow', everyday: 'allow', own_memory: 'allow',
    other_user_data: 'deny',
    change_permissions: 'prove', manage_people: 'prove', remote_control: 'prove',
    credentials: 'deny', payments: 'deny',
    run_command: 'confirm', change_files: 'allow', control_screen: 'allow', personal_accounts: 'allow',
    device_control: 'confirm',
  }),
  // Never more than an Admin on any kind (D8: an Admin makes Trusted people, and nobody gives more
  // than they have): private files are a proof and a yes on the banner, as for the Owner and Admin.
  trusted: table(ALL('deny'), {
    talk: 'allow', everyday: 'allow', own_memory: 'allow',
    files_confidential: 'confirm', delete_files: 'confirm', system_settings: 'confirm',
    run_command: 'confirm', change_files: 'confirm', control_screen: 'confirm', personal_accounts: 'deny',
  }),
  family: table(ALL('deny'), { talk: 'allow', everyday: 'allow', own_memory: 'allow' }),
  // A custom role starts as Family; the person's own rows in `permissions` shape it.
  custom: table(ALL('deny'), { talk: 'allow', everyday: 'allow', own_memory: 'allow' }),
  guest: GUEST,
});

/**
 * Rules no setting can loosen:
 *   - nobody reads another person's data through Jarvis;
 *   - every sensitive kind needs a proof at least, whoever asks (SENSITIVE; `effectFor`).
 */
const HARD_FLOOR = Object.freeze({
  other_user_data: 'deny',
  ...Object.fromEntries(SENSITIVE.map((a) => [a, 'prove'])),
});

const isRole = (value) => ROLES.includes(value);
const isAction = (value) => ACTIONS.includes(value);
const isEffect = (value) => EFFECTS.includes(value);
const isSensitive = (value) => SENSITIVE.includes(value);
const stricter = (a, b) => (STRICTNESS[a] >= STRICTNESS[b] ? a : b);
/** True when `a` lets through more than `b` does. */
const looser = (a, b) => STRICTNESS[a] < STRICTNESS[b];

/** The role's rule with the person's own override, before any proof is looked at. */
function ruleFor(role, action, overrides) {
  const r = isRole(role) ? role : 'guest';
  let effect = ROLE_RULES[r][action] || 'deny';
  const own = overrides && overrides[action];
  // A guest is nobody in particular: there is no person to give more to. The Owner always keeps
  // changing permissions and managing people: a stored override of those is not read.
  if (isEffect(own) && r !== 'guest' && !(r === 'owner' && OWNER_KEEPS.includes(action))) effect = own;
  return action === 'other_user_data' ? 'deny' : effect;
}

/**
 * The effect for one action for a person who is NOT proven: the role's rule, the person's own
 * override, then the hard floor (a sensitive kind is at least `prove`).
 */
function effectFor(role, action, overrides = {}) {
  if (!isAction(action)) return 'deny';
  const effect = ruleFor(role, action, overrides);
  const floor = HARD_FLOOR[action];
  return floor ? stricter(effect, floor) : effect;
}

/**
 * The effect for one action for a PROVEN person: `prove` is satisfied (allow), `confirm` stays a
 * yes on the banner, `deny` stays deny.
 */
function provenEffect(role, action, overrides = {}) {
  if (!isAction(action)) return 'deny';
  const effect = ruleFor(role, action, overrides);
  return effect === 'prove' ? 'allow' : effect;
}

/** Whether this action needs a proof first for this person (it is not denied outright). */
function needsProof(role, action, overrides = {}) {
  if (!isAction(action)) return false;
  return effectFor(role, action, overrides) === 'prove';
}

/** Every action's effect for a role, for the page: what the person gets once proven. */
function matrix(role, overrides = {}) {
  return Object.fromEntries(ACTIONS.map((a) => [a, provenEffect(role, a, overrides)]));
}

/** Every action: does it need a proof first (the page shows it beside `matrix`). */
function proofMatrix(role, overrides = {}) {
  return Object.fromEntries(ACTIONS.map((a) => [a, needsProof(role, a, overrides)]));
}

module.exports = {
  EFFECTS, ACTIONS, ROLES, ROLE_RULES, HARD_FLOOR, STRICTNESS, SENSITIVE, OWNER_KEEPS,
  isRole, isAction, isEffect, isSensitive, stricter, looser, effectFor, provenEffect, needsProof, matrix, proofMatrix,
};
