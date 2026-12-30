'use strict';
/**
 * Jarvis Browser automation (docs/JARVIS_WORKSPACE_PLAN.md Phase D): the brain's actions on the
 * VISIBLE browser, the same action set and the same rules as the hidden web agent (web-agent.js),
 * through the same guards (guards.js): isolated-world reading, sensitive-field refusal, and the
 * approval banner before a click / typing / Enter that commits the user.
 *
 *   open {url, newTab?}  read  click {index, approved?}  type {index, text, approved?}
 *   press {key, approved?}  scroll {direction}  back  forward  screenshot
 *   tabs  new_tab {url?, workspaceId?}  switch_tab {tabId}  close_tab {tabId}
 *
 * Acts on the tab the user sees (the active tab of the shown workspace), or on `tabId` when given.
 * User takeover: when the user types, clicks or scrolls in a tab, automation on that tab stops at
 * once and refuses ('user_control') until the user releases it (browser:release). An emergency
 * stop (emergency-stop.js target 'browser') ends the running action and drops the queued ones.
 * Actions run one at a time. Never throws.
 */
const guards = require('./guards');
const { checkOutsideUrl } = require('../outside-url');
const { validateAction } = require('../web-agent');
const { tabInfo } = require('./tabs');
const turnStops = require('../turn-stops');

const ACTIONS = ['open', 'read', 'click', 'type', 'press', 'scroll', 'back', 'forward', 'screenshot', 'tabs', 'new_tab', 'switch_tab', 'close_tab'];
const ACTION_TIMEOUT_MS = 20000;
const OPEN_TIMEOUT_MS = 30000;
const TAB_ID = /^t_[0-9a-f]{16}$/;
const WS_ID = /^w_[0-9a-f]{16}$/;
// Input the page receives this soon after automation sent its own click or key is not the user's.
const SYNTHETIC_MS = 600;

const refuse = (code, message) => ({ ok: false, code, message });
const USER_CONTROL = 'The user is using this tab, so Jarvis paused here. Wait until they hand it back (they press Release), or tell them what you wanted to do.';

/** Checks an action and its arguments. Returns { ok:true, action, args } or a refusal. */
function validateBrowserAction(action, args) {
  const name = String(action || '').toLowerCase();
  const a = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
  if (!ACTIONS.includes(name)) return refuse('bad_action', `Unknown browser action. Use one of: ${ACTIONS.join(', ')}.`);
  const tabId = a.tabId === undefined || a.tabId === null ? null : String(a.tabId);
  if (tabId !== null && !TAB_ID.test(tabId)) return refuse('bad_request', 'tabId is not a tab.');
  // The workspace a new tab belongs to (the engine bridge names it); default: the one shown.
  const workspaceId = a.workspaceId === undefined || a.workspaceId === null ? null : String(a.workspaceId);
  if (workspaceId !== null && !WS_ID.test(workspaceId)) return refuse('bad_request', 'workspaceId is not a workspace.');
  const ws = workspaceId ? { workspaceId } : {};
  switch (name) {
    case 'forward': case 'tabs': return { ok: true, action: name, args: { tabId, ...ws } };
    case 'new_tab': {
      const url = a.url === undefined || a.url === null ? '' : String(a.url).trim().slice(0, guards.MAX_URL_CHARS + 1);
      // The same reading as "open" (web-agent.js validateAction): a plain http(s) address or none.
      if (url && !checkOutsideUrl(url, { http: true }).ok) return refuse('invalid_url', 'Only a plain http or https address can be opened.');
      return { ok: true, action: name, args: { url, ...ws } };
    }
    case 'switch_tab': case 'close_tab':
      if (!tabId) return refuse('bad_request', 'tabId is required.');
      return { ok: true, action: name, args: { tabId } };
    default: {
      const v = validateAction(name, a);
      if (!v.ok) return v;
      return { ok: true, action: name, args: { ...v.args, tabId, ...(name === 'open' ? { newTab: a.newTab === true, ...ws } : {}) } };
    }
  }
}

/**
 * @param {object} o
 * @param {object} o.controller          controller.js
 * @param {Function} [o.askUser]          the approval banner
 * @param {() => object} [o.getSettings]  web-safety settings
 * @param {(kind:string, fields:object) => void} [o.onSecurity]
 */
