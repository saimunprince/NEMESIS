'use strict';
/**
 * Self-awareness plan SW-05: the capability registry (docs/SELF_AWARENESS_PLAN.md).
 *
 * One list of what Jarvis can and cannot do right now, each unavailable item with a fixed reason
 * code and, where one exists, an alternative. It only READS what other parts already know; it
 * runs nothing, writes no table and changes no setting, permission, key, rule or code.
 *
 *   const registry = createCapabilities({ ...sources, now, log });
 *   registry.list({ origin, channel })          the whole list (Owner and Admin only while People is on)
 *   registry.needs(kinds, { origin, channel })  the pre-flight check before a task or workflow
 *
 * Everything is injected (nothing is required at the top of this file), and every source is a
 * plain synchronous getter. A source that is not given, answers nothing or throws is reported in
 * `sources` as not read ("not_measured" or "error") and its items are left out or carry
 * `available: null`: nothing here is ever guessed, and "not read" is never shown as "not available".
 *
 * Sources (all optional except getConfig and people):
 *   getConfig(key)          app config; 'self.enabled' (master) and 'self.capabilities' must both be
 *                           exactly true, else every call answers { ok: false, reason: 'off' } and
 *                           no source is read.
 *   people                  the identity service (electron/services/identity/service.js):
 *                           { isEnabled(), actor(channel), decide(kind, { channel, quiet }), policyMode() }
 *   engineCapabilities()    the engine's list (jarvis-voice capabilities.py `describe`), as an array
 *                           of { id, text, available, reason, detail }. NOTE: today this list never
 *                           leaves the engine (it only feeds the brain's what_can_you_do tool), so
 *                           until the engine sends it the wiring gives nothing here and the engine
 *                           source reads "not_measured".
 *   serviceStatus           { mail: () => status, home: () => status }: the mail-calendar service's
 *                           and Home Assistant's own `status()`. The registry reads them itself,
 *                           because tool-availability.js treats a status it could not read as
 *                           "offer the tools" (right for a tool list, wrong for this list). A
 *                           status that is missing, throws or has no usable shape makes its tool
 *                           groups `available: null` ("not_measured" or "error"), never available.
 *   toolGroups              tool-availability.js { MAIL_TOOLS, CALENDAR_TOOLS, HOME_TOOLS,
 *                           unavailableTools }: which tools cannot work, worked out by that file's
 *                           own rule from the statuses read here.
 *   unavailableTools()      optional: that Set (or array) from the caller instead. It is believed
 *                           only for a group whose status was read here.
 *   platformCapabilities()  electron/platform/live.js `liveCapabilities()`:
 *                           { os, capabilities: { id: { status, reason, fix } } }.
 *   rules                   electron/services/safety/rules.js ({ KINDS, ORIGINS, decide }).
 *   rulesMode()             electron/services/safety `mode()`: 'log' | 'enforce'.
 *   modelLimits()           { lite: boolean, seesImages: true | false | null } from the voice
 *                           settings (Roamies R9 Lite mode, R10 "can see images"; null = not set).
 *   localOnly()             local-only.js `status().on`.
 *   services()              optional extra rows from services that know their own state:
 *                           [{ id, group, available, reason, alternative }]; `reason` must be one of
 *                           REASONS (anything else becomes 'other').
 *   redact(text)            this folder's redact.js (the app's log redaction and more). Every free text taken from a
 *                           source passes through it; without it free text is dropped (null).
 *   now()                   clock in ms. log: console-like.
 */

const CONFIG_MASTER = 'self.enabled';
const CONFIG_SWITCH = 'self.capabilities';

/** Why an item is not available. Fixed codes: the page and the brain map them to words. */
const REASONS = Object.freeze({
  NOT_CONNECTED: 'not_connected',           // an account or service is not connected
  SWITCHED_OFF: 'switched_off',             // turned off in Settings (or in settings.toml)
  NOT_ON_THIS_OS: 'not_on_this_os',         // this operating system has no way to do it
  NOT_BUILT: 'not_built',                   // no code for this system or session yet (platform "Pending")
  NOT_ALLOWED: 'not_allowed_for_person',    // People: this person's role does not allow it
  NEEDS_KEY: 'needs_key',                   // a key is missing
  NEEDS_SIGN_IN: 'needs_sign_in',           // needs a Jarvis account sign-in
  NEEDS_PERMISSION: 'needs_permission',     // the system must grant a permission first
  NEEDS_DEPENDENCY: 'needs_dependency',     // a program or backend is missing on this machine
  LOCAL_ONLY: 'local_only',                 // Local-only mode is on
  MODEL_LIMIT: 'model_limit',               // the brain in use cannot do it
  LITE_MODE: 'lite_mode',                   // Lite mode leaves it out
  NOT_PROVIDED: 'not_provided',             // the tool was not given in this session
  RULE_DENIES: 'rule_denies',               // the rule table refuses it for this origin
  OTHER: 'other',                           // a reason this list has no code for (see `detail`)
});
/** Why a value was not read (never mixed with the codes above). */
const UNREAD = Object.freeze({ OFF: 'off', NOT_MEASURED: 'not_measured', ERROR: 'error' });

const REASON_CODES = Object.freeze(Object.values(REASONS));
const GROUPS = Object.freeze(['engine', 'tools', 'platform', 'permission', 'model', 'network', 'service']);

// The engine's reasons are English sentences (capabilities.py). Each one that file can give is
// matched here to a code; tests/node/self-capabilities.test.js fails when that file gains a
// sentence this table does not know. Anything unmatched is 'other', with the sentence in `detail`.
const ENGINE_REASONS = Object.freeze([
  [/work engine is turned off/i, REASONS.SWITCHED_OFF],
  [/talk-only brain/i, REASONS.MODEL_LIMIT],
  [/only a Claude model/i, REASONS.MODEL_LIMIT],
  [/this brain can only talk/i, REASONS.MODEL_LIMIT],
  [/this model cannot see pictures/i, REASONS.MODEL_LIMIT],
  [/no command or file tools are given/i, REASONS.NOT_PROVIDED],
  [/the app gave no tools/i, REASONS.NOT_PROVIDED],
  [/reminder tools are not given/i, REASONS.NOT_PROVIDED],
  [/works only on Windows|gives no way in for/i, REASONS.NOT_ON_THIS_OS],
  [/account sign-in/i, REASONS.NEEDS_SIGN_IN],
  [/turned off in Settings/i, REASONS.SWITCHED_OFF],
  [/is off in Settings/i, REASONS.SWITCHED_OFF],
  [/is off in this session/i, REASONS.SWITCHED_OFF],
  [/no skills are turned on/i, REASONS.SWITCHED_OFF],
  // Phase F (capabilities.py _workspace_caps): the workspace / Jarvis Browser / map side of the app.
  [/Local-only mode is on/i, REASONS.LOCAL_ONLY],
  [/the app's .* is not running/i, REASONS.NOT_PROVIDED],
]);

// The platform layer's statuses (electron/platform/platform-contract.json capabilityStatuses; the
// test checks this table against that file). "Partially supported" works with a limit: available,
// marked `limited`, the limit in `detail`.
const PLATFORM_STATUS = Object.freeze({
  'Implemented but not manually verified': { available: true },
  Verified: { available: true },
  'Partially supported': { available: true, limited: true },
  'Requires permission': { available: false, reason: REASONS.NEEDS_PERMISSION },
  'Requires dependency': { available: false, reason: REASONS.NEEDS_DEPENDENCY },
  'Unsupported by platform': { available: false, reason: REASONS.NOT_ON_THIS_OS },
  Pending: { available: false, reason: REASONS.NOT_BUILT },
});

// App tool groups (tool-availability.js): id, the key of its name list, and what to do instead.
const TOOL_GROUPS = Object.freeze([
  { id: 'tools.mail', key: 'MAIL_TOOLS', status: 'mail', alternative: 'Connect a mail account in Settings, or ask for a draft as text to send yourself.' },
  { id: 'tools.calendar', key: 'CALENDAR_TOOLS', status: 'mail', alternative: 'Connect a calendar account or add a calendar file in Settings.' },
  { id: 'tools.home', key: 'HOME_TOOLS', status: 'home', alternative: 'Connect Home Assistant in Settings.' },
]);

// What Local-only mode stops (local-only.js header: mail and phone notifications fail while it is on).
// The calendar goes through the same account service as mail and is handled beside this list
// (localOnlyItems): an account is stopped, a calendar file on this PC is not.
// Web search, sign-in and cloud connectors are stopped too; they have no row of their own in this
// list today, and `network.outside` is the row that says so.
const LOCAL_ONLY_BLOCKS = Object.freeze(['tools.mail', 'engine.phone']);
const LOCAL_ONLY_CALENDAR = 'tools.calendar';
const LOCAL_ONLY_ALTERNATIVE = 'Turn Local-only mode off in Settings > Safety.';

// Which capability an action kind (rule table kind) also needs before a task starts.
// FIRST VALUES (20 Dec 2026), chosen by reading what each kind does, not from use.
const KIND_NEEDS = Object.freeze({
  control_screen: Object.freeze(['engine.screen']),
  run_command: Object.freeze(['engine.pc_work']),
  privileged_command: Object.freeze(['engine.pc_work']),
  change_files: Object.freeze(['engine.pc_work']),
  delete_files: Object.freeze(['engine.pc_work']),
  own_memory: Object.freeze(['engine.memory']),
});
// Short names a plan step may use for a requirement.
const ALIASES = Object.freeze({
  mail: 'tools.mail', calendar: 'tools.calendar', smart_home: 'tools.home',
  images: 'model.images', task: 'model.full_toolset', workflow: 'model.full_toolset', network: 'network.outside',
});
// Lite mode (jarvis-voice lite.py `apply`) drops background tasks, so every task needs this.
const TASK_NEEDS = 'model.full_toolset';

const SELF_ROLES = Object.freeze(['owner', 'admin']); // who may see self data while People is on
const KNOWN_STATES = Object.freeze(['recognized', 'authenticated', 'authentication_required']);
const MAX_REQUIREMENTS = 64;
const MAX_ITEMS_PER_SOURCE = 200;
const ID = /^[a-z0-9][a-z0-9_.-]{0,79}$/i;

function createCapabilities({
  getConfig, people, engineCapabilities, unavailableTools, serviceStatus, toolGroups, platformCapabilities,
  rules, rulesMode, modelLimits, localOnly, services, redact, now = () => Date.now(), log = console,
} = {}) {
  const warn = (what, err) => {
    try { if (log && typeof log.warn === 'function') log.warn(`[Self] capabilities: ${what}: ${clean(err && err.message ? err.message : err, 200) || 'failed'}`); } catch { /* a broken log changes nothing */ }
  };

  /** Free text from a source: through the redaction, cut short. Without a redaction: null. */
  function clean(value, max = 300) {
    if (typeof redact !== 'function' || value === undefined || value === null) return null;
    let out;
    try { out = redact(String(value)); } catch { return null; }
    if (typeof out !== 'string') return null;
    out = out.replace(/\s+/g, ' ').trim();
    return out ? out.slice(0, max) : null;
  }

  function isOn() {
    if (typeof getConfig !== 'function') return false;
    try { return getConfig(CONFIG_MASTER) === true && getConfig(CONFIG_SWITCH) === true; } catch { return false; }
  }

  /** One source: { ok: true, value } or { ok: false, reason: 'not_measured' | 'error' }. */
  function read(name, fn) {
    if (typeof fn !== 'function') return { ok: false, reason: UNREAD.NOT_MEASURED };
    try {
      const value = fn();
      if (value === undefined || value === null) return { ok: false, reason: UNREAD.NOT_MEASURED };
      if (typeof value.then === 'function') { warn(name, 'the source must answer at once, not with a promise'); return { ok: false, reason: UNREAD.ERROR }; }
      return { ok: true, value };
    } catch (err) {
      warn(name, err);
      return { ok: false, reason: UNREAD.ERROR };
    }
  }

  const item = (fields) => {
    const out = {};
    for (const [key, value] of Object.entries(fields)) if (value !== undefined) out[key] = value;
    return out;
  };

  // ── the engine's own list ──────────────────────────────────────────────────
  function engineItems(items, sources) {
    const got = read('engine', engineCapabilities);
    if (got.ok && !Array.isArray(got.value)) { sources.engine = { ok: false, reason: UNREAD.ERROR }; return; }
    if (!got.ok) { sources.engine = { ok: false, reason: got.reason }; return; }
    let count = 0;
    for (const cap of got.value.slice(0, MAX_ITEMS_PER_SOURCE)) {
      if (!cap || typeof cap !== 'object' || typeof cap.id !== 'string' || !ID.test(cap.id)) continue;
      const base = { id: `engine.${cap.id}`, group: 'engine', source: 'engine', label: clean(cap.text) || undefined };
      if (cap.available === true) {
        items.push(item({ ...base, available: true }));
      } else if (cap.available === false) {
        const said = typeof cap.reason === 'string' ? cap.reason : '';
        const hit = ENGINE_REASONS.find(([pattern]) => pattern.test(said));
        items.push(item({ ...base, available: false, reason: hit ? hit[1] : REASONS.OTHER, detail: clean(said) || undefined }));
      } else {
        items.push(item({ ...base, available: null, reason: UNREAD.NOT_MEASURED }));
      }
      count += 1;
    }
    sources.engine = { ok: true, items: count };
  }

  // ── app tools that need a connected service ────────────────────────────────

  /** One service's own status: { ok: true, value } only when it has the shape the rule reads. */
  function statusOf(name, usable) {
    const fn = serviceStatus && typeof serviceStatus === 'object' ? serviceStatus[name] : null;
    const got = read(`${name} status`, fn);
    if (!got.ok) return got;
    return usable(got.value) ? got : { ok: false, reason: UNREAD.NOT_MEASURED };
  }

  function toolItems(items, sources) {
    const groups = toolGroups && typeof toolGroups === 'object' ? toolGroups : null;
    // The same two shapes tool-availability.js needs before it leaves a tool out.
    const status = {
      mail: statusOf('mail', (s) => typeof s === 'object' && Array.isArray(s.providers)),
      home: statusOf('home', (s) => typeof s === 'object' && typeof s.configured === 'boolean'),
    };
    // Which tools cannot work: the caller's Set, else tool-availability.js's own rule on the
    // statuses read above (an unread one is handed in as "no status", and its groups are not
    // taken from the Set at all, see below).
    const asked = typeof unavailableTools === 'function'
      ? unavailableTools
      : groups && typeof groups.unavailableTools === 'function'
        ? () => groups.unavailableTools({
          mail: status.mail.ok ? { status: () => status.mail.value } : undefined,
          home: status.home.ok ? { status: () => status.home.value } : undefined,
        })
        : null;
    const got = read('tools', asked);
    let off = null;
    if (got.ok) {
      if (got.value instanceof Set) off = got.value;
      else if (Array.isArray(got.value)) off = new Set(got.value);
    }
    if (!got.ok) { sources.tools = { ok: false, reason: got.reason }; return; }
    if (!off) { sources.tools = { ok: false, reason: UNREAD.ERROR }; return; }
    if (!groups) { sources.tools = { ok: false, reason: UNREAD.NOT_MEASURED }; return; }
    let count = 0;
    const unread = {};
    for (const group of TOOL_GROUPS) {
      const names = Array.isArray(groups[group.key]) ? groups[group.key].filter((n) => typeof n === 'string') : [];
      if (!names.length) continue;
      const base = { id: group.id, group: 'tools', source: 'tool-availability', tools: [...names] };
      const own = status[group.status];
      count += 1;
      // The service could not say: an empty Set then means "unknown", not "everything works".
      if (!own.ok) {
        unread[group.status] = own.reason;
        items.push(item({ ...base, available: null, reason: own.reason }));
        continue;
      }
      if (group.id === LOCAL_ONLY_CALENDAR) {
        // With no account the calendar hangs on the count of calendar files and links. A count
        // that was not read is not "none".
        const account = own.value.providers.some((p) => p && p.connected);
        const links = typeof own.value.icsCalendars === 'number' && Number.isFinite(own.value.icsCalendars) && own.value.icsCalendars >= 0 ? own.value.icsCalendars : null;
        base.accountConnected = account;
        base.calendarFilesOrLinks = links;
        if (!account && links == null) {
          items.push(item({ ...base, available: null, reason: UNREAD.NOT_MEASURED }));
          continue;
        }
      }
      const missing = names.filter((n) => off.has(n));
      // tool-availability.js leaves a group out as a whole; a part of one is still reported as it is.
      if (!missing.length) items.push(item({ ...base, available: true }));
      else items.push(item({ ...base, available: false, reason: REASONS.NOT_CONNECTED, alternative: group.alternative, unavailableTools: missing }));
    }
    const missed = Object.keys(unread);
    if (missed.length === Object.keys(status).length) sources.tools = { ok: false, reason: missed.some((k) => unread[k] === UNREAD.ERROR) ? UNREAD.ERROR : UNREAD.NOT_MEASURED, items: count, unread };
    else sources.tools = item({ ok: true, items: count, partial: missed.length ? true : undefined, unread: missed.length ? unread : undefined });
  }

  // ── what this machine can do (electron/platform) ───────────────────────────
  function platformItems(items, sources) {
    const got = read('platform', platformCapabilities);
    const caps = got.ok && got.value && typeof got.value === 'object' ? got.value.capabilities : null;
    if (!got.ok) { sources.platform = { ok: false, reason: got.reason }; return; }
    if (!caps || typeof caps !== 'object') { sources.platform = { ok: false, reason: UNREAD.ERROR }; return; }
    let count = 0;
    for (const [id, answer] of Object.entries(caps).slice(0, MAX_ITEMS_PER_SOURCE)) {
      if (!ID.test(id) || !answer || typeof answer !== 'object') continue;
      const base = { id: `platform.${id}`, group: 'platform', source: 'platform', status: clean(answer.status, 80) || undefined };
      const known = Object.prototype.hasOwnProperty.call(PLATFORM_STATUS, answer.status) ? PLATFORM_STATUS[answer.status] : null;
      if (!known) {
        items.push(item({ ...base, available: null, reason: UNREAD.NOT_MEASURED }));
      } else {
        items.push(item({
          ...base, available: known.available, limited: known.limited ? true : undefined, reason: known.reason,
          detail: clean(answer.reason) || undefined,
          alternative: known.available ? undefined : (clean(answer.fix) || undefined),
        }));
      }
      count += 1;
    }
    sources.platform = { ok: true, items: count, os: clean(got.value.os, 20) || undefined };
  }

  // ── what the rule table and People allow ───────────────────────────────────
  function peopleState(channel) {
    if (!people || typeof people.isEnabled !== 'function') return { ok: false, reason: UNREAD.NOT_MEASURED };
    try {
      if (people.isEnabled() !== true) return { ok: false, reason: UNREAD.OFF };
      const mode = typeof people.policyMode === 'function' && people.policyMode() === 'enforce' ? 'enforce' : 'log';
      const actor = typeof people.actor === 'function' ? people.actor(channel) : null;
      const profile = actor && actor.profile && typeof actor.profile === 'object' ? actor.profile : null;
      const known = Boolean(profile) && KNOWN_STATES.includes(actor.state) && profile.enabled !== false;
      return { ok: true, mode, role: known && typeof profile.role === 'string' ? profile.role : 'guest' };
    } catch (err) {
      warn('people', err);
      return { ok: false, reason: UNREAD.ERROR };
    }
  }

  function permissionItems(items, sources, { origin, channel, workflow }) {
    const table = rules && typeof rules === 'object' && Array.isArray(rules.KINDS) && typeof rules.decide === 'function' ? rules : null;
    const modeRead = read('rulesMode', rulesMode);
    const mode = modeRead.ok && (modeRead.value === 'enforce' || modeRead.value === 'log') ? modeRead.value : null;
    const who = peopleState(channel);
    sources.rules = table ? item({ ok: true, mode: mode || undefined, modeReason: mode ? undefined : UNREAD.NOT_MEASURED }) : { ok: false, reason: UNREAD.NOT_MEASURED };
    sources.people = who.ok ? { ok: true, mode: who.mode, role: who.role } : { ok: false, reason: who.reason };

    // The kinds come from the table: without it there is nothing to name.
    const kinds = table ? table.KINDS.filter((k) => typeof k === 'string' && ID.test(k)) : [];

    for (const kind of kinds) {
      let rule = { ok: false, reason: UNREAD.ERROR };
      try {
        const d = table.decide(kind, { origin, taint: 'none', workflow });
        if (d && typeof d.effect === 'string') {
          // 'log' (the default) only writes the table's answer down; it is followed in 'enforce'.
          rule = { ok: true, effect: d.effect, risk: typeof d.risk === 'string' ? d.risk : null, dryRun: d.dryRun === true, enforced: mode === null ? null : mode === 'enforce' };
        }
      } catch (err) { warn(`rule ${kind}`, err); }

      let person = { ok: false, reason: who.reason };
      if (who.ok) {
        person = { ok: false, reason: UNREAD.ERROR };
        try {
          const v = people.decide(kind, { channel, quiet: true });
          if (v && typeof v.effect === 'string') person = { ok: true, effect: v.effect, enforced: who.mode === 'enforce', role: who.role };
        } catch (err) { warn(`people ${kind}`, err); }
      }

      const base = { id: `permission.${kind}`, group: 'permission', source: 'rules', rule, person };
      const personDenies = person.ok && person.effect === 'deny';
      const ruleDenies = rule.ok && rule.effect === 'deny';
      const asks = ['prove', 'confirm'].find((e) => (person.ok && person.enforced && person.effect === e) || (rule.ok && rule.enforced === true && rule.effect === e));
      if (personDenies && person.enforced) {
        items.push(item({ ...base, available: false, reason: REASONS.NOT_ALLOWED, alternative: 'Ask the Owner or an Admin to do this, or to change this person\'s role in People.' }));
      } else if (ruleDenies && rule.enforced === true) {
        items.push(item({ ...base, available: false, reason: REASONS.RULE_DENIES, alternative: localAlternative(table, kind, origin) }));
      } else if (!rule.ok || (person.ok === false && person.reason !== UNREAD.OFF)) {
        // A gate that could not be read may refuse: not known, never "available".
        items.push(item({ ...base, available: null, reason: !rule.ok ? rule.reason : person.reason }));
      } else {
        // A refusal that is only written down today (log mode) is shown as such, not as a block.
        const wouldDeny = (personDenies && !person.enforced) || (ruleDenies && rule.enforced !== true);
        items.push(item({ ...base, available: true, ask: asks, wouldDeny: wouldDeny ? true : undefined }));
      }
    }
  }

  /** "Ask at this PC" when the table lets the person at the PC do what this origin may not. */
  function localAlternative(table, kind, origin) {
    if (origin === 'local_typed' || origin === 'local_voice') return undefined;
    try {
      const local = table.decide(kind, { origin: 'local_typed', taint: 'none' });
      if (local && local.effect !== 'deny') return 'Ask for this at the PC, by voice or typed.';
    } catch { /* no alternative known */ }
    return undefined;
  }

  // ── the brain's own limits (Roamies R9 Lite mode, R10 images) ──────────────
  function modelItems(items, sources) {
    const got = read('model', modelLimits);
    const m = got.ok && typeof got.value === 'object' ? got.value : null;
    sources.model = m ? { ok: true } : { ok: false, reason: got.ok ? UNREAD.ERROR : got.reason };
    const unread = m ? UNREAD.NOT_MEASURED : sources.model.reason;

    const images = { id: 'model.images', group: 'model', source: 'model' };
    if (m && m.seesImages === true) items.push({ ...images, available: true });
    else if (m && m.seesImages === false) items.push({ ...images, available: false, reason: REASONS.MODEL_LIMIT, alternative: 'Describe the picture in words, or choose a brain that can see images in Settings > AI brain.' });
    else items.push({ ...images, available: null, reason: unread });

    const full = { id: 'model.full_toolset', group: 'model', source: 'model' };
    if (m && m.lite === true) items.push({ ...full, available: false, reason: REASONS.LITE_MODE, detail: 'Lite mode leaves out background tasks, connectors, skills and screen control.', alternative: 'Turn Lite mode off in Settings > AI brain.' });
    else if (m && m.lite === false) items.push({ ...full, available: true });
    else items.push({ ...full, available: null, reason: unread });
  }

  // ── Local-only mode ────────────────────────────────────────────────────────
  function localOnlyItems(items, sources) {
    const got = read('localOnly', localOnly);
    if (!got.ok || typeof got.value !== 'boolean') {
      sources.localOnly = { ok: false, reason: got.ok ? UNREAD.ERROR : got.reason };
      items.push({ id: 'network.outside', group: 'network', source: 'local-only', available: null, reason: sources.localOnly.reason });
      return;
    }
    sources.localOnly = { ok: true, on: got.value };
    if (!got.value) {
      // Off says only that Jarvis does not block the network; whether the internet answers is the
      // environment report's reading (SW-04), not this list's.
      items.push({ id: 'network.outside', group: 'network', source: 'local-only', available: null, reason: UNREAD.NOT_MEASURED });
      return;
    }
    items.push({ id: 'network.outside', group: 'network', source: 'local-only', available: false, reason: REASONS.LOCAL_ONLY, alternative: LOCAL_ONLY_ALTERNATIVE });
    for (const it of items) {
      if (LOCAL_ONLY_BLOCKS.includes(it.id) && it.available !== false) {
        it.available = false;
        it.reason = REASONS.LOCAL_ONLY;
        it.alternative = LOCAL_ONLY_ALTERNATIVE;
        delete it.limited;
      } else if (it.id === LOCAL_ONLY_CALENDAR && it.available === true) {
        // The calendar reads go through the same account service as mail, which local-only.js
        // refuses. A calendar file on this PC is still read; a calendar link is not. The service
        // counts files and links together, so with any of them the answer is "not known".
        if (it.calendarFilesOrLinks > 0) {
          it.available = null;
          it.reason = UNREAD.NOT_MEASURED;
          it.detail = 'Local-only mode is on: a calendar account or a calendar link is not read, a calendar file on this PC still is. Which of these this calendar is was not read.';
        } else {
          it.available = false;
          it.reason = REASONS.LOCAL_ONLY;
        }
        it.alternative = LOCAL_ONLY_ALTERNATIVE;
      }
    }
  }

  // ── extra rows from services that know their own state ─────────────────────
  function serviceItems(items, sources) {
    if (typeof services !== 'function') { sources.services = { ok: false, reason: UNREAD.NOT_MEASURED }; return; }
    const got = read('services', services);
    if (!got.ok || !Array.isArray(got.value)) { sources.services = { ok: false, reason: got.ok ? UNREAD.ERROR : got.reason }; return; }
    const taken = new Set(items.map((it) => it.id));
    let count = 0;
    for (const row of got.value.slice(0, MAX_ITEMS_PER_SOURCE)) {
      if (!row || typeof row !== 'object' || typeof row.id !== 'string' || !ID.test(row.id) || taken.has(row.id)) continue;
      const base = { id: row.id, group: GROUPS.includes(row.group) ? row.group : 'service', source: 'service' };
      if (row.available === true) {
        items.push({ ...base, available: true });
      } else if (row.available === false) {
        items.push(item({ ...base, available: false, reason: REASON_CODES.includes(row.reason) ? row.reason : REASONS.OTHER, alternative: clean(row.alternative) || undefined }));
      } else {
        items.push({ ...base, available: null, reason: Object.values(UNREAD).includes(row.reason) ? row.reason : UNREAD.NOT_MEASURED });
      }
      taken.add(row.id);
      count += 1;
    }
    sources.services = { ok: true, items: count };
  }

  function build({ origin, channel, workflow }) {
    const items = [];
    const sources = {};
    const part = (name, fn) => {
      try { fn(); } catch (err) { warn(name, err); sources[name] = { ok: false, reason: UNREAD.ERROR }; }
    };
    part('engine', () => engineItems(items, sources));
    part('tools', () => toolItems(items, sources));
    part('platform', () => platformItems(items, sources));
    part('rules', () => permissionItems(items, sources, { origin, channel, workflow }));
    part('model', () => modelItems(items, sources));
    part('services', () => serviceItems(items, sources));
    part('localOnly', () => localOnlyItems(items, sources)); // last: it lowers items made above
    return { items, sources };
  }

  const cleanChannel = (channel) => (channel === 'typed' ? 'typed' : 'voice');
  const cleanOrigin = (origin, fallback) => (typeof origin === 'string' && origin ? origin.slice(0, 40) : fallback);

  /**
   * The whole list.
   *   { at, ok: true, items, sources, counts: { total, available, unavailable, unknown } }
   *   { at, ok: false, reason: 'off' | 'not_allowed_for_person' | 'not_measured' | 'error' }
   * While People is on only the Owner and Admins get it (plan section 7, decision 6); when People
   * cannot be read nobody does.
   */
  function list({ origin, channel } = {}) {
    const at = now();
    if (!isOn()) return { at, ok: false, reason: UNREAD.OFF };
    const ch = cleanChannel(channel);
    const who = peopleState(ch);
    if (!who.ok && who.reason !== UNREAD.OFF) return { at, ok: false, reason: who.reason };
    if (who.ok && !SELF_ROLES.includes(who.role)) return { at, ok: false, reason: REASONS.NOT_ALLOWED };
    try {
      const { items, sources } = build({ origin: cleanOrigin(origin, ch === 'typed' ? 'local_typed' : 'local_voice'), channel: ch, workflow: false });
      const counts = { total: items.length, available: 0, unavailable: 0, unknown: 0 };
      for (const it of items) counts[it.available === true ? 'available' : it.available === false ? 'unavailable' : 'unknown'] += 1;
      return { at, ok: true, items, sources, counts };
    } catch (err) {
      warn('list', err);
      return { at, ok: false, reason: UNREAD.ERROR };
    }
  }

  /**
   * The pre-flight check before a background task or a workflow starts. `kinds`: what the steps
   * need, each a rule-table kind ('control_screen'), a capability id ('platform.capture.screen',
   * 'engine.screen'), an app tool name ('send_mail') or a short name ('mail', 'images'), or an
   * object { kind } / { id } / { tool }. Every task also needs the brain's full tool set (Lite
   * mode has no background tasks).
   *
   *   { at, ok: true, ready, missing, unknown, asks, warnings }
   *     ready     true: nothing needed is known to be missing or unread; false: something is
   *               missing; null: nothing is known missing but something could not be read
   *     missing   [{ need, id, group, reason, alternative? }]
   *     unknown   [{ need, id?, reason: 'not_measured' | 'off' | 'error' }]   not read, or a name
   *               this list does not know: never counted as available, never as missing
   *     asks      [{ need, id, effect: 'confirm' | 'prove' }]   runs only after a yes or a proof
   *     warnings  [{ need, id, code: 'would_deny_not_enforced' | 'limited' }]
   *   { at, ok: false, reason: 'off' | 'error' }
   * Nothing is started, stopped or changed here: the caller decides what to do with the answer.
   */
  function needs(kinds, { origin, channel, workflow = true } = {}) {
    const at = now();
    if (!isOn()) return { at, ok: false, reason: UNREAD.OFF };
    try {
      const ch = cleanChannel(channel);
      const { items } = build({ origin: cleanOrigin(origin, 'background'), channel: ch, workflow: workflow === true });
      const byId = new Map(items.map((it) => [it.id, it]));
      const byTool = new Map();
      for (const it of items) for (const name of Array.isArray(it.tools) ? it.tools : []) byTool.set(name, it.id);
      const kindSet = new Set(rules && Array.isArray(rules.KINDS) ? rules.KINDS : []);

      const out = { missing: [], unknown: [], asks: [], warnings: [] };
      const seen = new Set();
      const check = (need, id) => {
        const key = `${need}|${id}`;
        if (seen.has(key)) return;
        seen.add(key);
        const it = byId.get(id);
        if (!it) { out.unknown.push({ need, id, reason: UNREAD.NOT_MEASURED }); return; }
        if (it.available === false) out.missing.push(item({ need, id, group: it.group, reason: it.reason, alternative: it.alternative }));
        else if (it.available !== true) out.unknown.push({ need, id, reason: it.reason || UNREAD.NOT_MEASURED });
        else {
          if (it.ask) out.asks.push({ need, id, effect: it.ask });
          if (it.wouldDeny) out.warnings.push({ need, id, code: 'would_deny_not_enforced' });
          if (it.limited) out.warnings.push({ need, id, code: 'limited' });
        }
      };

      const wanted = (Array.isArray(kinds) ? kinds : (kinds === undefined || kinds === null ? [] : [kinds])).slice(0, MAX_REQUIREMENTS);
      for (const raw of wanted) {
        const given = raw && typeof raw === 'object' ? (raw.kind || raw.id || raw.tool) : raw;
        const need = typeof given === 'string' && ID.test(given) ? given : '';
        if (!need) { out.unknown.push({ need: '', reason: UNREAD.NOT_MEASURED }); continue; }
        if (kindSet.has(need)) {
          check(need, `permission.${need}`);
          for (const id of KIND_NEEDS[need] || []) check(need, id);
        } else if (Object.prototype.hasOwnProperty.call(ALIASES, need)) check(need, ALIASES[need]);
        else if (byId.has(need)) check(need, need);
        else if (byTool.has(need)) check(need, byTool.get(need));
        else out.unknown.push({ need, reason: UNREAD.NOT_MEASURED });
      }
      check('task', TASK_NEEDS);

      const ready = out.missing.length ? false : (out.unknown.length ? null : true);
      return { at, ok: true, ready, ...out };
    } catch (err) {
      warn('needs', err);
      return { at, ok: false, reason: UNREAD.ERROR };
    }
  }

  return { list, needs };
}

module.exports = {
  createCapabilities, REASONS, REASON_CODES, UNREAD, GROUPS, ENGINE_REASONS, PLATFORM_STATUS, TOOL_GROUPS,
  KIND_NEEDS, ALIASES, LOCAL_ONLY_BLOCKS, LOCAL_ONLY_CALENDAR, CONFIG_MASTER, CONFIG_SWITCH, SELF_ROLES,
};