function createBrowserAutomation({ controller, askUser, getSettings, onSecurity = () => {}, actionTimeoutMs = ACTION_TIMEOUT_MS, openTimeoutMs = OPEN_TIMEOUT_MS } = {}) {
  const security = (kind, fields) => { try { onSecurity(kind, { source: 'jarvis-browser', ...fields }); } catch { /* ignore */ } };
  const gate = guards.createImportantGate({ askUser, onSecurity: security, inspectTimeoutMs: actionTimeoutMs });
  const tabs = controller._tabs;
  let queue = Promise.resolve();
  let generation = 0;
  let running = null;          // { tab, abort }
  let pending = 0;

  const settings = () => guards.readSafetySettings(getSettings);
  const summary = (tab) => ({ ...guards.pageSummary(tab.wc, { redact: settings().redactPageText }), tabId: tab.id });

  /** Runs one action. Actions run one at a time. */
  function run(action, args) {
    const gen = generation;
    pending += 1;
    // Not started: the emergency stop came (generation), or the user stopped its turn while it waited here (turn-stops.js).
    const job = queue.then(() => (gen !== generation ? refuse('stopped', 'Stopped by the user.') : turnStops.currentStopped() ? refuse('stopped', turnStops.STOPPED_TEXT) : runOne(action, args)))
      .finally(() => { pending -= 1; });
    queue = job.catch(() => {});
    return job;
  }

  function target(tabId) {
    const tab = tabId ? tabs.get(tabId) : controller._shownTab();
    if (!tab) return [null, refuse(tabId ? 'not_found' : 'no_tab', tabId ? 'That tab is closed.' : 'No browser tab is open. Use open first.')];
    if (tab.userControl) return [null, refuse('user_control', USER_CONTROL)];
    return [tab, null];
  }

  async function runOne(action, args) {
    const v = validateBrowserAction(action, args);
    if (!v.ok) return v;
    const { action: name, args: a } = v;
    try {
      const wsOf = () => a.workspaceId || controller._shownWorkspace();
      if (name === 'tabs') return controller.list({ workspaceId: wsOf() });
      if (name === 'new_tab') return await controller.newTab({ workspaceId: wsOf(), url: a.url, activate: true });
      if (name === 'switch_tab') return controller.switchTab({ tabId: a.tabId });
      if (name === 'close_tab') return controller.closeTab({ tabId: a.tabId }, 'automation');
      if (name === 'open' && (a.newTab || (!a.tabId && !controller._shownTab()))) {
        return await controller.newTab({ workspaceId: wsOf(), url: a.url, activate: true });
      }
      const [tab, err] = target(a.tabId);
      if (err) return err;
      if (name !== 'open' && (!tab.wc || tab.wc.isDestroyed())) return refuse('not_loaded', 'That tab has no page yet. Use open first.');

      if (name === 'click' || name === 'type' || name === 'press') {
        // Outside the action timeout: the user may take up to ASK_SECS to answer.
        const stop = await gate(name, a, { wc: tab.wc, settings: settings() });
        if (stop) return stop;
        if (!tabs.get(tab.id)) return refuse('not_found', 'The tab closed while waiting.');
        if (tab.userControl) return refuse('user_control', USER_CONTROL);
      }
      return await act(tab, name, a);
    } catch (err) {
      if (err instanceof guards.GuardError) return refuse(err.code, err.message);
      return refuse('browser_failed', String(err?.message || err).slice(0, 300));
    }
  }

  /** One page action, stopped by a timeout, an emergency stop or the user's own input. */
  async function act(tab, name, a) {
    let abort = null;
    const stopped = new Promise((resolve) => { abort = resolve; });
    running = { tab, abort };
    tab.automating += 1;
    controller._emit('automation', { tabId: tab.id, active: true, action: name });
    const watch = setInterval(() => { if (tab.userControl) abort(refuse('user_control', USER_CONTROL)); }, 100);
    watch.unref?.();
    try {
      const work = (async () => {
        switch (name) {
          case 'open': {
            const r = await controller._load(tab, a.url);
            controller._layout();
            return r.ok ? summary(tab) : r;
          }
          case 'read': {
            const snap = await guards.readPage(tab.wc, { redact: settings().redactPageText });
            return snap.ok ? { ...snap, tabId: tab.id } : snap;
          }
          case 'click': {
            tab.syntheticUntil = Date.now() + SYNTHETIC_MS;
            const r = await guards.clickIndex(tab.wc, a.index);
            if (!r.ok) return r;
            if (r.openUrl) return controller.newTab({ workspaceId: tab.workspaceId, url: r.openUrl, activate: true });
            return summary(tab);
          }
          case 'type':
            return { ...(await guards.typeIndex(tab.wc, a.index, a.text, { onRefused: (kind) => security('browser_refused', { reason: `typing_into_${kind}_field` }) })), tabId: tab.id };
          case 'press':
            tab.syntheticUntil = Date.now() + SYNTHETIC_MS;
            await guards.pressKey(tab.wc, a.key);
            return summary(tab);
          case 'scroll':
            return { ...(await guards.scrollPage(tab.wc, a.direction)), tabId: tab.id };
          case 'back': case 'forward': {
            const r = await guards.goHistory(tab.wc, name);
            return r.ok ? summary(tab) : r;
          }
          case 'screenshot':
            return { ...(await guards.capturePng(tab.wc)), tabId: tab.id };
          default:
            return refuse('bad_action', 'Unknown browser action.');
        }
      })();
      const timeout = name === 'open' ? openTimeoutMs : actionTimeoutMs;
      return await Promise.race([guards.withTimeout(work, timeout, () => { try { tab.wc?.stop(); } catch { /* ignore */ } }), stopped]);
    } finally {
      clearInterval(watch);
      tab.automating = Math.max(0, tab.automating - 1);
      running = null;
      if (tabs.get(tab.id)) controller._emit('automation', { tabId: tab.id, active: false, tab: tabInfo(tab) });
    }
  }

  /** Emergency stop: the running action ends now, queued ones are dropped. */
  function stopAll(reason = 'app') {
    generation += 1;
    const had = Boolean(running) || pending > 0;
    if (running) {
      try { running.tab.wc?.stop(); } catch { /* ignore */ }
      running.abort(refuse('stopped', 'Stopped by the user.'));
    }
    if (had) security('browser_automation_stopped', { reason: String(reason).slice(0, 20) });
    return { ok: true, running: had };
  }

  function status() {
    return { running: Boolean(running), tabId: running ? running.tab.id : null, queued: Math.max(0, pending - (running ? 1 : 0)) };
  }

  return { run, stopAll, status };
}

module.exports = { createBrowserAutomation, validateBrowserAction, ACTIONS };
